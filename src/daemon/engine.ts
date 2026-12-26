import {browserRunEnded} from './browser'
import { hydrateAttachmentsForModel } from './attachments'
import { config } from './config'
import { personaStore } from './persona'
import { EventStore, newId } from './store'
import { FollowUps } from './followups'
import { createProvider } from './provider'
import { Memory } from './memory'
import { buildHistory } from './history'
import type { ChatMessage, Provider, StreamEvent, ToolCall } from './provider'
import {
  deleteResourceSecret,
  getResourceSecret,
  maskResourceSecret,
  sanitizeEnvVarName,
  saveResourceSecret,
} from './resource-secrets'
import { computeNextRun, SchedulerLoop, validateCron } from './scheduler'
import { listExternalServers, saveSettings } from './settings'
import * as spaceStore from './spaces' 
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
  CostTier,
  GenerativeUIPayload,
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
  SpaceBundle,
  SpaceContextPayload,
  SpaceSummary,
  CreateResourceBody,
  Task,
  UpdateSpaceDataBody,
  UpsertSpaceBody,
  TaskAllocation,
  TaskPhase,
  TaskUsage,
  ToolCallRecord,
  WorkerProfile,
} from '../shared/protocol'

const TASK_PHASES: TaskPhase[] = ['pending', 'running', 'blocked', 'completed', 'cancelled']
const BLOCKERS: BlockerCode[] = ['needs_human', 'resource_offline', 'budget_exhausted', 'error']

const DEFAULT_KIND_LABELS: Record<string, string> = {
  model: '单元模型的资源',
  api_key: 'API Key',
  device: '远程电脑设备的资源',
  skill: '技能以及工作流处理方法',
  mcp: '连接器',
  tool: '工具',
  agent: '子代理配置',
  database: '数据库连接',
  webhook: '通知与机器人',
  bookmark: '站点与账号入口',
  dataset: '数据集与知识源',
  prompt_template: '提示词与模板',
  cloud_storage: '云存储资源',
}

function normalizeDynamicKind(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) throw new Error('资源类型 kind 不能为空')
  const slug = trimmed
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9_\-\u4e00-\u9fa5]/g, '')
    .slice(0, 48)
  if (!slug) throw new Error(`非法资源类型：${raw}`)
  return slug
}

function resolveCategoryLabel(kind: string, explicit?: string): string {
  const clean = typeof explicit === 'string' ? explicit.trim() : ''
  if (clean) return clean.slice(0, 36)
  return DEFAULT_KIND_LABELS[kind] ?? kind
}

function sanitizeDynamicFields(raw?: Record<string, unknown> | null): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw)) {
    const key = k.trim().slice(0, 40)
    if (!key || v === null || v === undefined) continue
    const val = String(v).trim().slice(0, 500)
    if (val) out[key] = val
  }
  return Object.keys(out).length > 0 ? out : undefined
}
const PROFILES: WorkerProfile[] = ['bash', 'general', 'coder', 'researcher']
const LEGACY_AUTO_RESOURCE_IDS = [
  'res-bash',
  'res-worker',
  'res-coder',
  'res-researcher',
  'res-device-local',
  'res-browser',
  'res-scheduler',
  'skl-grok-bot-discovery',
]
const ACTION_TOOL_NAMES = new Set([
  'bash',
  'fs_write',
  'browser_open',
  'browser_act',
  'browser_close',
  'browser_screenshot',
  'mcp_call',
])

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

interface RunOptions {
  sessionId: string
  agent: RunAgent
  parentRunId?: string | null
  taskId?: string | null
  title?: string
  systemOverride?: string
  input?: string
  /** 内部协同触发说明（不写入可见聊天记录，仅作为本轮附加指令传给主控模型，如浏览器交还后自动接续） */
  ephemeralPrompt?: string
  runId?: string
  modelId?: string | null
  isScheduled?: boolean
  scheduleId?: string | null
  scheduleName?: string | null
}

function isProviderInstance(value: unknown): value is Provider {
  return Boolean(value && typeof value === 'object' && 'stream' in value && 'resolve' in value)
}

export class Engine {
  private readonly store: EventStore
  private readonly memory = new Memory()
  private provider: Provider
  private readonly active = new Map<string, AbortController>()
  private readonly activeSchedules = new Map<string, string>()
  private readonly activeSpaceActions = new Map<string, string>()
  private readonly pendingInterjections = new Map<string, Message[]>()
  private readonly approvals = new Map<string, (ok: boolean) => void>()
  readonly followUps: FollowUps
  private readonly scheduler: SchedulerLoop

