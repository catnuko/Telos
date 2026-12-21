import { hydrateAttachmentsForModel } from './attachments'
import { BUDGET_LIMITS, config } from './config'
import { detectBrowser } from './browser'
import { personaStore } from './persona'
import { EventStore, newId } from './store'
import { createProvider } from './provider'
import { Memory, type Skill } from './memory'
import type { ChatMessage, Provider, StreamEvent, ToolCall } from './provider'
import { computeNextRun, SchedulerLoop, validateCron } from './scheduler'
import { listExternalServers, listModelEndpoints, tierToCost } from './settings'
import {
  coreExecutionTools,
  mainTools,
  remoteDeviceSubagentTools,
  type SubagentTaskInput,
  type ToolContext,
  type ToolDef,
} from './tools'
import { dispatcherPrompt, subagentPrompt } from './prompts'
import type {
  Approval,
  Attachment,
  BlockerCode,
  BudgetPreset,
  CostTier,
  HarnessEvent,
  Message,
  ModelTier,
  PersonaSnapshot,
  Resource,
  ResourceKind,
  Run,
  RunAgent,
  Schedule,
  Session,
  Task,
  TaskAllocation,
  TaskPhase,
  TaskUsage,
  WorkerProfile,
} from '../shared/protocol'

const TASK_PHASES: TaskPhase[] = ['pending', 'running', 'blocked', 'completed', 'cancelled']
const BLOCKERS: BlockerCode[] = ['needs_human', 'resource_offline', 'budget_exhausted', 'error']
const RESOURCE_KINDS: ResourceKind[] = ['model', 'agent', 'tool', 'skill', 'mcp', 'device']
const PROFILES: WorkerProfile[] = ['bash', 'general', 'coder', 'researcher']
const LEGACY_VIRTUAL_AGENT_IDS = ['res-bash', 'res-worker', 'res-coder', 'res-researcher']
const ACTION_TOOL_NAMES = new Set([
  'bash',
  'fs_write',
  'browser_open',
  'browser_act',
  'browser_screenshot',
  'mcp_call',
])

const TIER_LABEL: Record<ModelTier, string> = {
  fast: '快速（低成本）',
  balanced: '均衡',
  strong: '强力（高推理）',
}

export class AbortedError extends Error {
  constructor() {
    super('cancelled')
  }
}

export class BudgetExhaustedError extends Error {
  constructor(message: string) {
    super(message)
  }
}

export interface RuntimeRoutePlan {
  preset: BudgetPreset
  modelTier: ModelTier | null
  maxSteps: number
  maxTokens: number
}

interface RunOptions {
  sessionId: string
  agent: RunAgent
  parentRunId?: string | null
  taskId?: string | null
  title?: string
  systemOverride?: string
  input?: string
  runId?: string
  modelId?: string | null
  modelTier?: ModelTier | null
  maxSteps?: number
  maxTokens?: number
  budgetPreset?: BudgetPreset | null
  isScheduled?: boolean
}

function isProviderInstance(value: unknown): value is Provider {
  return Boolean(value && typeof value === 'object' && 'stream' in value && 'resolve' in value)
}

export class Engine {
  private readonly store: EventStore
  private readonly memory = new Memory()
  private provider: Provider
  private readonly active = new Map<string, AbortController>()
  private readonly approvals = new Map<string, (ok: boolean) => void>()
  private readonly scheduler: SchedulerLoop

  constructor(providerOrStore?: Provider | EventStore, maybeProvider?: Provider) {
    if (providerOrStore instanceof EventStore) {
      this.store = providerOrStore
      this.provider = maybeProvider ?? createProvider()
    } else {
      this.store = new EventStore()
      this.provider = isProviderInstance(providerOrStore) ? providerOrStore : createProvider()
    }
    this.scheduler = new SchedulerLoop(
      () => Object.values(this.store.state.schedules),
      (id) => {
        void this.triggerSchedule(id).catch((err: unknown) => {
          const sc = this.store.state.schedules[id]
          if (sc?.sessionId) this.notice(sc.sessionId, 'error', `定时任务「${sc.name}」触发失败：${errorText(err)}`)
        })
      },
    )
  }

  get state() {
    return this.store.state
  }

  get model(): string {
    return this.provider.model
  }

  get providerName(): string {
    return this.provider.name
  }

  get assistantName(): string {
    return personaStore.getAssistantName(config.home)
  }

  /** 代码级确定性算力路由：按省钱 / 均衡 / 全力档位与角色（主脑 / 子代理 / 定时）自动计算模型档位与安全上限。 */
  resolveRuntimeRoute(
    role: 'main' | 'subagent' | 'schedule',
    presetOverride?: BudgetPreset | null,
  ): RuntimeRoutePlan {
    const preset = presetOverride ?? config.budgetPreset
    const limit = BUDGET_LIMITS[preset]
    if (role === 'main') {
      const steps =
        preset === 'balanced' ? Math.max(1, Math.min(40, config.maxSteps || limit.maxSteps)) : limit.maxSteps
      return {
        preset,
        modelTier: limit.mainTier,
        maxSteps: steps,
        maxTokens: limit.maxTokens,
      }
    }
    return {
      preset,
      modelTier: limit.subagentTier,
      maxSteps: limit.subagentSteps,
      maxTokens: limit.subagentTokens,
    }
  }

  /** 设置变更后热替换 provider，并同步模型池、外部 MCP/设备与系统提示词快照。 */
  reloadProvider(): void {
    this.provider = createProvider()
    this.syncModelResources()
    this.syncExternalResources()
    this.refreshSystemPromptMirror()
  }

  subscribe(fn: (ev: HarnessEvent) => void): () => void {
    return this.store.subscribe(fn)
  }

  init(): void {
    personaStore.ensureSeeded(config.home)
    this.memory.load()
    this.purgeLegacyVirtualAgents()
    this.seedResources()
    this.syncModelResources()
    this.syncExternalResources()
    this.ensureSkillResources()
    this.reconcileCrashedRuns()
    this.reconcileSchedules()
    this.refreshSystemPromptMirror()
    this.store.compactIfNeeded()
  }

  /** 清理早期版本遗留的虚拟执行者画像（res-coder / res-researcher 等），只保留真实物理设备与工具。 */
  private purgeLegacyVirtualAgents(): void {
    for (const id of LEGACY_VIRTUAL_AGENT_IDS) {
      if (this.store.state.resources[id]) {
        this.store.append('resource.removed', { id })
      }
    }
  }

