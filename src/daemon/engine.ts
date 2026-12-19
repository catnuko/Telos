import { hydrateAttachmentsForModel } from './attachments'
import { BUDGET_LIMITS, TIER_RANK, config } from './config'
import { detectBrowser } from './browser'
import { personaStore } from './persona'
import { EventStore, newId } from './store'
import { createProvider } from './provider'
import { Memory, type Skill } from './memory'
import type { ChatMessage, Provider, StreamEvent, ToolCall } from './provider'
import { computeNextRun, SchedulerLoop, validateCron } from './scheduler'
import { listExternalServers, listModelEndpoints, tierToCost } from './settings'
import { dispatcherTools, workerTools, type DelegateInput, type ToolContext, type ToolDef } from './tools'
import { dispatcherPrompt, workerPrompt } from './prompts'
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

const PROFILE_TOOLS: Record<WorkerProfile, string[]> = {
  bash: ['bash'],
  general: [
    'fs_list',
    'fs_read',
    'fs_write',
    'bash',
    'web_fetch',
    'browser_open',
    'browser_act',
    'browser_screenshot',
    'mcp_list_tools',
    'mcp_call',
  ],
  coder: ['fs_list', 'fs_read', 'fs_write', 'bash'],
  researcher: [
    'fs_list',
    'fs_read',
    'web_fetch',
    'browser_open',
    'browser_act',
    'browser_screenshot',
    'mcp_list_tools',
    'mcp_call',
  ],
}

const TIER_LABEL: Record<ModelTier, string> = {
  fast: '快速（低成本）',
  balanced: '均衡',
  strong: '强力（高推理）',
}

class AbortedError extends Error {
  constructor() {
    super('cancelled')
  }
}

class BudgetExhaustedError extends Error {
  constructor(message: string) {
    super(message)
  }
}