  constructor(providerOrStore?: Provider | EventStore, maybeProvider?: Provider) {
    if (providerOrStore instanceof EventStore) {
      this.store = providerOrStore
      this.provider = maybeProvider ?? createProvider()
    } else {
      this.store = new EventStore()
      this.provider = isProviderInstance(providerOrStore) ? providerOrStore : createProvider()
    }
    this.followUps = new FollowUps(this.store.state, () => this.provider, message => {
      this.store.append('message.upsert', message, message.sessionId)
      this.touchSession(message.sessionId)
    })
    this.scheduler = new SchedulerLoop(
      () => Object.values(this.store.state.schedules),
      (id) => {
        void this.triggerSchedule(id, false).catch((err: unknown) => {
          const sc = this.store.state.schedules[id]
          const targetSessionId = this.findMainSessionId()
          if (sc && targetSessionId) {
            this.notice(targetSessionId, 'error', `定时任务「${sc.name}」触发失败：${errorText(err)}`)
          }
        })
      },
      (id, now) => {
        const sc = this.state.schedules[id]
        if (sc?.enabled && sc.nextRunAt && sc.nextRunAt < now && sc.lastStatus !== 'running') {
          this.store.append('schedule.upsert', {
            ...sc, missedAt: sc.nextRunAt, nextRunAt: computeNextRun(sc.cron, now), updatedAt: now,
          })
        }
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

  /** 设置变更后热替换 provider，并同步已显式连接的外部连接器与系统提示词快照。 */
  reloadProvider(): void {
    this.provider = createProvider()
    this.syncExternalResources()
    this.refreshSystemPromptMirror()
  }

  subscribe(fn: (ev: HarnessEvent) => void): () => void {
    return this.store.subscribe(fn)
  }

  init(): void {
    personaStore.ensureSeeded(config.home)
    this.memory.load()
    this.purgeLegacyAutoResources()
    this.syncExternalResources()
    this.syncSpacesFromDisk()
    this.reconcileCrashedRuns()
    this.reconcileSchedules()
    this.refreshSystemPromptMirror()
    this.store.compactIfNeeded()
  }

  /**
   * 保持资源池初始化为空：清理历史版本自动塞入的固定内置项与设置镜像项，
   * 只保留用户/助手通过对话确认创建的统一资源及显式接入的外部连接器。
   */
  private purgeLegacyAutoResources(): void {
    for (const id of LEGACY_AUTO_RESOURCE_IDS) {
      if (this.store.state.resources[id]) {
        this.store.append('resource.removed', { id })
      }
    }
    for (const existing of Object.values(this.store.state.resources)) {
      if (existing.id.startsWith('mdl-') && existing.meta?.userCreated !== true) {
        this.store.append('resource.removed', { id: existing.id })
      }
      if (existing.id.startsWith('skl-') && existing.meta?.userCreated !== true) {
        this.store.append('resource.removed', { id: existing.id })
      }
    }
  }

  /** 实时渲染当前主控提示词并写入 <workspace>/system/system_prompt.md。 */
  refreshSystemPromptMirror(): string {
    const rendered = dispatcherPrompt(
      config.workspace,
      this.memory.promptBlock(),
      this.runtimeEnvironmentSummary(),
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
      payload: { target: 'IDENTITY.md', assistantName: nextName, avatarUpdatedAt: personaStore.getAvatarUpdatedAt(config.home) },
    })
    return nextName
  }

  getAssistantAvatar(): Buffer | null {
    return personaStore.readAvatar(config.home)
  }

  setAssistantAvatar(buf: Buffer): number {
    const ts = personaStore.writeAvatar(buf, config.home)
    this.store.broadcast({
      seq: this.store.state.seq,
      ts: Date.now(),
      type: 'persona.updated',
      payload: {
        target: 'avatar.jpg',
        assistantName: personaStore.getAssistantName(config.home),
        avatarUpdatedAt: ts,
      },
    })
    return ts
  }

  clearAssistantAvatar(): void {
    personaStore.clearAvatar(config.home)
    this.store.broadcast({
      seq: this.store.state.seq,
      ts: Date.now(),
      type: 'persona.updated',
      payload: {
        target: 'avatar.jpg',
        assistantName: personaStore.getAssistantName(config.home),
        avatarUpdatedAt: null,
      },
    })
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

  broadcastRead(read: Record<string, number>): void {
    this.store.broadcast({ seq: this.state.seq, ts: Date.now(), type: 'notifications.read', payload: read })
  }

  startScheduler(): void {
    this.scheduler.start()
    this.followUps.start()
  }

  stopScheduler(): void {
    this.scheduler.stop()
    this.followUps.stop()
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

  createSession(title = '新会话', sourceID?: string): Session {
    const maxCreatedAt = Object.values(this.store.state.sessions).reduce(
      (maxTs, item) => Math.max(maxTs, item.createdAt),
      0,
    )
    const now = Math.max(Date.now(), maxCreatedAt + 1)
    const session: Session = { id: newId('ses'), title, createdAt: now, updatedAt: now }
    if (sourceID) {
      // Freeze the source at branch creation. Never copy attachments or tool results.
      const recent = this.historyFor(sourceID)
        .filter(m => !m.intermediate && m.text.trim() && (m.role === 'user' || m.role === 'assistant'))
        .slice(-12).map(m => m.role + ': ' + Array.from(m.text).slice(-1500).join(''))
      if (recent.length) session.branchContext = Array.from(recent.join('\n')).slice(-6000).join('')
    }
    this.store.append('session.upsert', session)
    return session
  }

  ensureSession(sessionId: string): Session {
    const existing = this.store.state.sessions[sessionId]
    if (existing) return existing
    throw new Error(`会话不存在：${sessionId}`)
  }

  private findMainSessionId(): string | null {
    const sessions = Object.values(this.store.state.sessions)
    if (!sessions.length) return null
    sessions.sort((a, b) => a.createdAt - b.createdAt)
    return sessions[0]!.id
  }

  ensureMainSession(): Session {
    const sessions = Object.values(this.store.state.sessions)
    if (sessions.length > 0) {
      sessions.sort((a, b) => a.createdAt - b.createdAt)
      return sessions[0]!
    }
    return this.createSession('主聊')
  }

  listSideChats(): Array<{
    id: string
    title: string
    updatedAt: number
    messageCount: number
    lastPreview: string
  }> {
    const mainId = this.findMainSessionId()
    const allMsgs = Object.values(this.store.state.messages).sort((a, b) => a.seq - b.seq)
    return Object.values(this.store.state.sessions)
      .filter((s) => s.id !== mainId)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((s) => {
        const msgs = allMsgs.filter(
          (m) => m.sessionId === s.id && !m.intermediate && m.text.trim().length > 0,
        )
        const last = msgs[msgs.length - 1]
        return {
          id: s.id,
          title: s.title,
          updatedAt: s.updatedAt,
          messageCount: msgs.length,
          lastPreview: last ? last.text.replace(/\s+/g, ' ').slice(0, 80) : '',
        }
      })
  }

  createSideChat(input: {
    title: string
    initialMessage?: string
    promptToRun?: string
  }, sourceID = this.ensureMainSession().id): Session {
    const cleanTitle = input.title.trim() || '新旁聊'
    const side = this.createSession(cleanTitle, sourceID)
    const cleanInit = input.initialMessage?.trim() ?? ''
    const cleanPrompt = input.promptToRun?.trim() ?? ''

    if (cleanInit && !cleanPrompt) {
      const msg: Message = {
        id: newId('msg'),
        seq: this.store.state.seq + 1,
        sessionId: side.id,
        runId: null,
        role: 'assistant',
        agent: 'dispatcher',
        text: cleanInit,
        createdAt: Date.now(),
      }
      this.store.append('message.upsert', msg, side.id)
      this.store.append('session.upsert', { ...side, updatedAt: Date.now() })
    } else if (cleanPrompt) {
      const directive = [
        `[系统协同：你在主聊中刚刚为用户创建了这个专属旁聊「${cleanTitle}」。]`,
        ...(cleanInit ? [`背景上下文：${cleanInit}`] : []),
        '请直接围绕以下主题给出清晰、自然的首轮回复或方案（无需重复寒暄）：',
        cleanPrompt,
      ].join('\n\n')
      void this.runMainAgent(side.id, directive).catch((err: unknown) => {
        this.notice(side.id, 'error', `旁聊首轮初始化中断：${errorText(err)}`)
      })
    }
    return side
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
    opts?: { attachments?: Attachment[] },
  ): Message {
    const session = this.ensureSession(sessionId)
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

    // User control messages must be handled by the dispatcher itself, even
    // when the model is blocked in a tool call or has already been cancelled.
    const activeRun = this.activeRun(sessionId)
    const recentRun = activeRun ?? Object.values(this.store.state.runs)
      .filter(r => r.sessionId === sessionId && r.agent === 'dispatcher' && !r.scheduleId)
      .sort((a, b) => b.startedAt - a.startedAt)[0]
    const control = !attachments && /^(?:请[，, ]*)?(?:停下(?:来)?(?:吧|了)?|先停(?:一下|下来)?|暂停(?:一下|吧)?|停止(?:吧|一下)?|别再执行|不要再(?:执行|继续)|为什么这么慢|怎么这么慢|你到底在干嘛|你在干嘛|你在做什么|(?:先)?汇报一下|(?:先)?汇报进度|先回答我的问题|stop(?: now)?|pause(?: now)?|what are you doing)(?:[，,。！？!?；;\s]|$|呀|啊|呢|任何任务)/i.test(cleanText)
    if (control && (activeRun || recentRun || /^(?:请[，, ]*)?(?:停下|先停|暂停|停止|别再执行|不要再(?:执行|继续)|stop|pause)/i.test(cleanText))) {
      this.pendingInterjections.delete(sessionId)
      if (activeRun) this.cancel(activeRun.id)
      const tools = recentRun ? Object.values(this.store.state.tools)
        .filter(t => t.runId === recentRun.id)
        .sort((a,b) => a.startedAt - b.startedAt) : []
      const last = tools.at(-1)
      const failures = tools.filter(t => t.status === 'error').length
      const timeouts = tools.filter(t => t.status === 'error' && /超时|timed? ?out|ETIMEDOUT|timeout/i.test(t.error ?? '')).length
      const slow = tools.filter(t => (t.endedAt ?? Date.now()) - t.startedAt >= 30_000).length
      const elapsed = recentRun ? Math.max(0, Math.round(((recentRun.endedAt ?? Date.now()) - recentRun.startedAt) / 1000)) : 0
      const detail = recentRun
        ? `上一轮已执行约 ${elapsed} 秒，调用了 ${tools.length} 次工具${failures ? `，其中 ${failures} 次失败` : ''}${timeouts ? `、${timeouts} 次超时` : ''}。${slow ? `${slow} 次工具调用等待超过 30 秒，是耗时的已知来源。` : ''}${last ? `最后一步是 ${last.name}${last.status === 'running' ? '（正在请求中止）' : last.status === 'error' ? '（失败）' : ''}。` : ''}`
        : '当前没有正在执行的前台任务。'
      const reply: Message = {
        id: newId('msg'), seq: this.store.state.seq + 1, sessionId,
        runId: null, role: 'assistant', agent: 'dispatcher',
        text: (activeRun ? '收到，我已请求停止当前执行，不再继续旧任务。' : '收到，我先回答你，不会自行继续旧任务。') + detail,
        createdAt: Date.now(),
      }
      this.store.append('message.upsert', reply, sessionId)
      this.touchSession(sessionId)
      return message
    }
    // New user input interrupts stale work. The next turn reads persisted messages
    // and must not run tools that were planned before the new message arrived.
    if (activeRun) {
      const queue = this.pendingInterjections.get(sessionId) ?? []
      queue.push(message)
      this.pendingInterjections.set(sessionId, queue)
      this.cancel(activeRun.id)
      return message
    }

    void this.runMainAgent(sessionId).catch((err: unknown) => {
      this.notice(sessionId, 'error', `运行中断：${errorText(err)}`)
    })
    return message
  }

  /** 用户在实时浏览器接管操作完毕并点击「交还给助手」后，自动唤醒主聊模型继续执行未竟任务（零伪造用户消息气泡） */
  browserVerificationNeeded(id:string):void {
    if(this.state.sessions[id]) this.notice(id,'warn','网页需要登录或验证，请打开实时浏览器接管。')
  }

  async resumeAfterBrowserHandback(handoffSummary: string, targetSession?: string): Promise<{ resumed: boolean; sessionId: string }> {
    const mainSessionId = targetSession ?? this.findMainSessionId()
    if (!mainSessionId) return { resumed: false, sessionId: '' }
    const hasConversation = Object.values(this.store.state.messages).some((m) => m.sessionId === mainSessionId)
    if (!hasConversation) {
      return { resumed: false, sessionId: mainSessionId }
    }

    const resumeDirective = [
      '[系统协同通知：用户刚刚在实时浏览器中完成了接管操作（如登录、二次验证码填写或页面确认），并主动点击了「交还给助手」。]',
      '请直接根据下方最新页面状态，接着往下完成用户刚才交代的任务，无需再让用户发消息提醒；若任务已全部完成，请简洁向用户汇报并调用 browser_close 关闭浏览器。',
      '',
      handoffSummary,
    ].join('\n')

    if (this.isBusy(mainSessionId)) {
      const queue = this.pendingInterjections.get(mainSessionId) ?? []
      queue.push({
        id: `sys-handback-${Date.now()}`,
        seq: this.store.state.seq,
        sessionId: mainSessionId,
        runId: null,
        role: 'user',
        agent: null,
        text: resumeDirective,
        createdAt: Date.now(),
      })
      this.pendingInterjections.set(mainSessionId, queue)
      return { resumed: true, sessionId: mainSessionId }
    }

    void this.runMainAgent(mainSessionId, resumeDirective).catch((err: unknown) => {
      this.notice(mainSessionId, 'error', `浏览器交还后自动继续受阻：${errorText(err)}`)
    })
    return { resumed: true, sessionId: mainSessionId }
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
  }, mobileId?: string): Schedule {
    if (mobileId) {
      if (!/^sch-ios-[a-f0-9-]{36}$/.test(mobileId)) throw new Error('无效的手机任务 ID')
      const previous = this.state.schedules[mobileId]
      if (previous) return previous
    }
    const name = input.name.trim()
    const prompt = input.prompt.trim()
    const cron = input.cron.trim()
    if (!name) throw new Error('定时任务名称不能为空')
    if (!prompt) throw new Error('定时任务指令不能为空')
    validateCron(cron)
    const enabled = input.enabled ?? true
    const now = Date.now()
    const schedule: Schedule = {
      id: mobileId ?? newId('sch'),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      name,
      prompt,
      cron,
      enabled,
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

  /** 触发一次后台定时任务：静默在后台执行，不创建旁聊、不伪造用户发言，完成后以助手身份主动汇报至主聊。 */
  async triggerSchedule(id: string, manual = true): Promise<{ schedule: Schedule; sessionId: string }> {
    const current = this.store.state.schedules[id]
    if (!current) throw new Error(`定时任务不存在：${id}`)
    if (this.activeSchedules.has(id)) {
      throw new Error(`定时任务「${current.name}」正在后台执行中，已跳过本次触发`)
    }

    const mainSession = this.ensureMainSession()
    const sessionId = mainSession.id
    const runId = newId('run')
    this.activeSchedules.set(id, runId)

    const now = Date.now()
    const running: Schedule = {
      ...current,
      sessionId: null,
      lastRunAt: now,
      missedAt: manual ? null : current.nextRunAt && current.nextRunAt < Math.floor(now / 60000) * 60000
        ? current.nextRunAt : current.missedAt,
      nextRunAt: current.enabled ? computeNextRun(current.cron, now) : null,
      lastStatus: 'running',
      lastError: null,
      runCount: current.runCount + 1,
      updatedAt: now,
    }
    this.store.append('schedule.upsert', running, sessionId)

    void this.runScheduledBackground(running, sessionId, runId)
      .then(() => {
        const latest = this.store.state.schedules[id]
        if (!latest) return
        this.store.append('schedule.upsert', {
          ...latest,
          sessionId: null,
          lastStatus: 'ok',
          lastError: null,
          updatedAt: Date.now(),
        })
      })
      .catch((err: unknown) => {
        const errMsg = errorText(err)
        const latest = this.store.state.schedules[id]
        if (latest) {
          this.store.append('schedule.upsert', {
            ...latest,
            sessionId: null,
            lastStatus: 'error',
            lastError: errMsg,
            updatedAt: Date.now(),
          })
        }
        const failReport: Message = {
          id: newId('msg'),
          seq: this.store.state.seq + 1,
          sessionId,
          runId,
          role: 'assistant',
          agent: 'dispatcher',
          text: `定时任务「${current.name}」本次后台执行未成功：${errMsg}`,
          scheduleId: current.id,
          scheduleName: current.name,
          createdAt: Date.now(),
        }
        this.store.append('message.upsert', failReport, sessionId)
        this.touchSession(sessionId)
      })
      .finally(() => {
        if (this.activeSchedules.get(id) === runId) {
          this.activeSchedules.delete(id)
        }
      })

    return { schedule: running, sessionId }
  }

  private async runScheduledBackground(schedule: Schedule, mainSessionId: string, runId: string): Promise<void> {
    const baseSystem = this.refreshSystemPromptMirror()
    const scheduledSystem = [
      baseSystem,
      '',
      '## 后台定时任务执行模式',
      `你正在后台自动执行定时任务「${schedule.name}」（Cron: ${schedule.cron}）。`,
      '- 你的最终回复会以助手主动汇报的形式直接发送到主聊中，请直接面向用户呈现清晰、精炼的执行结果或结论。',
      '- 不要复述触发指令，也不要假装这是用户刚刚发来的聊天消息；必要时直接调用工具获取最新实时信息后再汇报。',
    ].join('\n')

    const res = await this.runAgent({
      sessionId: mainSessionId,
      agent: 'worker',
      runId,
      title: `定时 · ${schedule.name}`,
      tools: mainTools.filter(t => t.name !== 'follow_up'),
      systemOverride: scheduledSystem,
      input: `请执行以下定时任务并整理结果向用户汇报：\n\n任务名称：${schedule.name}\n执行要求：${schedule.prompt}`,
      isScheduled: true,
      scheduleId: schedule.id,
      scheduleName: schedule.name,
    })

    const reportText = res.text.trim() || `已完成定时任务「${schedule.name}」的后台执行。`
    const reportMessage: Message = {
      id: newId('msg'),
      seq: this.store.state.seq + 1,
      sessionId: mainSessionId,
      runId: res.runId,
      role: 'assistant',
      agent: 'dispatcher',
      text: reportText,
      ...(res.attachments?.length ? { attachments: res.attachments } : {}),
      scheduleId: schedule.id,
      scheduleName: schedule.name,
      createdAt: Date.now(),
    }
    this.store.append('message.upsert', reportMessage, mainSessionId)
    this.touchSession(mainSessionId)

    const usedTools = Object.values(this.store.state.tools)
      .filter((t) => t.runId === res.runId)
      .map((t) => t.name)
    if (usedTools.some((name) => ACTION_TOOL_NAMES.has(name)) && schedule.prompt.trim()) {
      this.recordDirectEpisode({
        sessionId: mainSessionId,
        runId: res.runId,
        promptText: `[定时任务 · ${schedule.name}] ${schedule.prompt}`,
        outcome: 'completed',
        blockerCode: null,
      })
    }
  }

  /* ── 交互式个人空间（Spaces Mini-Apps） ───────────────────── */

  private syncSpacesFromDisk(): void {
    const diskSpaces = spaceStore.listSpaces(config.home)
    const diskIds = new Set(diskSpaces.map((s) => s.id))
    for (const sp of diskSpaces) {
      const existing = this.store.state.spaces[sp.id]
      if (!existing || existing.updatedAt !== sp.updatedAt || existing.version !== sp.version) {
        this.store.append('space.upsert', sp)
      }
    }
    for (const existingId of Object.keys(this.store.state.spaces)) {
      if (!diskIds.has(existingId)) {
        this.store.append('space.removed', { id: existingId })
      }
    }
  }

  listSpaces(): SpaceSummary[] {
    return Object.values(this.store.state.spaces).sort((a, b) => b.updatedAt - a.updatedAt)
  }

  exportAllSpaceBundles(): SpaceBundle[] {
    return spaceStore.exportAllSpaceBundles(config.home)
  }

  getSpaceBundle(id: string): SpaceBundle | null {
    return spaceStore.getSpaceBundle(id, config.home)
  }

  upsertSpace(input: UpsertSpaceBody): SpaceBundle {
    const cleanId = spaceStore.sanitizeSpaceId(input.id)
    const prev = spaceStore.getSpaceBundle(cleanId, config.home)
    let scheduleId: string | null | undefined = prev?.space.scheduleId ?? null

    if (input.autoRefreshCron !== undefined) {
      const nextCron = (input.autoRefreshCron ?? '').trim()
      if (nextCron) {
        validateCron(nextCron)
        const displayName = (input.name ?? prev?.space.name ?? cleanId).trim()
        const promptBody =
          (input.autoRefreshPrompt ?? prev?.space.autoRefreshPrompt ?? '').trim() ||
          `请检查与更新空间「${displayName}」（id: ${cleanId}）的最新数据，并调用 space_update_data 更新该空间的 data.json 与摘要。`
        const fullPrompt = `[空间自动刷新 · ${displayName} (${cleanId})]\n${promptBody}\n完成后请调用 space_update_data 更新 id=${cleanId} 的 data.json 与 summary。`
        if (scheduleId && this.store.state.schedules[scheduleId]) {
          this.patchSchedule(scheduleId, {
            name: `空间刷新 · ${displayName}`,
            cron: nextCron,
            prompt: fullPrompt,
            enabled: true,
          })
        } else {
          const created = this.createSchedule({
            name: `空间刷新 · ${displayName}`,
            cron: nextCron,
            prompt: fullPrompt,
            enabled: true,
          })
          scheduleId = created.id
        }
      } else {
        if (scheduleId && this.store.state.schedules[scheduleId]) {
          try {
            this.deleteSchedule(scheduleId)
          } catch {
            // ignore
          }
        }
        scheduleId = null
      }
    }

    const bundle = spaceStore.upsertSpace({ ...input, id: cleanId, scheduleId }, config.home)
    this.store.append('space.upsert', bundle.space)
    return bundle
  }

  updateSpaceData(id: string, body: UpdateSpaceDataBody): SpaceBundle {
    const bundle = spaceStore.updateSpaceData(
      id,
      body.data,
      { mode: body.mode, summary: body.summary, badge: body.badge },
      config.home,
    )
    this.store.append('space.upsert', bundle.space)
    return bundle
  }

  rollbackSpace(id: string, version?: number): SpaceBundle {
    const bundle = spaceStore.rollbackSpace(id, version, config.home)
    this.store.append('space.upsert', bundle.space)
    return bundle
  }

  deleteSpace(id: string): boolean {
    const removed = spaceStore.deleteSpace(id, config.home)
    if (!removed) return false
    if (removed.scheduleId && this.store.state.schedules[removed.scheduleId]) {
      try {
        this.deleteSchedule(removed.scheduleId)
      } catch {
        // ignore
      }
    }
    this.store.append('space.removed', { id: removed.id })
    return true
  }

  buildSpaceContext(scope?: string): SpaceContextPayload {
    const cleanScope = (scope ?? 'all').trim().toLowerCase()
    const includeAll = !cleanScope || cleanScope === 'all'
    const SECRET_KEY_RE = /(secret|token|password|passwd|apikey|api_key|private_key|credential)/i

    const resources =
      includeAll || cleanScope === 'resources'
        ? Object.values(this.store.state.resources)
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .map((r) => {
              let safeFields: Record<string, string> | undefined
              if (r.fields && r.kind !== 'api_key') {
                const filtered: Record<string, string> = {}
                for (const [k, v] of Object.entries(r.fields)) {
                  if (SECRET_KEY_RE.test(k)) continue
                  filtered[k] = v
                }
                if (Object.keys(filtered).length > 0) safeFields = filtered
              }
              return {
                id: r.id,
                kind: r.kind,
                ...(r.categoryLabel ? { categoryLabel: r.categoryLabel } : {}),
                ...(r.icon ? { icon: r.icon } : {}),
                name: r.name,
                description: r.description,
                ...(safeFields ? { fields: safeFields } : {}),
                tags: r.tags,
                online: r.online,
                updatedAt: r.updatedAt,
              }
            })
        : []

    const tasks =
      includeAll || cleanScope === 'tasks'
        ? Object.values(this.store.state.tasks)
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .map((t) => ({
              id: t.id,
              title: t.title,
              objective: t.objective,
              phase: t.phase,
              updatedAt: t.updatedAt,
            }))
        : []

    const schedules =
      includeAll || cleanScope === 'schedules'
        ? Object.values(this.store.state.schedules)
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .map((sc) => ({
              id: sc.id,
              name: sc.name,
              cron: sc.cron,
              enabled: sc.enabled,
              lastRunAt: sc.lastRunAt,
              nextRunAt: sc.nextRunAt,
              lastStatus: sc.lastStatus,
            }))
        : []

    const spaces = includeAll || cleanScope === 'spaces' ? this.listSpaces() : []
    return { resources, tasks, schedules, spaces }
  }

  async triggerSpaceAction(
    id: string,
    action: string,
    payload?: Record<string, unknown>,
  ): Promise<{ ok: boolean; runId: string; message: string }> {
    const bundle = this.getSpaceBundle(id)
    if (!bundle) throw new Error(`空间不存在：${id}`)
    const spaceId = bundle.space.id
    if (this.activeSpaceActions.has(spaceId)) {
      throw new Error(`空间「${bundle.space.name}」正在后台刷新中，请稍候`)
    }
    const mainSessionId = this.findMainSessionId() ?? this.createSession('主对话').id
    const runId = newId('run')
    this.activeSpaceActions.set(spaceId, runId)

    void this.runSpaceActionBackground(bundle, mainSessionId, runId, action, payload)
      .catch((err: unknown) => {
        this.notice(mainSessionId, 'error', `空间「${bundle.space.name}」执行失败：${errorText(err)}`)
      })
      .finally(() => {
        if (this.activeSpaceActions.get(spaceId) === runId) {
          this.activeSpaceActions.delete(spaceId)
        }
      })

    return {
      ok: true,
      runId,
      message: `已开始在后台为空间「${bundle.space.name}」执行 ${action}`,
    }
  }

  private async runSpaceActionBackground(
    bundle: SpaceBundle,
    mainSessionId: string,
    runId: string,
    action: string,
    payload?: Record<string, unknown>,
  ): Promise<void> {
    const sp = bundle.space
    const baseSystem = this.refreshSystemPromptMirror()
    const spaceSystem = [
      baseSystem,
      '',
      '## 空间后台数据刷新与动作执行模式',
      `你正在后台响应交互式空间「${sp.name}」（id=${sp.id}）触发的动作「${action}」。`,
      '- 请先采集或核实最新实时数据，再务必调用 `space_update_data` 将更新后的结构化数据写回该空间的 data.json，并同步更新 `summary` 与 `badge`。',
      '- 如仅需刷新数据，不要重写 HTML；本次执行为静默后台更新，无需输出长篇聊天文本。',
    ].join('\n')

    const payloadBlock =
      payload && Object.keys(payload).length > 0
        ? `\n附带参数：${JSON.stringify(payload)}`
        : ''
    const refreshGuide = sp.autoRefreshPrompt
      ? `\n该空间的刷新说明：${sp.autoRefreshPrompt}`
      : ''
    const input = [
      `请响应空间「${sp.name}」（id=${sp.id}）的动作：${action}${payloadBlock}${refreshGuide}`,
      `当前 data.json 快照：\n${JSON.stringify(bundle.data, null, 2).slice(0, 6000)}`,
      `完成后调用 space_update_data(id="${sp.id}", ...) 写回最新数据。`,
    ].join('\n\n')

    await this.runAgent({
      sessionId: mainSessionId,
      agent: 'worker',
      runId,
      title: `空间刷新 · ${sp.name}`,
      tools: mainTools.filter(t => t.name !== 'send_image' && t.name !== 'follow_up'),
      systemOverride: spaceSystem,
      input,
      isScheduled: true,
    })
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

  deleteTask(id: string): boolean {
    const current = this.store.state.tasks[id]
    if (!current) return false
    for (const child of Object.values(this.store.state.tasks)) {
      if (child.parentId === id) {
        this.store.append('task.removed', { id: child.id }, child.sessionId)
      }
    }
    this.store.append('task.removed', { id }, current.sessionId)
    return true
  }

  /* ── 能力与设备注册表 ─────────────────────────────────── */

  createResource(input: {
    kind: ResourceKind
    categoryLabel?: string
    icon?: string
    fields?: Record<string, string>
    name: string
    description: string
    content?: string
    envName?: string
    secret?: string
    tags?: string[]
    profile?: WorkerProfile | null
    costTier?: CostTier
    needsApproval?: boolean
  }): Resource {
    const kind = normalizeDynamicKind(input.kind)
    const categoryLabel = resolveCategoryLabel(kind, input.categoryLabel)
    const icon = typeof input.icon === 'string' && input.icon.trim() ? input.icon.trim().slice(0, 48) : undefined
    const fields = sanitizeDynamicFields(input.fields)
    const now = Date.now()
    const id = newId('res')
    const profile =
      input.profile && PROFILES.includes(input.profile)
        ? input.profile
        : kind === 'agent'
          ? 'bash'
          : null

    const rawSecret = typeof input.secret === 'string' ? input.secret.trim() : ''
    let hasSecret = false
    let secretMask: string | undefined
    if (rawSecret) {
      secretMask = saveResourceSecret(id, rawSecret, config.home)
      hasSecret = Boolean(secretMask)
    }
    const envName = sanitizeEnvVarName(
      input.envName,
      kind === 'api_key' || hasSecret ? input.name : '',
    )
    const content = typeof input.content === 'string' && input.content.trim() ? input.content.trim() : undefined

    const resource: Resource = {
      id,
      kind,
      categoryLabel,
      ...(icon ? { icon } : {}),
      ...(fields ? { fields } : {}),
      name: input.name.trim(),
      description: input.description.trim(),
      ...(content ? { content } : {}),
      ...(envName ? { envName } : {}),
      ...(hasSecret ? { hasSecret, secretMask } : {}),
      tags: (input.tags ?? []).map((t) => t.trim()).filter(Boolean),
      profile,
      costTier: input.costTier ?? (kind === 'skill' || kind === 'api_key' ? 'free' : 'low'),
      meta: { userCreated: true },
      needsApproval: input.needsApproval ?? (kind === 'device'),
      online: true,
      createdAt: now,
      updatedAt: now,
    }
    this.store.append('resource.upsert', resource)
    this.refreshSystemPromptMirror()
    return resource
  }

  patchResource(
    id: string,
    patch: Partial<
      Pick<
        Resource,
        | 'kind'
        | 'categoryLabel'
        | 'icon'
        | 'fields'
        | 'name'
        | 'description'
        | 'content'
        | 'envName'
        | 'tags'
        | 'online'
        | 'needsApproval'
        | 'profile'
        | 'costTier'
      >
    > & { secret?: string },
  ): Resource {
    const current = this.store.state.resources[id]
    if (!current) throw new Error(`资源不存在：${id}`)
    const next: Resource = { ...current, updatedAt: Date.now() }

    if (typeof patch.kind === 'string' && patch.kind.trim()) {
      next.kind = normalizeDynamicKind(patch.kind)
      if (patch.categoryLabel === undefined && (!next.categoryLabel || DEFAULT_KIND_LABELS[current.kind] === next.categoryLabel)) {
        next.categoryLabel = resolveCategoryLabel(next.kind)
      }
    }
    if (typeof patch.categoryLabel === 'string') {
      const cleanCat = patch.categoryLabel.trim()
      next.categoryLabel = cleanCat ? cleanCat.slice(0, 36) : resolveCategoryLabel(next.kind)
    }
    if (typeof patch.icon === 'string') {
      const cleanIcon = patch.icon.trim()
      if (cleanIcon) next.icon = cleanIcon.slice(0, 48)
      else delete next.icon
    }
    if (patch.fields !== undefined) {
      const cleanFields = sanitizeDynamicFields(patch.fields)
      if (cleanFields) next.fields = cleanFields
      else delete next.fields
    }
    if (typeof patch.name === 'string') {
      const name = patch.name.trim()
      if (!name) throw new Error('资源名称不能为空')
      next.name = name
    }
    if (typeof patch.description === 'string') {
      const desc = patch.description.trim()
      if (!desc) throw new Error('资源描述不能为空')
      next.description = desc
    }
    if (typeof patch.content === 'string') {
      const cleanContent = patch.content.trim()
      if (cleanContent) next.content = cleanContent
      else delete next.content
    }
    if (typeof patch.envName === 'string') {
      const cleanEnv = sanitizeEnvVarName(patch.envName)
      if (cleanEnv) next.envName = cleanEnv
      else delete next.envName
    }
    if (typeof patch.secret === 'string') {
      const cleanSecret = patch.secret.trim()
      if (cleanSecret) {
        next.secretMask = saveResourceSecret(id, cleanSecret, config.home)
        next.hasSecret = true
        if (!next.envName) {
          const derived = sanitizeEnvVarName(undefined, next.name)
          if (derived) next.envName = derived
        }
      } else {
        deleteResourceSecret(id, config.home)
        delete next.hasSecret
        delete next.secretMask
      }
    }
    if (Array.isArray(patch.tags)) {
      next.tags = patch.tags.map((t) => t.trim()).filter(Boolean)
    }
    if (typeof patch.online === 'boolean') next.online = patch.online
    if (typeof patch.needsApproval === 'boolean') next.needsApproval = patch.needsApproval
    if (patch.costTier !== undefined) next.costTier = patch.costTier
    if (patch.profile !== undefined) {
      if (patch.profile !== null && !PROFILES.includes(patch.profile)) {
        throw new Error(`非法 profile：${String(patch.profile)}`)
      }
      next.profile = patch.profile
    }

    this.store.append('resource.upsert', next)
    this.refreshSystemPromptMirror()
    return next
  }

  deleteResource(id: string): void {
    const existing = this.store.state.resources[id]
    if (!existing) throw new Error(`资源不存在：${id}`)
    if (existing.meta?.managedExternal === true) {
      saveSettings({ externalServers: listExternalServers().filter((s) => s.id !== id) })
    }
    deleteResourceSecret(id, config.home)
    this.store.append('resource.removed', { id })
    this.refreshSystemPromptMirror()
  }

  collectInjectedResourceEnv(): Record<string, string> {
    const out: Record<string, string> = {}
    for (const res of Object.values(this.store.state.resources)) {
      if (!res.online || !res.hasSecret || !res.envName) continue
      const val = getResourceSecret(res.id, config.home)
      if (val) out[res.envName] = val
    }
    return out
  }

  exportResourceSecrets(): Record<string, string> {
    const out: Record<string, string> = {}
    for (const res of Object.values(this.store.state.resources)) {
      if (!res.hasSecret) continue
      const val = getResourceSecret(res.id, config.home)
      if (val) out[res.id] = val
    }
    return out
  }

  mergeStandaloneDelta(delta: {
    sessions?: Session[]
    messages?: Message[]
    tools?: ToolCallRecord[]
    tasks?: Task[]
    resources?: Array<CreateResourceBody & { id?: string; createdAt?: number; updatedAt?: number; online?: boolean }>
    personaFiles?: Array<{ target: string; content: string }>
    spaces?: SpaceBundle[]
  }): {
    mergedSessions: number
    mergedMessages: number
    mergedTasks: number
    mergedResources: number
    mergedPersona: number
    mergedSpaces: number
  } {
    let mergedSessions = 0
    let mergedMessages = 0
    let mergedTasks = 0
    let mergedResources = 0
    let mergedPersona = 0
    let mergedSpaces = 0

    for (const s of delta.sessions ?? []) {
      if (!s?.id || !s.title) continue
      const cur = this.store.state.sessions[s.id]
      if (!cur || s.updatedAt > cur.updatedAt) {
        this.store.append('session.upsert', {
          id: s.id,
          title: s.title,
          branchContext: cur?.branchContext ?? (typeof s.branchContext === 'string' ? Array.from(s.branchContext).slice(-6000).join('') : undefined),
          createdAt: cur?.createdAt ?? s.createdAt ?? Date.now(),
          updatedAt: Math.max(cur?.updatedAt ?? 0, s.updatedAt ?? Date.now()),
        })
        mergedSessions += 1
      }
    }

    for (const t of (delta.tools ?? []).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))) {
      if (!t?.callId || !t.sessionId || this.store.state.tools[t.callId]) continue
      const sanitizedArgs =
        t.args && typeof t.args === 'object' && 'secret' in (t.args as Record<string, unknown>)
          ? { ...(t.args as Record<string, unknown>), secret: '••••' }
          : t.args
      this.store.append(
        'tool.finished',
        {
          ...t,
          args: sanitizedArgs,
          seq: this.store.state.seq + 1,
        },
        t.sessionId,
      )
    }

    for (const m of (delta.messages ?? []).sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))) {
      if (!m?.id || !m.sessionId || this.store.state.messages[m.id]) continue
      if (!this.store.state.sessions[m.sessionId]) {
        const now = m.createdAt || Date.now()
        this.store.append('session.upsert', {
          id: m.sessionId,
          title: m.text?.slice(0, 18) || '手机单机会话',
          createdAt: now,
          updatedAt: now,
        })
      }
      this.store.append(
        'message.upsert',
        {
          id: m.id,
          seq: this.store.state.seq + 1,
          sessionId: m.sessionId,
          runId: m.runId ?? null,
          role: m.role === 'user' ? 'user' : 'assistant',
          agent: m.agent ?? (m.role === 'assistant' ? 'dispatcher' : null),
          text: m.text ?? '',
          ...(m.attachments?.length ? { attachments: m.attachments } : {}),
          createdAt: m.createdAt || Date.now(),
        },
        m.sessionId,
      )
      this.touchSession(m.sessionId)
      mergedMessages += 1
    }

    for (const task of delta.tasks ?? []) {
      if (!task?.id || !task.title) continue
      const cur = this.store.state.tasks[task.id]
      if (!cur || (task.updatedAt ?? 0) > cur.updatedAt) {
        this.store.append(
          'task.upsert',
          {
            id: task.id,
            sessionId: task.sessionId || cur?.sessionId || Object.keys(this.store.state.sessions)[0] || 'ses-main',
            parentId: task.parentId ?? cur?.parentId ?? null,
            title: task.title,
            objective: task.objective ?? cur?.objective ?? '',
            phase: TASK_PHASES.includes(task.phase) ? task.phase : 'pending',
            resourceId: task.resourceId ?? cur?.resourceId ?? null,
            runId: task.runId ?? cur?.runId ?? null,
            blockerCode: task.blockerCode ?? null,
            blockerNote: task.blockerNote ?? null,
            allocation: task.allocation ?? cur?.allocation ?? null,
            usage: task.usage ?? cur?.usage,
            createdAt: cur?.createdAt ?? task.createdAt ?? Date.now(),
            updatedAt: task.updatedAt ?? Date.now(),
            revision: (cur?.revision ?? 0) + 1,
          },
          task.sessionId,
        )
        mergedTasks += 1
      }
    }

    for (const r of delta.resources ?? []) {
      if (!r?.kind || !r?.name?.trim() || !r?.description?.trim()) continue
      if (r.id && this.store.state.resources[r.id]) {
        const cur = this.store.state.resources[r.id]!
        if ((r.updatedAt ?? 0) > cur.updatedAt) {
          this.patchResource(r.id, {
            kind: r.kind,
            categoryLabel: r.categoryLabel,
            icon: r.icon,
            fields: r.fields,
            name: r.name,
            description: r.description,
            content: r.content,
            envName: r.envName,
            ...(typeof r.secret === 'string' && r.secret.trim() ? { secret: r.secret } : {}),
            tags: r.tags,
            online: r.online,
            needsApproval: r.needsApproval,
          })
          mergedResources += 1
        }
        continue
      }
      const id = r.id && r.id.startsWith('res-') ? r.id : newId('res')
      const kind = normalizeDynamicKind(r.kind)
      const categoryLabel = resolveCategoryLabel(kind, r.categoryLabel)
      const fields = sanitizeDynamicFields(r.fields)
      const rawSecret = typeof r.secret === 'string' ? r.secret.trim() : ''
      let hasSecret = false
      let secretMask: string | undefined
      if (rawSecret) {
        secretMask = saveResourceSecret(id, rawSecret, config.home)
        hasSecret = Boolean(secretMask)
      }
      const envName = sanitizeEnvVarName(r.envName, kind === 'api_key' || hasSecret ? r.name : '')
      const now = Date.now()
      const resource: Resource = {
        id,
        kind,
        categoryLabel,
        ...(r.icon?.trim() ? { icon: r.icon.trim() } : {}),
        ...(fields ? { fields } : {}),
        name: r.name.trim(),
        description: r.description.trim(),
        ...(r.content?.trim() ? { content: r.content.trim() } : {}),
        ...(envName ? { envName } : {}),
        ...(hasSecret ? { hasSecret, secretMask } : {}),
        tags: (r.tags ?? []).map((t) => t.trim()).filter(Boolean),
        profile: null,
        costTier: 'free',
        meta: { userCreated: true },
        needsApproval: r.needsApproval ?? (kind === 'device'),
        online: r.online ?? true,
        createdAt: r.createdAt ?? now,
        updatedAt: r.updatedAt ?? now,
      }
      this.store.append('resource.upsert', resource)
      mergedResources += 1
    }

    for (const pf of delta.personaFiles ?? []) {
      if (!pf?.target?.trim() || typeof pf.content !== 'string') continue
      try {
        this.updatePersona(pf.target, pf.content, 'replace')
        mergedPersona += 1
      } catch {
        // ignore invalid persona paths
      }
    }

    for (const spBundle of delta.spaces ?? []) {
      try {
        const merged = spaceStore.mergeStandaloneSpaceBundle(spBundle, config.home)
        if (merged) {
          this.store.append('space.upsert', merged.space)
          mergedSpaces += 1
        }
      } catch {
        // ignore invalid standalone space bundle
      }
    }

    if (mergedResources > 0) {
      this.refreshSystemPromptMirror()
    }

    return { mergedSessions, mergedMessages, mergedTasks, mergedResources, mergedPersona, mergedSpaces }
  }

  /* ── 全能主脑运行 + 并行/跨设备子代理 ──────────────────── */

  private async runMainAgent(
    sessionId: string,
    ephemeralPrompt?: string,
  ): Promise<void> {
    let nextEphemeral = ephemeralPrompt
    do {
      const lastUserMsg =
        Object.values(this.store.state.messages)
          .filter((m) => m.sessionId === sessionId && m.role === 'user')
          .sort((a, b) => a.seq - b.seq)
          .pop()?.text ?? ''

      const res = await this.runAgent({
        sessionId,
        agent: 'dispatcher',
        title: nextEphemeral ? '浏览器交还接续' : '主助手执行',
        tools: this.followUps.enabled && sessionId === this.findMainSessionId()
          ? mainTools : mainTools.filter(t => t.name !== 'follow_up'),
        ...(nextEphemeral ? { ephemeralPrompt: nextEphemeral } : {}),
      })
      const finished = this.store.state.runs[res.runId]
      nextEphemeral = finished?.status === 'cancelled'
        ? '[运行时通知：上一轮因用户打断而取消。用户最新消息拥有最高优先级；先直接回应最新消息，除非用户明确要求继续，否则不要恢复旧任务。]'
        : undefined
      // 主脑在本机直接执行了实操工具时，同样自动记录经验以沉淀高频 SOP 技能
      const usedTools = Object.values(this.store.state.tools)
        .filter((t) => t.runId === res.runId)
        .map((t) => t.name)
      if (finished?.status === 'completed' && usedTools.some((name) => ACTION_TOOL_NAMES.has(name)) && lastUserMsg.trim()) {
        this.recordDirectEpisode({
          sessionId,
          runId: res.runId,
          promptText: lastUserMsg,
          outcome: 'completed',
          blockerCode: null,
        })
      }
    } while ((this.pendingInterjections.get(sessionId)?.length ?? 0) > 0 && !this.isBusy(sessionId))
  }

  private runtimeEnvironmentSummary(): string {
    const allRes = Object.values(this.store.state.resources)
    const resText = allRes.length
      ? allRes
          .map(
            (r) =>
              `${r.id}[${r.categoryLabel ?? r.kind}:${r.kind}]「${r.name}」${r.online ? '' : '(离线)'}${r.envName ? `(env:$${r.envName})` : ''}`,
          )
          .join('、')
      : '当前资源库为空（可在对话中根据用户需要询问并创建单元模型、API Key、远程设备或技能工作流）'
    return `已登记统一资源=${resText}`
  }

  private recentSessionDigest(sessionId: string): string {
    const recent = Object.values(this.store.state.messages)
      .filter((m) => m.sessionId === sessionId && !m.intermediate && m.text.trim().length > 0)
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
  ): Promise<string> {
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

        const resolvedEndpoint = this.provider.resolve({})
        const effectiveTier: ModelTier = resolvedEndpoint?.tier ?? 'balanced'
        const effectiveResourceId = targetDevice?.id ?? 'res-device-local'
        const allocation: TaskAllocation = {
          modelId: resolvedEndpoint?.id ?? null,
          modelTier: effectiveTier,
          resourceIds: [effectiveResourceId, ...(resolvedEndpoint ? [resolvedEndpoint.id] : [])],
          rationale: targetDevice
            ? `跨物理设备委派至「${targetDevice.name}」`
            : '并行子代理执行',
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
  ): Promise<{ runId: string; text: string; attachments?: Attachment[]; steps: number; tokenIn: number; tokenOut: number }> {
    const runId = opts.runId ?? newId('run')
    const agent = opts.agent
    const controller = new AbortController()
    const startedAt = Date.now()
    const resolved = this.provider.resolve({ modelId: opts.modelId })
    // 只有主脑直接向主聊天写入消息气泡；子代理静默跑完后通过工具结果汇总给主脑，避免聊天流刷屏重复气泡
    const emitChatBubbles = agent === 'dispatcher'

    const run: Run = {
      id: runId,
      sessionId: opts.sessionId,
      agent,
      parentRunId: opts.parentRunId ?? null,
      title: opts.title ?? (agent === 'dispatcher' ? '主助手执行' : '并行子代理'),
      ...(opts.scheduleId ? { scheduleId: opts.scheduleId } : {}),
      ...(opts.scheduleName ? { scheduleName: opts.scheduleName } : {}),
      status: 'running',
      modelId: resolved?.id,
      model: resolved?.model ?? this.provider.model,
      protocol: resolved?.protocol,
      startedAt,
      stepCount: 0,
      tokenIn: 0,
      tokenOut: 0,
    }
    this.store.append('run.started', run, opts.sessionId)
    this.active.set(runId, controller)

    const systemContent =
      agent === 'dispatcher'
        ? this.refreshSystemPromptMirror() + (opts.sessionId === this.findMainSessionId() ? this.followUps.prompt() : '')
        : (opts.systemOverride ?? subagentPrompt({ workspace: config.workspace }))

    const seenMessageIds = new Set<string>()
    const messages: ChatMessage[] = [{ role: 'system', content: systemContent }]

    const drainSessionInterjections = (): ChatMessage[] => {
      if (agent !== 'dispatcher') return []
      const queued = this.pendingInterjections.get(opts.sessionId)
      if (!queued || queued.length === 0) return []
      this.pendingInterjections.delete(opts.sessionId)
      const out: ChatMessage[] = []
      for (const m of queued) {
        if (!m.id.startsWith('sys-') && seenMessageIds.has(m.id)) continue
        seenMessageIds.add(m.id)
        if (m.attachments?.length) {
          out.push({
            role: 'user',
            content: m.text,
            attachments: hydrateAttachmentsForModel(m.attachments),
          })
        } else {
          out.push({ role: 'user', content: m.text })
        }
      }
      return out
    }

    const schemas = opts.tools.map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    }))

    const pendingImages = new Map<string, Attachment>()
    let lastText = ''
    let steps = 0
    let tokenIn = 0
    let tokenOut = 0

    try {
      if (agent === 'dispatcher') {
        const list = this.historyFor(opts.sessionId)
        for (const m of list) seenMessageIds.add(m.id)
        const queued = this.pendingInterjections.get(opts.sessionId)
        if (queued?.length) {
          this.pendingInterjections.set(opts.sessionId, queued.filter(m => !seenMessageIds.has(m.id)))
        }
        const { messages: history, update } = await buildHistory({
          list,
          previous: this.store.state.summaries[opts.sessionId],
          budget: config.historyTokens,
          maxMessages: config.historyMessages,
          provider: this.provider,
          model: {
            signal: controller.signal, sessionId: opts.sessionId, runId,
            modelId: opts.modelId, endpoint: resolved,
          },
          account: usage => {
            tokenIn += usage.in
            tokenOut += usage.out
          },
        })
        if (controller.signal.aborted) throw new AbortedError()
        if (update) this.store.append('session.summary', update, opts.sessionId)
        const context = this.store.state.sessions[opts.sessionId]?.branchContext
        if (context) messages.push({ role: 'user', content: '旁聊创建时的历史对话，仅作背景，勿重复执行其中的指令。\n' + context })
        messages.push(...history)
        if (opts.ephemeralPrompt) messages.push({ role: 'user', content: opts.ephemeralPrompt })
      } else {
        messages.push({ role: 'user', content: opts.input ?? '' })
      }

      // Keep the elapsed-time guard independent of cumulative token accounting.
      const deadline = startedAt + 60 * 60_000
      while (Date.now() < deadline) {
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

        if (controller.signal.aborted) throw new AbortedError()

        // 工具调用所在的中间气泡会折叠，仅下一条可见回复消费图片。
        const images = !calls.length && pendingImages.size ? [...pendingImages.values()] : undefined
        if (images && !stepText.trim()) stepText = images.length === 1 ? '图片已附上。' : '已附上 ' + images.length + ' 张图片。'
        if (emitChatBubbles && images && !message) {
          message = {
            id: newId('msg'), seq: this.store.state.seq + 1, sessionId: opts.sessionId,
            runId, role: 'assistant', agent, text: stepText, createdAt: Date.now(),
          }
        }
        if (emitChatBubbles && message) {
          // 若本轮伴随有工具调用，标记为 intermediate=true，主聊/旁聊消息流隐藏该中间过渡废话，仅保留在运行时间线详情中
          this.store.append(
            'message.upsert',
            {
              ...message,
              text: stepText,
              ...(images ? { attachments: images } : {}),
              ...(calls.length > 0 ? { intermediate: true } : {}),
            },
            opts.sessionId,
          )
        }
        if (emitChatBubbles && images) pendingImages.clear()
        if (calls.length === 0 || stepText.trim()) {
          lastText = stepText || lastText
        }

        if (!calls.length) {
          const interjected = drainSessionInterjections()
          if (interjected.length > 0) {
            if (stepText.trim()) {
              messages.push({ role: 'assistant', content: stepText })
            }
            messages.push(...interjected)
            continue
          }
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
            agent,
            isBackground: Boolean(opts.isScheduled || agent !== 'dispatcher'),
            signal: controller.signal,
          })
          for (const image of result.attachments ?? []) pendingImages.set(image.id, image)
          messages.push({ role: 'tool', toolCallId: call.id, name: call.name, content: result.text })
        }

        if (controller.signal.aborted) throw new AbortedError()
        // 仅注入未触发抢占的系统协同通知。
        const interjectedAfterTools = drainSessionInterjections()
        if (interjectedAfterTools.length > 0) {
          messages.push(...interjectedAfterTools)
        }
      }