  /** 实时渲染当前主控提示词并写入 <workspace>/system/system_prompt.md。 */
  refreshSystemPromptMirror(budgetPreset?: BudgetPreset | null): string {
    const rendered = dispatcherPrompt(
      config.workspace,
      this.memory.promptBlock(),
      this.runtimeEnvironmentSummary(budgetPreset),
      personaStore.promptContextBlock(config.home),
    )
    personaStore.writeSystemPromptSnapshot(config.workspace, rendered)
    return rendered
  }

  personaSnapshot(): PersonaSnapshot {
    return personaStore.snapshot(config.home, config.workspace)
  }

  updatePersona(
    target: string,
    content: string,
    mode: 'replace' | 'append' = 'replace',
  ): { canonical: string; bytes: number; assistantName: string } {
    const res = personaStore.writeTarget(target, content, mode, config.home)
    this.refreshSystemPromptMirror()
    this.store.broadcast({
      seq: this.store.state.seq,
      ts: Date.now(),
      type: 'persona.updated',
      payload: { target: res.canonical, assistantName: res.assistantName },
    })
    return res
  }

  setAssistantName(name: string): string {
    const nextName = personaStore.setAssistantName(name, config.home)
    this.refreshSystemPromptMirror()
    this.store.broadcast({
      seq: this.store.state.seq,
      ts: Date.now(),
      type: 'persona.updated',
      payload: { target: 'IDENTITY.md', assistantName: nextName },
    })
    return nextName
  }

  deleteRelationship(target: string): boolean {
    const ok = personaStore.deleteRelationship(target, config.home)
    if (ok) {
      this.refreshSystemPromptMirror()
      this.store.broadcast({
        seq: this.store.state.seq,
        ts: Date.now(),
        type: 'persona.updated',
        payload: { target, assistantName: this.assistantName },
      })
    }
    return ok
  }

  startScheduler(): void {
    this.scheduler.start()
  }

  stopScheduler(): void {
    this.scheduler.stop()
  }

  memorySnapshot() {
    return {
      ...this.memory.snapshot(),
      persona: this.personaSnapshot(),
    }
  }

  /* ── 会话 ─────────────────────────────────────────────── */

  listSessions(): Session[] {
    return Object.values(this.store.state.sessions).sort((a, b) => b.updatedAt - a.updatedAt)
  }

  createSession(title = '新会话'): Session {
    const now = Date.now()
    const session: Session = { id: newId('ses'), title, createdAt: now, updatedAt: now }
    this.store.append('session.upsert', session)
    return session
  }

  ensureSession(sessionId: string): Session {
    const existing = this.store.state.sessions[sessionId]
    if (existing) return existing
    throw new Error(`会话不存在：${sessionId}`)
  }

  deleteSession(sessionId: string): void {
    const session = this.store.state.sessions[sessionId]
    if (!session) throw new Error(`会话不存在：${sessionId}`)
    if (this.isBusy(sessionId)) throw new Error('该会话正在执行，先停止再删除')
    const running = Object.values(this.store.state.runs).some(
      (r) => r.sessionId === sessionId && r.status === 'running',
    )
    if (running) throw new Error('该会话还有运行中的子任务，先停止再删除')
    this.store.append('session.removed', { id: sessionId }, sessionId)
  }

  postUserMessage(
    sessionId: string,
    text: string,
    opts?: { budgetPreset?: BudgetPreset | null; attachments?: Attachment[] },
  ): Message {
    const session = this.ensureSession(sessionId)
    if (this.isBusy(sessionId)) throw new Error('该会话正在执行中，请等待当前任务结束')
    const seq = this.store.state.seq + 1
    const attachments = opts?.attachments?.length ? opts.attachments : undefined
    const cleanText = text.trim()
    const message: Message = {
      id: newId('msg'),
      seq,
      sessionId,
      runId: null,
      role: 'user',
      agent: null,
      text: cleanText,
      ...(attachments ? { attachments } : {}),
      createdAt: Date.now(),
    }
    this.store.append('message.upsert', message, sessionId)
    const fallbackTitle = attachments ? `[附件] ${attachments[0]!.name}`.slice(0, 24) : '新会话'
    const patch: Session = {
      ...session,
      title: session.title === '新会话' ? cleanText.slice(0, 24) || fallbackTitle : session.title,
      updatedAt: Date.now(),
    }
    this.store.append('session.upsert', patch)
    void this.runMainAgent(sessionId, opts?.budgetPreset ?? null, false).catch((err: unknown) => {
      this.notice(sessionId, 'error', `运行中断：${errorText(err)}`)
    })
    return message
  }

  isBusy(sessionId: string): boolean {
    for (const [runId] of this.active) {
      const run = this.store.state.runs[runId]
      if (run && run.sessionId === sessionId && run.agent === 'dispatcher') return true
    }
    return false
  }

  activeRun(sessionId: string): Run | null {
    for (const [runId] of this.active) {
      const run = this.store.state.runs[runId]
      if (run && run.sessionId === sessionId && run.agent === 'dispatcher') return run
    }
    return null
  }

  cancel(runId: string): boolean {
    const controller = this.active.get(runId)
    if (!controller) return false
    const toCancel = new Set<string>([runId])
    let expanded = true
    while (expanded) {
      expanded = false
      for (const activeId of this.active.keys()) {
        if (toCancel.has(activeId)) continue
        const parentId = this.store.state.runs[activeId]?.parentRunId
        if (parentId && toCancel.has(parentId)) {
          toCancel.add(activeId)
          expanded = true
        }
      }
    }
    for (const targetId of toCancel) {
      this.active.get(targetId)?.abort()
    }
    for (const [id, resolve] of [...this.approvals.entries()]) {
      const aprRunId = this.store.state.approvals[id]?.runId
      if (aprRunId && toCancel.has(aprRunId)) {
        this.approvals.delete(id)
        resolve(false)
      }
    }
    return true
  }

  resolveApproval(id: string, decision: 'approved' | 'denied'): boolean {
    const resolve = this.approvals.get(id)
    const approval = this.store.state.approvals[id]
    if (!resolve || !approval || approval.status !== 'pending') return false
    this.approvals.delete(id)
    resolve(decision === 'approved')
    return true
  }

  /* ── 后台定时任务 ──────────────────────────────────────── */

  listSchedules(): Schedule[] {
    return Object.values(this.store.state.schedules).sort((a, b) => b.updatedAt - a.updatedAt)
  }