interface RunOptions {
  sessionId: string
  agent: RunAgent
  parentRunId?: string | null
  taskId?: string | null
  profile?: WorkerProfile
  input?: string
  runId?: string
  modelId?: string | null
  modelTier?: ModelTier | null
  maxSteps?: number
  maxTokens?: number
  budgetPreset?: BudgetPreset | null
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
    this.seedResources()
    this.syncModelResources()
    this.syncExternalResources()
    this.ensureSkillResources()
    this.reconcileCrashedRuns()
    this.reconcileSchedules()
    this.refreshSystemPromptMirror()
    this.store.compactIfNeeded()
  }

  /** 实时渲染当前主控提示词并写入 <workspace>/system/system_prompt.md（对齐 Muse 启动行为）。 */
  refreshSystemPromptMirror(budgetPreset?: BudgetPreset | null): string {
    const rendered = dispatcherPrompt(
      config.workspace,
      this.memory.promptBlock(),
      this.budgetSummary(budgetPreset),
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
    if (running) throw new Error('该会话还有运行中的执行者，先停止再删除')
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
    void this.runDispatcher(sessionId, opts?.budgetPreset ?? null).catch((err: unknown) => {
      this.notice(sessionId, 'error', `主控运行失败：${errorText(err)}`)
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

  /** 触发一次后台定时任务（可由 cron 自动触发，也可由用户点「立即运行」触发）。 */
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

    void this.runDispatcher(sessionId, current.budgetPreset ?? null)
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

  /* ── 任务 ─────────────────────────────────────────────── */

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

  /* ── 资源 ─────────────────────────────────────────────── */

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
          ? 'general'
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

  /* ── 主控 / worker 运行 ───────────────────────────────── */

  private async runDispatcher(sessionId: string, budgetPreset: BudgetPreset | null = null): Promise<void> {
    await this.runAgent({
      sessionId,
      agent: 'dispatcher',
      profile: 'general',
      tools: dispatcherTools,
      maxSteps: config.maxSteps,
      budgetPreset,
    })
  }

  private budgetSummary(presetOverride?: BudgetPreset | null): string {
    const activePreset = presetOverride ?? config.budgetPreset
    const preset = BUDGET_LIMITS[activePreset]
    const models = listModelEndpoints().filter((m) => m.enabled)
    const tiers = models.length
      ? models.map((m) => `${m.id}(${m.tier}/${m.protocol}/${m.model})`).join(', ')
      : '未配置'
    return `${preset.label}（默认上限：${TIER_LABEL[preset.maxTier]} / ${preset.maxSteps} 步 / ${preset.maxTokens} tokens）；可用脑力资源：${tiers}`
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

    const run: Run = {
      id: runId,
      sessionId: opts.sessionId,
      agent,
      parentRunId: opts.parentRunId ?? null,
      title: agent === 'dispatcher' ? '主控调度' : `执行者 · ${opts.profile ?? 'general'}`,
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
        : workerPrompt(opts.profile ?? 'general', config.workspace, personaStore.workerContextBlock(config.home))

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
            stepText += ev.text
            this.store.broadcast({
              seq: message.seq,
              ts: Date.now(),
              type: 'message.delta',
              sessionId: opts.sessionId,
              payload: { messageId: message.id, delta: ev.text },
            })
          } else {
            calls = ev.toolCalls
            tokenIn += ev.usage.in
            tokenOut += ev.usage.out
          }
        }

        if (message) {
          this.store.append('message.upsert', { ...message, text: stepText }, opts.sessionId)
        }
        lastText = stepText || lastText

        if (opts.maxTokens && tokenIn + tokenOut > opts.maxTokens) {
          throw new BudgetExhaustedError(
            `已超过任务 token 预算（消耗 ${tokenIn + tokenOut} / 上限 ${opts.maxTokens}），任务已暂停等待扩容。`,
          )
        }

        if (!calls.length) break

        if (steps >= effectiveMaxSteps) {
          if (agent === 'worker') {
            throw new BudgetExhaustedError(
              `已用完任务分配的 ${effectiveMaxSteps} 步执行预算，但仍有未完成的工具调用。`,
            )
          }
          this.notice(opts.sessionId, 'warn', `已达到单轮最大步数 ${effectiveMaxSteps}，本轮提前结束。`)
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
            text: `这一轮没能完成：${errorText(err)}`,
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
          .map((s) => ({ target: `skill:${s.id}`, snippet: `${s.name} — ${s.body.slice(0, 160).replace(/\s+/g, ' ')}` }))
        return [...personaHits, ...skillHits]
      },
      delegate: (input) => this.delegate(scope.sessionId, scope.runId, input, scope.budgetPreset),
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

  private async delegate(
    sessionId: string,
    parentRunId: string,
    input: DelegateInput,
    presetOverride: BudgetPreset | null = null,
  ): Promise<string> {
    const task = this.store.state.tasks[input.taskId]
    if (!task) throw new Error(`任务不存在：${input.taskId}`)
    const resource = this.store.state.resources[input.resourceId]
    if (!resource) throw new Error(`资源不存在：${input.resourceId}`)
    if (!resource.online) throw new Error(`资源离线：${resource.name}`)

    const activePreset = presetOverride ?? config.budgetPreset
    const preset = BUDGET_LIMITS[activePreset]
    let modelTier: ModelTier = input.modelTier ?? preset.maxTier
    let maxSteps = Math.max(1, Math.min(30, input.maxSteps ?? Math.min(preset.maxSteps, config.maxSteps)))
    let maxTokens = input.maxTokens ?? preset.maxTokens
    let modelId: string | null = input.modelId ?? null

    if (modelId) {
      const chosen = listModelEndpoints().find((m) => m.id === modelId && m.enabled)
      if (chosen) modelTier = chosen.tier
    }

    const exceedsTier = TIER_RANK[modelTier] > TIER_RANK[preset.maxTier]
    const exceedsSteps = maxSteps > preset.maxSteps
    const exceedsTokens = maxTokens > preset.maxTokens

    if (exceedsTier || exceedsSteps || exceedsTokens) {
      const approved = await this.requestApproval({
        sessionId,
        runId: parentRunId,
        callId: newId('alloc'),
        tool: 'resource_allocation',
        title: `申请升级任务资源（${task.title}）`,
        detail: [
          `当前预算档位：${preset.label}（上限 ${TIER_LABEL[preset.maxTier]} / ${preset.maxSteps} 步 / ${preset.maxTokens} tokens）`,
          `本次申请：${TIER_LABEL[modelTier]} / ${maxSteps} 步 / ${maxTokens} tokens`,
          input.rationale ? `原因：${input.rationale}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
      })
      if (!approved) {
        modelTier = TIER_RANK[modelTier] > TIER_RANK[preset.maxTier] ? preset.maxTier : modelTier
        maxSteps = Math.min(maxSteps, preset.maxSteps)
        maxTokens = Math.min(maxTokens, preset.maxTokens)
        modelId = null
        this.notice(sessionId, 'info', `已按「${preset.label}」档位上限执行任务：${task.title}`)
      }
    }

    const resolvedEndpoint = this.provider.resolve({ modelId, tier: modelTier })
    const effectiveModelId = resolvedEndpoint?.id ?? modelId
    const resourceIds = Array.from(
      new Set([resource.id, ...(effectiveModelId ? [effectiveModelId] : []), ...(input.resourceIds ?? [])]),
    )
    const allocation: TaskAllocation = {
      modelId: effectiveModelId,
      modelTier,
      resourceIds,
      maxSteps,
      maxTokens,
      rationale: input.rationale,
    }

    const profile = resource.profile ?? 'general'
    const allowed = new Set(PROFILE_TOOLS[profile])
    const tools = workerTools.filter((t) => allowed.has(t.name))
    const runId = newId('run')

    this.patchTask(task.id, { phase: 'running', resourceId: resource.id, allocation, runId })

    const skill =
      resource.kind === 'skill'
        ? this.memory.getSkill(resource.id)
        : this.memory.skillFor(`${task.title} ${task.objective}`)
    if (skill) {
      this.memory.touchSkill(skill.id)
      this.notice(sessionId, 'info', `复用技能：${skill.name}（已沉淀 ${skill.success} 次成功经验）`)
    }

    const payload = [
      input.objective.trim(),
      input.context ? `背景与约束：\n${input.context}` : '',
      skill ? `## 复用 SOP：${skill.name}（自动沉淀，按此执行，不必重新摸索）\n${skill.body}` : '',
    ]
      .filter(Boolean)
      .join('\n\n')

    const prevUsage: TaskUsage = task.usage ?? { steps: 0, tokenIn: 0, tokenOut: 0, runs: 0 }

    try {
      const child = await this.runAgent({
        sessionId,
        agent: 'worker',
        parentRunId,
        taskId: task.id,
        profile,
        input: payload,
        runId,
        tools,
        modelId: effectiveModelId,
        modelTier,
        maxSteps,
        maxTokens,
      })
      const usage: TaskUsage = {
        steps: prevUsage.steps + child.steps,
        tokenIn: prevUsage.tokenIn + child.tokenIn,
        tokenOut: prevUsage.tokenOut + child.tokenOut,
        runs: prevUsage.runs + 1,
      }
      this.patchTask(task.id, { phase: 'completed', allocation, usage, runId })
      this.learn({ sessionId, task, resource, profile, outcome: 'completed', blockerCode: null, runId })
      return child.text.trim() || `执行者完成，但未返回文本（run ${runId}）。`
    } catch (err) {
      const runSnapshot = this.store.state.runs[runId]
      const usage: TaskUsage = {
        steps: prevUsage.steps + (runSnapshot?.stepCount ?? 0),
        tokenIn: prevUsage.tokenIn + (runSnapshot?.tokenIn ?? 0),
        tokenOut: prevUsage.tokenOut + (runSnapshot?.tokenOut ?? 0),
        runs: prevUsage.runs + 1,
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
      this.learn({ sessionId, task, resource, profile, outcome: 'blocked', blockerCode, runId })
      throw err
    }
  }

  private learn(input: {
    sessionId: string
    task: Task
    resource: Resource
    profile: WorkerProfile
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
      resourceId: input.resource.id,
      resourceName: input.resource.name,
      profile: input.profile,
      outcome: input.outcome,
      blockerCode: input.blockerCode,
      steps: run?.stepCount ?? 0,
      durationMs: run?.endedAt ? run.endedAt - run.startedAt : Date.now() - (run?.startedAt ?? Date.now()),
      tools,
      tokens: { in: run?.tokenIn ?? 0, out: run?.tokenOut ?? 0 },
    })

    const skill = this.memory.crystallize()
    if (!skill) return
    this.registerSkill(skill)
    this.notice(
      input.sessionId,
      'info',
      `已固化为技能：${skill.name}（${skill.success}/${skill.attempts}）— 同类任务下次会直接复用它。`,
    )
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

  /** 将已配置的外部 MCP 服务与远程设备同步到统一资源池。 */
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
      tags: skill.builtin ? ['内置', '能力发现', skill.kind, skill.profile] : ['自动固化', skill.kind, skill.profile],
      profile: skill.profile,
      costTier: 'free',
      needsApproval: true,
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
        id: 'res-bash',
        kind: 'agent',
        name: '极简执行者（Bash）',
        description: '仅保留单一 bash 工具，让模型自由组合系统命令、脚本与本地工作流完成任务。',
        tags: ['极简', 'bash', '脚本', '自由发挥'],
        profile: 'bash',
        costTier: 'low',
        needsApproval: true,
        online: true,
      },
      {
        id: 'res-worker',
        kind: 'agent',
        name: '通用执行者',
        description: '能读写文件、执行命令、用真实浏览器浏览动态网页与截图，并调用外部 MCP 与远程设备。',
        tags: ['通用', '文件', '命令', '浏览器', 'MCP'],
        profile: 'general',
        costTier: 'medium',
        needsApproval: true,
        online: true,
      },
      {
        id: 'res-coder',
        kind: 'agent',
        name: '编码执行者',
        description: '只处理代码、脚本与文件改动；没有联网工具，避免被网页噪声带偏。',
        tags: ['编码', '脚本', '重构', '文件'],
        profile: 'coder',
        costTier: 'medium',
        needsApproval: true,
        online: true,
      },
      {
        id: 'res-researcher',
        kind: 'agent',
        name: '调研执行者',
        description: '只读资料、用真实浏览器浏览网页与截图，并查询外部 MCP 服务。',
        tags: ['调研', '浏览器', '网页', '摘要'],
        profile: 'researcher',
        costTier: 'low',
        needsApproval: false,
        online: true,
      },
      {
        id: 'res-browser',
        kind: 'tool',
        name: '无头浏览器',
        description: browser.available
          ? '已检测到系统浏览器，支持渲染动态 JS 网页并保存网页截图。'
          : '未检测到系统 Chrome / Chromium / Edge，动态网页浏览当前离线。',
        tags: ['浏览器', '网页渲染', '截图'],
        profile: null,
        costTier: 'low',
        needsApproval: false,
        online: browser.available,
      },
      {
        id: 'res-scheduler',
        kind: 'tool',
        name: '后台定时追踪器',
        description: '支持按 Cron 周期自动唤醒助手执行早报、巡检与持续追踪任务，关掉界面照样运行。',
        tags: ['定时', '后台追踪', 'cron'],
        profile: null,
        costTier: 'free',
        needsApproval: false,
        online: true,
      },
      {
        id: 'res-device-local',
        kind: 'device',
        name: `本机设备`,
        description: `当前运行 Telos 的本机环境（${process.platform} / 工作区与本地终端）。`,
        tags: ['本机', process.platform, '文件系统'],
        profile: null,
        costTier: 'free',
        needsApproval: true,
        online: true,
      },
    ]

    const existing = this.store.state.resources
    const isFresh = Object.keys(existing).length === 0
    const alwaysSyncIds = new Set(['res-bash', 'res-browser', 'res-scheduler', 'res-device-local'])
    seeds.forEach((seed, index) => {
      if (!isFresh && existing[seed.id] && seed.id !== 'res-browser') return
      if (!isFresh && !alwaysSyncIds.has(seed.id)) return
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