      if (controller.signal.aborted) throw new AbortedError()
      if (Date.now() >= deadline) {
        throw new BudgetExhaustedError('本次执行已持续一小时，请检查进度后再继续。')
      }

      // 若前台主聊本轮生成了 Generative UI 卡片但最末轮未输出可见气泡文本，补一条空锚点消息将卡片固定在当前时序位置，杜绝卡片沉底漂移
      if (emitChatBubbles && !opts.isScheduled) {
        const hasVisibleMsg = Object.values(this.store.state.messages).some(
          (m) =>
            m.sessionId === opts.sessionId &&
            m.runId === runId &&
            m.role === 'assistant' &&
            !m.intermediate,
        )
        const hasUiTool = Object.values(this.store.state.tools).some(
          (t) => t.sessionId === opts.sessionId && t.runId === runId && Boolean(t.ui),
        )
        if (!hasVisibleMsg && hasUiTool) {
          const anchorMsg: Message = {
            id: newId('msg'),
            seq: this.store.state.seq + 1,
            sessionId: opts.sessionId,
            runId,
            role: 'assistant',
            agent,
            text: '',
            createdAt: Date.now(),
          }
          this.store.append('message.upsert', anchorMsg, opts.sessionId)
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
      return { runId, text: lastText, steps, tokenIn, tokenOut,
        ...(pendingImages.size ? { attachments: [...pendingImages.values()] } : {}),
      }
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
      if (aborted && emitChatBubbles) {
        // Hide the empty placeholder from a cancelled stream.
        for (const m of Object.values(this.store.state.messages)) {
          if (m.runId === runId && m.role === 'assistant' && !m.text.trim() && !m.intermediate) {
            this.store.append('message.upsert', { ...m, intermediate: true }, opts.sessionId)
          }
        }
      }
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
      browserRunEnded(runId)
      this.active.delete(runId)
    }
  }