  createSchedule(input: {
    name: string
    prompt: string
    cron: string
    enabled?: boolean
    budgetPreset?: BudgetPreset | null
  }): Schedule {
    const name = input.name.trim()
    const prompt = input.prompt.trim()
    const cron = input.cron.trim()
    if (!name) throw new Error('定时任务名称不能为空')
    if (!prompt) throw new Error('定时任务指令不能为空')
    validateCron(cron)
    const enabled = input.enabled ?? true
    const now = Date.now()
    const schedule: Schedule = {
      id: newId('sch'),
      name,
      prompt,
      cron,
      enabled,
      budgetPreset: input.budgetPreset ?? null,
      sessionId: null,
      lastRunAt: null,
      nextRunAt: enabled ? computeNextRun(cron, now) : null,
      lastStatus: 'idle',
      lastError: null,
      runCount: 0,
      createdAt: now,
      updatedAt: now,
    }
    this.store.append('schedule.upsert', schedule)
    return schedule
  }

  patchSchedule(
    id: string,
    patch: {
      name?: string
      prompt?: string
      cron?: string
      enabled?: boolean
      budgetPreset?: BudgetPreset | null
    },
  ): Schedule {
    const current = this.store.state.schedules[id]
    if (!current) throw new Error(`定时任务不存在：${id}`)
    const nextCron = patch.cron !== undefined ? patch.cron.trim() : current.cron
    if (patch.cron !== undefined) validateCron(nextCron)
    const nextEnabled = patch.enabled !== undefined ? patch.enabled : current.enabled
    const nextName = patch.name !== undefined ? patch.name.trim() || current.name : current.name
    const nextPrompt = patch.prompt !== undefined ? patch.prompt.trim() || current.prompt : current.prompt
    const now = Date.now()
    const next: Schedule = {
      ...current,
      name: nextName,
      prompt: nextPrompt,
      cron: nextCron,
      enabled: nextEnabled,
      budgetPreset: patch.budgetPreset !== undefined ? patch.budgetPreset : current.budgetPreset,
      nextRunAt: nextEnabled ? computeNextRun(nextCron, now) : null,
      updatedAt: now,
    }
    this.store.append('schedule.upsert', next)
    return next
  }

  deleteSchedule(id: string): void {
    if (!this.store.state.schedules[id]) throw new Error(`定时任务不存在：${id}`)
    this.store.append('schedule.removed', { id })
  }

  /** 触发一次后台定时任务（未显式指定专用档位时，自动走高性价比 schedule 路由）。 */
  async triggerSchedule(id: string): Promise<{ schedule: Schedule; sessionId: string }> {
    const current = this.store.state.schedules[id]
    if (!current) throw new Error(`定时任务不存在：${id}`)
    let sessionId = current.sessionId
    if (!sessionId || !this.store.state.sessions[sessionId]) {
      const created = this.createSession(`定时 · ${current.name}`)
      sessionId = created.id
    }
    if (this.isBusy(sessionId)) {
      throw new Error(`定时任务「${current.name}」的会话正在执行中，已跳过本次触发`)
    }

    const now = Date.now()
    const running: Schedule = {
      ...current,
      sessionId,
      lastRunAt: now,
      nextRunAt: current.enabled ? computeNextRun(current.cron, now) : null,
      lastStatus: 'running',
      lastError: null,
      runCount: current.runCount + 1,
      updatedAt: now,
    }
    this.store.append('schedule.upsert', running, sessionId)

    const seq = this.store.state.seq + 1
    const message: Message = {
      id: newId('msg'),
      seq,
      sessionId,
      runId: null,
      role: 'user',
      agent: null,
      text: `[定时任务 · ${current.name}]\n${current.prompt}`,
      createdAt: Date.now(),
    }
    this.store.append('message.upsert', message, sessionId)
    this.touchSession(sessionId)

    void this.runMainAgent(sessionId, current.budgetPreset ?? null, !current.budgetPreset)
      .then(() => {
        const latest = this.store.state.schedules[id]
        if (!latest) return
        this.store.append('schedule.upsert', {
          ...latest,
          lastStatus: 'ok',
          lastError: null,
          updatedAt: Date.now(),
        })
      })
      .catch((err: unknown) => {
        const latest = this.store.state.schedules[id]
        if (latest) {
          this.store.append('schedule.upsert', {
            ...latest,
            lastStatus: 'error',
            lastError: errorText(err),
            updatedAt: Date.now(),
          })
        }
        this.notice(sessionId, 'error', `定时任务「${current.name}」执行失败：${errorText(err)}`)
      })

    return { schedule: running, sessionId }
  }

  /* ── 任务看板 ─────────────────────────────────────────── */

  createTask(
    sessionId: string,
    input: {
      title: string
      objective: string
      parentId?: string | null
      resourceId?: string | null
      allocation?: TaskAllocation | null
    },
  ): Task {
    const now = Date.now()
    const task: Task = {
      id: newId('task'),
      sessionId,
      parentId: input.parentId ?? null,
      title: input.title.trim(),
      objective: input.objective.trim(),
      phase: 'pending',
      resourceId: input.resourceId ?? null,
      runId: null,
      blockerCode: null,
      blockerNote: null,
      allocation: input.allocation ?? null,
      usage: { steps: 0, tokenIn: 0, tokenOut: 0, runs: 0 },
      createdAt: now,
      updatedAt: now,
      revision: 1,
    }
    this.store.append('task.upsert', task, sessionId)
    this.touchSession(sessionId)
    return task
  }

  patchTask(
    id: string,
    patch: Partial<
      Pick<Task, 'title' | 'objective' | 'phase' | 'resourceId' | 'allocation' | 'usage' | 'blockerCode' | 'blockerNote' | 'runId'>
    >,
  ): Task {
    const current = this.store.state.tasks[id]
    if (!current) throw new Error(`任务不存在：${id}`)
    if (patch.phase && !TASK_PHASES.includes(patch.phase)) throw new Error(`非法 phase：${patch.phase}`)
    if (patch.blockerCode && !BLOCKERS.includes(patch.blockerCode)) {
      throw new Error(`非法 blockerCode：${patch.blockerCode}`)
    }
    const cleaned: typeof patch = { ...patch }
    if (typeof cleaned.title === 'string') cleaned.title = cleaned.title.trim() || current.title
    if (typeof cleaned.objective === 'string') cleaned.objective = cleaned.objective.trim() || current.objective
    const next: Task = {
      ...current,
      ...cleaned,
      updatedAt: Date.now(),
      revision: current.revision + 1,
    }
    if (next.phase === 'blocked' && !next.blockerCode) next.blockerCode = 'needs_human'
    if (next.phase !== 'blocked') {
      next.blockerCode = null
      next.blockerNote = null
    }
    this.store.append('task.upsert', next, next.sessionId)
    return next
  }

  /* ── 能力与设备注册表 ─────────────────────────────────── */

  createResource(input: {
    kind: ResourceKind
    name: string
    description: string
    tags?: string[]
    profile?: WorkerProfile | null
    costTier?: CostTier
    needsApproval?: boolean
  }): Resource {
    if (!RESOURCE_KINDS.includes(input.kind)) throw new Error(`非法 kind：${input.kind}`)
    const now = Date.now()
    const profile =
      input.profile && PROFILES.includes(input.profile)
        ? input.profile
        : input.kind === 'agent'
          ? 'bash'
          : null
    const resource: Resource = {
      id: newId('res'),
      kind: input.kind,
      name: input.name.trim(),
      description: input.description.trim(),
      tags: (input.tags ?? []).map((t) => t.trim()).filter(Boolean),
      profile,
      costTier: input.costTier ?? 'low',
      needsApproval: input.needsApproval ?? true,
      online: true,
      createdAt: now,
      updatedAt: now,
    }
    this.store.append('resource.upsert', resource)
    return resource
  }

  patchResource(
    id: string,
    patch: Partial<Pick<Resource, 'name' | 'description' | 'tags' | 'online' | 'needsApproval' | 'profile' | 'costTier'>>,
  ): Resource {
    const current = this.store.state.resources[id]
    if (!current) throw new Error(`资源不存在：${id}`)
    const cleaned: typeof patch = { ...patch }
    if (typeof cleaned.name === 'string') {
      const name = cleaned.name.trim()
      if (!name) throw new Error('资源名称不能为空')
      cleaned.name = name
    }
    if (typeof cleaned.description === 'string') {
      const desc = cleaned.description.trim()
      if (!desc) throw new Error('资源描述不能为空')
      cleaned.description = desc
    }
    if (Array.isArray(cleaned.tags)) {
      cleaned.tags = cleaned.tags.map((t) => t.trim()).filter(Boolean)
    }
    if (cleaned.profile !== undefined && cleaned.profile !== null && !PROFILES.includes(cleaned.profile)) {
      throw new Error(`非法 profile：${String(cleaned.profile)}`)
    }
    const next: Resource = { ...current, ...cleaned, updatedAt: Date.now() }
    this.store.append('resource.upsert', next)
    return next
  }

  deleteResource(id: string): void {
    if (!this.store.state.resources[id]) throw new Error(`资源不存在：${id}`)
    this.store.append('resource.removed', { id })
  }

  /* ── 全能主脑运行 + 并行/跨设备子代理 ──────────────────── */

  private async runMainAgent(
    sessionId: string,
    budgetPreset: BudgetPreset | null = null,
    isScheduled = false,
  ): Promise<void> {
    const route = this.resolveRuntimeRoute(isScheduled ? 'schedule' : 'main', budgetPreset)
    const lastUserMsg =
      Object.values(this.store.state.messages)
        .filter((m) => m.sessionId === sessionId && m.role === 'user')
        .sort((a, b) => a.seq - b.seq)
        .pop()?.text ?? ''

    const res = await this.runAgent({
      sessionId,
      agent: 'dispatcher',
      title: '主助手执行',
      tools: mainTools,
      modelTier: route.modelTier,
      maxSteps: route.maxSteps,
      maxTokens: route.maxTokens,
      budgetPreset: route.preset,
      isScheduled,
    })

    // 主脑在本机直接执行了实操工具时，同样自动记录经验以沉淀高频 SOP 技能
    const usedTools = Object.values(this.store.state.tools)
      .filter((t) => t.runId === res.runId)
      .map((t) => t.name)
    if (usedTools.some((name) => ACTION_TOOL_NAMES.has(name)) && lastUserMsg.trim()) {
      this.recordDirectEpisode({
        sessionId,
        runId: res.runId,
        promptText: lastUserMsg,
        outcome: 'completed',
        blockerCode: null,
      })
    }
  }

  private runtimeEnvironmentSummary(presetOverride?: BudgetPreset | null): string {
    const route = this.resolveRuntimeRoute('main', presetOverride)
    const externalOnline = Object.values(this.store.state.resources).filter(
      (r) => (r.kind === 'device' || r.kind === 'mcp') && r.id !== 'res-device-local' && r.online,
    )
    const extText = externalOnline.length
      ? externalOnline.map((r) => `${r.id}（${r.name}）`).join('、')
      : '仅本机设备在线（未额外连接远程设备或外部 MCP）'
    return `算力模式=${BUDGET_LIMITS[route.preset].label}（由运行时自动路由）；已连接外部设备/服务=${extText}`
  }

  private recentSessionDigest(sessionId: string): string {
    const recent = Object.values(this.store.state.messages)
      .filter((m) => m.sessionId === sessionId && m.text.trim().length > 0)
      .sort((a, b) => a.seq - b.seq)
      .slice(-6)
    if (!recent.length) return ''
    return recent
      .map((m) => `${m.role === 'user' ? '用户' : '主助手'}：${m.text.replace(/\s+/g, ' ').slice(0, 260)}`)
      .join('\n')
  }