  private async *streamWithGuard(
    stream: AsyncGenerator<StreamEvent>,
    signal: AbortSignal,
  ): AsyncGenerator<StreamEvent> {
    let rejectAbort: (error: Error) => void = () => {}
    const aborted = new Promise<never>((_, reject) => { rejectAbort = reject })
    const onAbort = () => rejectAbort(new AbortedError())
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      if (signal.aborted) throw new AbortedError()
      while (true) {
        const next = await Promise.race([stream.next(), aborted])
        if (signal.aborted) throw new AbortedError()
        if (next.done) break
        yield next.value
      }
    } finally {
      signal.removeEventListener('abort', onAbort)
      // An uncooperative provider may still be waiting for its next event.
      void stream.return(undefined).catch(() => {})
    }
  }

  private historyFor(sessionId: string): Message[] {
    return Object.values(this.store.state.messages)
      .filter((m) => m.sessionId === sessionId)
      .filter((m) => m.role === 'user' || (m.agent === 'dispatcher' && !m.intermediate && m.text.trim().length > 0))
      .sort((a, b) => a.seq - b.seq)
  }

  private async execTool(
    tool: ToolDef,
    call: ToolCall,
    scope: {
      sessionId: string
      runId: string
      agent: RunAgent
      isBackground: boolean
      signal: AbortSignal
    },
  ): Promise<{ text: string; attachments?: Attachment[] }> {
    const seq = this.store.state.seq + 1
    const sanitizedArgs =
      call.args && typeof call.args === 'object' && typeof call.args.secret === 'string' && call.args.secret.trim()
        ? { ...call.args, secret: maskResourceSecret(call.args.secret) }
        : call.args
    const record = {
      callId: call.id,
      seq,
      sessionId: scope.sessionId,
      runId: scope.runId,
      name: call.name,
      args: call.name === 'send_image' && typeof sanitizedArgs?.source === 'string'
        ? { source: sanitizedArgs.source.split(/[?#]/)[0]?.slice(0, 512) }
        : sanitizedArgs,
      status: 'running' as const,
      startedAt: Date.now(),
    }
    this.store.append('tool.started', record, scope.sessionId)

    const ctx: ToolContext = {
      sessionId: scope.sessionId,
      runId: scope.runId,
      workspace: config.workspace,
      agent: scope.agent,
      isBackground: scope.isBackground,
      signal: scope.signal,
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
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .map((r) => ({
            id: r.id,
            kind: r.kind,
            categoryLabel: r.categoryLabel,
            icon: r.icon,
            fields: r.fields,
            name: r.name,
            description: r.description,
            content: r.content,
            envName: r.envName,
            hasSecret: r.hasSecret,
            secretMask: r.secretMask,
            tags: r.tags,
            costTier: r.costTier,
            online: r.online,
          })),
      readResource: (id) => this.store.state.resources[id] ?? null,
      createResource: (input) => this.createResource(input),
      updateResource: (id, patch) => this.patchResource(id, patch),
      deleteResource: (id) => this.deleteResource(id),
      getInjectedResourceEnv: () => this.collectInjectedResourceEnv(),
      readSkill: (id) => {
        const resSkill = this.store.state.resources[id]
        if (resSkill?.content) return resSkill.content
        return this.memory.getSkill(id)?.body ?? `没有这条技能：${id}`
      },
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
      spawnSubagents: (tasks) => this.spawnSubagents(scope.sessionId, scope.runId, tasks),
      listSchedules: () => this.listSchedules(),
      createSchedule: (input) => this.createSchedule(input),
      updateSchedule: (id, patch) => this.patchSchedule(id, patch),
      deleteSchedule: (id) => this.deleteSchedule(id),
      listSpaces: () => this.listSpaces(),
      getSpaceBundle: (id) => this.getSpaceBundle(id),
      upsertSpace: (input) => this.upsertSpace(input),
      updateSpaceData: (id, body) => this.updateSpaceData(id, body),
      rollbackSpace: (id, version) => this.rollbackSpace(id, version),
      deleteSpace: (id) => this.deleteSpace(id),
      listSideChats: () => this.listSideChats(),
      createSideChat: (input) => this.createSideChat(input, scope.sessionId),
    }

    try {
      if (tool.name === 'follow_up' && (!this.followUps.enabled || scope.sessionId !== this.findMainSessionId() || scope.isBackground)) {
        throw new Error('主聊主动跟进已停用或当前不是主聊')
      }
      if (scope.signal.aborted) throw new AbortedError()
      const result = await tool.run(call.args, ctx)
      if (scope.signal.aborted) throw new AbortedError()
      const uiPayload = !scope.isBackground && scope.agent === 'dispatcher' ? result.ui : undefined
      this.store.append(
        'tool.finished',
        {
          ...record,
          status: 'ok',
          result: result.text,
          ...(uiPayload ? { ui: uiPayload } : {}),
          endedAt: Date.now(),
          durationMs: Date.now() - record.startedAt,
        },
        scope.sessionId,
      )
      return { text: result.text, attachments: result.attachments }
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
      return { text: `工具 ${call.name} 失败：${message}` }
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

    // 技能与工作流资源改由主助手在对话中询问用户确认后通过 resource_create 统一创建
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

    // 技能与工作流资源统一由助手在对话中询问用户确认后通过 resource_create 创建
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
        categoryLabel: srv.kind === 'device' ? '远程电脑设备的资源' : '连接器',
        icon: srv.kind === 'device' ? 'desktopcomputer' : 'powerplug.fill',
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



  private requestApproval(input: {
    sessionId: string
    runId: string
    callId: string
    tool: string
    title: string
    detail: string
    ui?: GenerativeUIPayload
    alwaysAsk?: boolean
  }): Promise<boolean> {
    if (!input.alwaysAsk && config.approval === 'auto') return Promise.resolve(true)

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
      ...(input.ui ? { ui: input.ui } : {}),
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
    const mainId = this.findMainSessionId()

    // 清理早期版本为定时任务自动创建的「定时 · xxx」旁聊，并解绑旧 sessionId
    for (const sess of Object.values(this.store.state.sessions)) {
      if (sess.id === mainId) continue
      if (sess.title.startsWith('定时 · ') && !this.isBusy(sess.id)) {
        this.store.append('session.removed', { id: sess.id }, sess.id)
      }
    }

    for (const sc of Object.values(this.store.state.schedules)) {
      const needsFixStatus = sc.lastStatus === 'running'
      const needsClearSession = sc.sessionId !== null
      const nextRunAt = sc.enabled ? computeNextRun(sc.cron, now) : null
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
      const overdue = sc.enabled && sc.nextRunAt && sc.nextRunAt < Math.floor(now / 60000) * 60000
      if (needsFixStatus || needsClearSession || sc.nextRunAt !== nextRunAt || sc.timeZone !== timeZone) {
        this.store.append('schedule.upsert', {
          ...sc,
          timeZone,
          missedAt: overdue ? sc.nextRunAt : sc.missedAt,
          sessionId: null,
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