  private async spawnSubagents(
    sessionId: string,
    parentRunId: string,
    items: SubagentTaskInput[],
    presetOverride: BudgetPreset | null = null,
  ): Promise<string> {
    const subRoute = this.resolveRuntimeRoute('subagent', presetOverride)
    const digest = this.recentSessionDigest(sessionId)
    const workerCtx = personaStore.workerContextBlock(config.home)

    const results = await Promise.all(
      items.map(async (item, index) => {
        let targetDevice: Resource | null = null
        if (item.targetDeviceId) {
          const candidate = this.store.state.resources[item.targetDeviceId]
          if (!candidate) {
            return `### [${index + 1}] ${item.title}\n状态：失败（未找到目标设备或服务资源 ${item.targetDeviceId}）`
          }
          if (!candidate.online) {
            return `### [${index + 1}] ${item.title}\n状态：失败（目标设备「${candidate.name}」当前离线）`
          }
          targetDevice = candidate
        }

        const resolvedEndpoint = this.provider.resolve({ tier: subRoute.modelTier })
        const effectiveTier: ModelTier = resolvedEndpoint?.tier ?? subRoute.modelTier ?? 'fast'
        const effectiveResourceId = targetDevice?.id ?? 'res-device-local'
        const allocation: TaskAllocation = {
          modelId: resolvedEndpoint?.id ?? null,
          modelTier: effectiveTier,
          resourceIds: [effectiveResourceId, ...(resolvedEndpoint ? [resolvedEndpoint.id] : [])],
          maxSteps: subRoute.maxSteps,
          maxTokens: subRoute.maxTokens,
          rationale: targetDevice
            ? `跨物理设备委派至「${targetDevice.name}」（系统自动路由 ${TIER_LABEL[effectiveTier]}）`
            : `并行子代理执行（系统自动路由 ${TIER_LABEL[effectiveTier]}）`,
        }

        const task = this.createTask(sessionId, {
          title: item.title,
          objective: item.objective,
          resourceId: effectiveResourceId,
          allocation,
        })
        const runId = newId('run')
        this.patchTask(task.id, { phase: 'running', runId, allocation })

        const matchedSkill = !targetDevice ? this.memory.skillFor(`${item.title} ${item.objective}`) : undefined
        if (matchedSkill) {
          this.memory.touchSkill(matchedSkill.id)
        }

        const subInput = [
          `## 子任务目标：${item.title}\n${item.objective.trim()}`,
          targetDevice
            ? `## 目标远程设备\n请对资源 ID \`${targetDevice.id}\`（${targetDevice.name}）执行操作。`
            : '',
          digest ? `## 继承自当前主对话的近期上下文摘要（供参考）\n${digest}` : '',
          matchedSkill ? `## 可复用流程参考（${matchedSkill.name}）\n${matchedSkill.body}` : '',
        ]
          .filter(Boolean)
          .join('\n\n')

        const subSystem = subagentPrompt({
          workspace: config.workspace,
          targetDevice: targetDevice
            ? { id: targetDevice.id, name: targetDevice.name, description: targetDevice.description }
            : null,
          workerContext: workerCtx,
        })

        const tools = targetDevice ? remoteDeviceSubagentTools : coreExecutionTools

        try {
          const child = await this.runAgent({
            sessionId,
            agent: 'worker',
            parentRunId,
            taskId: task.id,
            title: targetDevice ? `跨设备 · ${targetDevice.name}` : `子代理 · ${item.title.slice(0, 14)}`,
            systemOverride: subSystem,
            input: subInput,
            runId,
            tools,
            modelTier: subRoute.modelTier,
            maxSteps: subRoute.maxSteps,
            maxTokens: subRoute.maxTokens,
            budgetPreset: subRoute.preset,
          })
          const usage: TaskUsage = {
            steps: child.steps,
            tokenIn: child.tokenIn,
            tokenOut: child.tokenOut,
            runs: 1,
          }
          this.patchTask(task.id, { phase: 'completed', allocation, usage, runId })
          this.recordSubagentEpisode({
            sessionId,
            task,
            resourceId: effectiveResourceId,
            resourceName: targetDevice?.name ?? '本机子代理',
            outcome: 'completed',
            blockerCode: null,
            runId,
          })
          return `### [${index + 1}] ${item.title}${targetDevice ? `（设备：${targetDevice.name}）` : ''}\n${child.text.trim() || '已完成（无文本输出）'}`
        } catch (err) {
          const snap = this.store.state.runs[runId]
          const usage: TaskUsage = {
            steps: snap?.stepCount ?? 0,
            tokenIn: snap?.tokenIn ?? 0,
            tokenOut: snap?.tokenOut ?? 0,
            runs: 1,
          }
          const isBudget = err instanceof BudgetExhaustedError
          const blockerCode: BlockerCode = isBudget ? 'budget_exhausted' : 'error'
          this.patchTask(task.id, {
            phase: 'blocked',
            allocation,
            usage,
            blockerCode,
            blockerNote: errorText(err),
            runId,
          })
          this.recordSubagentEpisode({
            sessionId,
            task,
            resourceId: effectiveResourceId,
            resourceName: targetDevice?.name ?? '本机子代理',
            outcome: 'blocked',
            blockerCode,
            runId,
          })
          return `### [${index + 1}] ${item.title}\n状态：受阻（${errorText(err)}）`
        }
      }),
    )

    return results.join('\n\n')
  }

  private async runAgent(
    opts: RunOptions & { tools: ToolDef[] },
  ): Promise<{ runId: string; text: string; steps: number; tokenIn: number; tokenOut: number }> {
    const runId = opts.runId ?? newId('run')
    const agent = opts.agent
    const controller = new AbortController()
    const startedAt = Date.now()
    const effectiveMaxSteps = Math.max(1, Math.min(40, opts.maxSteps ?? config.maxSteps))
    const resolved = this.provider.resolve({ modelId: opts.modelId, tier: opts.modelTier })
    // 只有主脑直接向主聊天写入消息气泡；子代理静默跑完后通过工具结果汇总给主脑，避免聊天流刷屏重复气泡
    const emitChatBubbles = agent === 'dispatcher'

    const run: Run = {
      id: runId,
      sessionId: opts.sessionId,
      agent,
      parentRunId: opts.parentRunId ?? null,
      title: opts.title ?? (agent === 'dispatcher' ? '主助手执行' : '并行子代理'),
      status: 'running',
      modelId: resolved?.id,
      model: resolved?.model ?? this.provider.model,
      protocol: resolved?.protocol,
      maxSteps: effectiveMaxSteps,
      startedAt,
      stepCount: 0,
      tokenIn: 0,
      tokenOut: 0,
    }
    this.store.append('run.started', run, opts.sessionId)
    this.active.set(runId, controller)

    const systemContent =
      agent === 'dispatcher'
        ? this.refreshSystemPromptMirror(opts.budgetPreset)
        : (opts.systemOverride ?? subagentPrompt({ workspace: config.workspace }))

    const messages: ChatMessage[] =
      agent === 'dispatcher'
        ? [{ role: 'system', content: systemContent }, ...this.historyFor(opts.sessionId)]
        : [
            { role: 'system', content: systemContent },
            { role: 'user', content: opts.input ?? '' },
          ]

    const schemas = opts.tools.map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    }))

    let lastText = ''
    let steps = 0
    let tokenIn = 0
    let tokenOut = 0

    try {
      while (steps < effectiveMaxSteps) {
        if (controller.signal.aborted) throw new AbortedError()
        steps += 1

        let stepText = ''
        let calls: ToolCall[] = []
        let message: Message | null = null

        const stream = this.provider.stream({
          kind: agent,
          messages,
          tools: schemas,
          signal: controller.signal,
          sessionId: opts.sessionId,
          runId,
          modelId: opts.modelId,
          tier: opts.modelTier,
          endpoint: resolved,
        })

        for await (const ev of this.streamWithGuard(stream, controller.signal)) {
          if (ev.type === 'text') {
            stepText += ev.text
            if (emitChatBubbles) {
              if (!message) {
                message = {
                  id: newId('msg'),
                  seq: this.store.state.seq + 1,
                  sessionId: opts.sessionId,
                  runId,
                  role: 'assistant',
                  agent,
                  text: '',
                  createdAt: Date.now(),
                }
                this.store.append('message.upsert', message, opts.sessionId)
              }
              this.store.broadcast({
                seq: message.seq,
                ts: Date.now(),
                type: 'message.delta',
                sessionId: opts.sessionId,
                payload: { messageId: message.id, delta: ev.text },
              })
            }
          } else {
            calls = ev.toolCalls
            tokenIn += ev.usage.in
            tokenOut += ev.usage.out
          }
        }

        if (emitChatBubbles && message) {
          this.store.append('message.upsert', { ...message, text: stepText }, opts.sessionId)
        }
        lastText = stepText || lastText

        if (opts.maxTokens && tokenIn + tokenOut > opts.maxTokens) {
          throw new BudgetExhaustedError(
            `已达到当前档位单轮 token 护栏上限（消耗 ${tokenIn + tokenOut} / 上限 ${opts.maxTokens}），如需继续可切换更高档位或分步执行。`,
          )
        }

        if (!calls.length) break

        if (steps >= effectiveMaxSteps) {
          if (agent === 'worker') {
            throw new BudgetExhaustedError(`子任务已用完 ${effectiveMaxSteps} 步上限，仍有未完成的工具调用。`)
          }
          this.notice(opts.sessionId, 'warn', `已达到单轮最大步数 ${effectiveMaxSteps}，本轮先行收尾。`)
          break
        }

        messages.push({ role: 'assistant', content: stepText, toolCalls: calls })

        for (const call of calls) {
          if (controller.signal.aborted) throw new AbortedError()
          const tool = opts.tools.find((t) => t.name === call.name)
          if (!tool) {
            messages.push({
              role: 'tool',
              toolCallId: call.id,
              name: call.name,
              content: `工具不存在：${call.name}`,
            })
            continue
          }
          const result = await this.execTool(tool, call, {
            sessionId: opts.sessionId,
            runId,
            budgetPreset: opts.budgetPreset ?? null,
          })
          messages.push({ role: 'tool', toolCallId: call.id, name: call.name, content: result })
        }
      }

      const done: Run = {
        ...run,
        status: 'completed',
        endedAt: Date.now(),
        stepCount: steps,
        tokenIn,
        tokenOut,
      }
      this.store.append('run.finished', done, opts.sessionId)
      return { runId, text: lastText, steps, tokenIn, tokenOut }
    } catch (err) {
      const aborted = controller.signal.aborted || err instanceof AbortedError
      const failed: Run = {
        ...run,
        status: aborted ? 'cancelled' : 'failed',
        endedAt: Date.now(),
        stepCount: steps,
        tokenIn,
        tokenOut,
        error: aborted ? '已取消' : errorText(err),
      }
      this.store.append('run.finished', failed, opts.sessionId)
      if (!aborted) {
        if (agent === 'dispatcher') {
          const message: Message = {
            id: newId('msg'),
            seq: this.store.state.seq + 1,
            sessionId: opts.sessionId,
            runId,
            role: 'assistant',
            agent,
            text: `这一步遇到了限制：${errorText(err)}`,
            createdAt: Date.now(),
          }
          this.store.append('message.upsert', message, opts.sessionId)
        }
        throw err
      }
      return { runId, text: '', steps, tokenIn, tokenOut }
    } finally {
      this.active.delete(runId)
    }
  }

  private async *streamWithGuard(
    stream: AsyncGenerator<StreamEvent>,
    signal: AbortSignal,
  ): AsyncGenerator<StreamEvent> {
    for await (const ev of stream) {
      if (signal.aborted) throw new AbortedError()
      yield ev
    }
  }

  private historyFor(sessionId: string): ChatMessage[] {
    const list = Object.values(this.store.state.messages)
      .filter((m) => m.sessionId === sessionId)
      .sort((a, b) => a.seq - b.seq)
      .filter((m) => m.role === 'user' || (m.agent === 'dispatcher' && m.text.trim().length > 0))
      .slice(-config.historyMessages)
    const visionStart = Math.max(0, list.length - 4)
    return list.map((m, idx) => {
      if (m.role !== 'user' || !m.attachments?.length) {
        return { role: m.role, content: m.text }
      }
      const hydrated =
        idx >= visionStart
          ? hydrateAttachmentsForModel(m.attachments)
          : m.attachments.map((a) => ({
              id: a.id,
              name: a.name,
              mimeType: a.mimeType,
              size: a.size,
              kind: a.kind,
              workspacePath: a.workspacePath,
            }))
      return { role: m.role, content: m.text, attachments: hydrated }
    })
  }

  private async execTool(
    tool: ToolDef,
    call: ToolCall,
    scope: { sessionId: string; runId: string; budgetPreset: BudgetPreset | null },
  ): Promise<string> {
    return (await this.execToolDetailed(tool, call, scope)).text
  }

  private async execToolDetailed(
    tool: ToolDef,
    call: ToolCall,
    scope: { sessionId: string; runId: string; budgetPreset: BudgetPreset | null },
  ): Promise<{ text: string; ok: boolean }> {
    const seq = this.store.state.seq + 1
    const record = {
      callId: call.id,
      seq,
      sessionId: scope.sessionId,
      runId: scope.runId,
      name: call.name,
      args: call.args,
      status: 'running' as const,
      startedAt: Date.now(),
    }
    this.store.append('tool.started', record, scope.sessionId)

    const ctx: ToolContext = {
      sessionId: scope.sessionId,
      runId: scope.runId,
      workspace: config.workspace,
      requestApproval: (input) =>
        this.requestApproval({
          sessionId: scope.sessionId,
          runId: scope.runId,
          callId: call.id,
          ...input,
        }),
      createTask: (input) => this.createTask(scope.sessionId, input),
      updateTask: (input) =>
        this.patchTask(input.id, {
          phase: input.phase,
          resourceId: input.resourceId,
          allocation: input.allocation,
          blockerCode: input.blockerCode,
          blockerNote: input.blockerNote,
        }),
      listTasks: (phase) =>
        Object.values(this.store.state.tasks)
          .filter((t) => !phase || t.phase === phase)
          .sort((a, b) => b.createdAt - a.createdAt),
      listResources: (kind) =>
        Object.values(this.store.state.resources)
          .filter((r) => !kind || r.kind === kind)
          .map((r) => ({
            id: r.id,
            kind: r.kind,
            name: r.name,
            description: r.description,
            tags: r.tags,
            costTier: r.costTier,
            online: r.online,
          })),
      readSkill: (id) => this.memory.getSkill(id)?.body ?? `没有这条技能：${id}`,
      readPersona: (target) => personaStore.readTarget(target, config.home),
      writePersona: (target, content, mode) => this.updatePersona(target, content, mode),
      searchPersona: (query) => {
        const personaHits = personaStore.searchAll(query, config.home)
        const q = query.toLowerCase()
        const skillHits = this.memory
          .listSkills()
          .filter((s) => `${s.name} ${s.trigger.join(' ')} ${s.body}`.toLowerCase().includes(q))
          .slice(0, 3)
          .map((s) => ({
            target: `skill:${s.id}`,
            snippet: `${s.name} — ${s.body.slice(0, 160).replace(/\s+/g, ' ')}`,
          }))
        return [...personaHits, ...skillHits]
      },
      spawnSubagents: (tasks) => this.spawnSubagents(scope.sessionId, scope.runId, tasks, scope.budgetPreset),
      listSchedules: () => this.listSchedules(),
      createSchedule: (input) => this.createSchedule(input),
      updateSchedule: (id, patch) => this.patchSchedule(id, patch),
      deleteSchedule: (id) => this.deleteSchedule(id),
    }

    try {
      const result = await tool.run(call.args, ctx)
      this.store.append(
        'tool.finished',
        {
          ...record,
          status: 'ok',
          result: result.text,
          endedAt: Date.now(),
          durationMs: Date.now() - record.startedAt,
        },
        scope.sessionId,
      )
      return { text: result.text, ok: true }
    } catch (err) {
      const message = errorText(err)
      const denied = message.includes('用户拒绝')
      this.store.append(
        'tool.finished',
        {
          ...record,
          status: denied ? 'denied' : 'error',
          error: message,
          endedAt: Date.now(),
          durationMs: Date.now() - record.startedAt,
        },
        scope.sessionId,
      )
      return { text: `工具 ${call.name} 失败：${message}`, ok: false }
    }
  }

  private recordDirectEpisode(input: {
    sessionId: string
    runId: string
    promptText: string
    outcome: 'completed' | 'blocked'
    blockerCode: BlockerCode | null
  }): void {
    const run = this.store.state.runs[input.runId]
    const tools = Object.values(this.store.state.tools)
      .filter((t) => t.runId === input.runId)
      .map((t) => t.name)

    this.memory.record({
      sessionId: input.sessionId,
      taskId: input.runId,
      title: input.promptText.slice(0, 32),
      objective: input.promptText.slice(0, 160),
      resourceId: 'res-device-local',
      resourceName: '主助手直连执行',
      profile: 'general',
      outcome: input.outcome,
      blockerCode: input.blockerCode,
      steps: run?.stepCount ?? 0,
      durationMs: run?.endedAt ? run.endedAt - run.startedAt : 0,
      tools,
      tokens: { in: run?.tokenIn ?? 0, out: run?.tokenOut ?? 0 },
    })

    const skill = this.memory.crystallize()
    if (skill) {
      this.registerSkill(skill)
      this.notice(
        input.sessionId,
        'info',
        `已自动固化常用流程：${skill.name}（${skill.success}/${skill.attempts}）`,
      )
    }
  }

  private recordSubagentEpisode(input: {
    sessionId: string
    task: Task
    resourceId: string
    resourceName: string
    outcome: 'completed' | 'blocked'
    blockerCode: BlockerCode | null
    runId: string
  }): void {
    const run = this.store.state.runs[input.runId]
    const tools = Object.values(this.store.state.tools)
      .filter((t) => t.runId === input.runId)
      .map((t) => t.name)

    this.memory.record({
      sessionId: input.sessionId,
      taskId: input.task.id,
      title: input.task.title,
      objective: input.task.objective,
      resourceId: input.resourceId,
      resourceName: input.resourceName,
      profile: 'general',
      outcome: input.outcome,
      blockerCode: input.blockerCode,
      steps: run?.stepCount ?? 0,
      durationMs: run?.endedAt ? run.endedAt - run.startedAt : 0,
      tools,
      tokens: { in: run?.tokenIn ?? 0, out: run?.tokenOut ?? 0 },
    })

    const skill = this.memory.crystallize()
    if (skill) {
      this.registerSkill(skill)
      this.notice(
        input.sessionId,
        'info',
        `已自动固化常用流程：${skill.name}（${skill.success}/${skill.attempts}）`,
      )
    }
  }

  private syncModelResources(): void {
    const configured = listModelEndpoints()
    const validIds = new Set(configured.map((m) => m.id))

    for (const existing of Object.values(this.store.state.resources)) {
      if (existing.kind === 'model' && !validIds.has(existing.id)) {
        this.store.append('resource.removed', { id: existing.id })
      }
    }

    const now = Date.now()
    for (const m of configured) {
      const prev = this.store.state.resources[m.id]
      const resource: Resource = {
        id: m.id,
        kind: 'model',
        name: m.name,
        description: `${m.protocol === 'anthropic' ? 'Anthropic' : 'OpenAI'} 兼容模型 ${m.model}（${TIER_LABEL[m.tier]}）`,
        tags: [m.protocol, m.tier, m.model],
        profile: null,
        costTier: tierToCost(m.tier),
        meta: { protocol: m.protocol, model: m.model, tier: m.tier, baseUrl: m.baseUrl },
        needsApproval: false,
        online: m.enabled,
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      }
      this.store.append('resource.upsert', resource)
    }
  }

  /** 将已配置的外部 MCP 服务与远程物理设备同步到统一能力池。 */
  private syncExternalResources(): void {
    const configured = listExternalServers()
    const validIds = new Set(configured.map((s) => s.id))

    for (const existing of Object.values(this.store.state.resources)) {
      if (existing.meta?.managedExternal === true && !validIds.has(existing.id)) {
        this.store.append('resource.removed', { id: existing.id })
      }
    }

    const now = Date.now()
    for (const srv of configured) {
      const prev = this.store.state.resources[srv.id]
      const toolCount = srv.tools?.length ?? 0
      const toolSummary = toolCount > 0 ? `（已发现 ${toolCount} 个工具）` : '（尚未探测工具）'
      const resource: Resource = {
        id: srv.id,
        kind: srv.kind,
        name: srv.name,
        description: `${srv.description}${toolSummary}`,
        tags: [
          srv.kind === 'device' ? '远程设备' : 'MCP',
          ...(toolCount > 0 ? [`${toolCount} 工具`] : []),
          ...(srv.tools?.slice(0, 3).map((t) => t.name) ?? []),
        ],
        profile: null,
        costTier: srv.costTier,
        meta: {
          managedExternal: true,
          url: srv.url,
          toolCount,
          lastError: srv.lastError ?? null,
        },
        needsApproval: srv.needsApproval,
        online: srv.enabled && !srv.lastError,
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      }
      this.store.append('resource.upsert', resource)
    }
  }

  private ensureSkillResources(): void {
    for (const skill of this.memory.listSkills()) {
      if (!this.store.state.resources[skill.id]) this.registerSkill(skill)
    }
  }

  private registerSkill(skill: Skill): void {
    const now = Date.now()
    this.store.append('resource.upsert', {
      id: skill.id,
      kind: 'skill',
      name: skill.name,
      description: skill.builtin
        ? `内置能力：触发 ${skill.trigger.join(' / ') || skill.kind}`
        : `自动沉淀的流程：触发 ${skill.trigger.join(' / ') || skill.kind}，成功率 ${skill.success}/${skill.attempts}`,
      tags: skill.builtin ? ['内置', '能力发现', skill.kind] : ['自动固化', skill.kind],
      profile: skill.profile,
      costTier: 'free',
      needsApproval: false,
      online: true,
      createdAt: now,
      updatedAt: now,
    })
  }

  private requestApproval(input: {
    sessionId: string
    runId: string
    callId: string
    tool: string
    title: string
    detail: string
  }): Promise<boolean> {
    if (config.approval === 'auto') return Promise.resolve(true)

    const seq = this.store.state.seq + 1
    const approval: Approval = {
      id: newId('apr'),
      seq,
      sessionId: input.sessionId,
      runId: input.runId,
      callId: input.callId,
      tool: input.tool,
      title: input.title,
      detail: input.detail,
      status: 'pending',
      createdAt: Date.now(),
    }
    this.store.append('approval.requested', approval, input.sessionId)

    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        this.approvals.delete(approval.id)
        this.store.append('approval.resolved', { ...approval, status: 'denied' }, input.sessionId)
        resolve(false)
      }, 180_000)

      this.approvals.set(approval.id, (ok) => {
        clearTimeout(timer)
        this.store.append(
          'approval.resolved',
          { ...approval, status: ok ? 'approved' : 'denied' },
          input.sessionId,
        )
        resolve(ok)
      })
    })
  }

  private touchSession(sessionId: string): void {
    const session = this.store.state.sessions[sessionId]
    if (!session) return
    this.store.append('session.upsert', { ...session, updatedAt: Date.now() })
  }

  private notice(sessionId: string, level: 'info' | 'warn' | 'error', text: string): void {
    this.store.append('notice', { level, text }, sessionId)
  }

  /** 只向注册表注入真实物理环境与核心内置工具，不再塞入虚拟角色画像。 */
  private seedResources(): void {
    const browser = detectBrowser()
    const seeds: Array<{
      id: string
      kind: ResourceKind
      name: string
      description: string
      tags: string[]
      profile: WorkerProfile | null
      costTier: CostTier
      needsApproval: boolean
      online: boolean
    }> = [
      {
        id: 'res-device-local',
        kind: 'device',
        name: '本机设备',
        description: `当前运行 Telos 的本机环境（${process.platform} / 终端 Bash 与工作区文件系统，主脑直连调用）。`,
        tags: ['本机', process.platform, 'bash', '文件系统'],
        profile: null,
        costTier: 'free',
        needsApproval: true,
        online: true,
      },
      {
        id: 'res-browser',
        kind: 'tool',
        name: '本机实时浏览器',
        description: browser.available
          ? '已检测到系统浏览器，支持带登录态的动态网页交互、实时画面预览与人工随时接管。'
          : '未检测到系统 Chrome / Chromium / Edge，动态网页浏览当前离线。',
        tags: ['浏览器', '实时接管', '截图'],
        profile: null,
        costTier: 'low',
        needsApproval: false,
        online: browser.available,
      },
      {
        id: 'res-scheduler',
        kind: 'tool',
        name: '后台定时追踪器',
        description: '支持按 Cron 周期自动唤醒助手执行早报、巡检与持续追踪，关掉界面照样运行。',
        tags: ['定时', '后台追踪', 'cron'],
        profile: null,
        costTier: 'free',
        needsApproval: false,
        online: true,
      },
    ]

    const existing = this.store.state.resources
    seeds.forEach((seed, index) => {
      const now = Date.now() + index
      const prev = existing[seed.id]
      const resource: Resource = {
        id: seed.id,
        kind: seed.kind,
        name: seed.name,
        description: seed.description,
        tags: seed.tags,
        profile: seed.profile,
        costTier: seed.costTier,
        needsApproval: seed.needsApproval,
        online: seed.online,
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      }
      this.store.append('resource.upsert', resource)
    })
  }

  private reconcileCrashedRuns(): void {
    for (const run of Object.values(this.store.state.runs)) {
      if (run.status !== 'running') continue
      this.store.append(
        'run.finished',
        {
          ...run,
          status: 'failed',
          endedAt: Date.now(),
          error: '守护进程重启，本次运行已中断',
        },
        run.sessionId,
      )
    }
    for (const task of Object.values(this.store.state.tasks)) {
      if (task.phase !== 'running') continue
      this.store.append(
        'task.upsert',
        {
          ...task,
          phase: 'blocked',
          blockerCode: 'error',
          blockerNote: '守护进程重启，执行中任务已中断',
          revision: task.revision + 1,
          updatedAt: Date.now(),
        },
        task.sessionId,
      )
    }
  }

  private reconcileSchedules(): void {
    const now = Date.now()
    for (const sc of Object.values(this.store.state.schedules)) {
      const needsFixStatus = sc.lastStatus === 'running'
      const nextRunAt = sc.enabled ? computeNextRun(sc.cron, now) : null
      if (needsFixStatus || sc.nextRunAt !== nextRunAt) {
        this.store.append('schedule.upsert', {
          ...sc,
          lastStatus: needsFixStatus ? 'idle' : sc.lastStatus,
          nextRunAt,
          updatedAt: now,
        })
      }
    }
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
