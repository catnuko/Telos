import { config } from './config'
import { EventStore, newId } from './store'
import { createProvider } from './provider'
import { setPermissionBridge } from './opencode'
import { sessionFromKey } from './mcp'
import { Memory, type Skill } from './memory'
import type { AgentToolEvent, ChatMessage, Provider, StreamEvent, ToolCall } from './provider'
import { dispatcherTools, workerTools, type ToolContext, type ToolDef } from './tools'
import { dispatcherPrompt, workerPrompt } from './prompts'
import type {
  Approval,
  BlockerCode,
  HarnessEvent,
  Message,
  Resource,
  ResourceKind,
  Run,
  RunAgent,
  Session,
  Task,
  TaskPhase,
  WorkerProfile,
} from '../shared/protocol'

const TASK_PHASES: TaskPhase[] = ['pending', 'running', 'blocked', 'completed', 'cancelled']
const BLOCKERS: BlockerCode[] = ['needs_human', 'resource_offline', 'budget_exhausted', 'error']
const RESOURCE_KINDS: ResourceKind[] = ['agent', 'skill', 'mcp', 'device']
const PROFILES: WorkerProfile[] = ['general', 'coder', 'researcher']

const PROFILE_TOOLS: Record<WorkerProfile, string[]> = {
  general: ['fs_list', 'fs_read', 'fs_write', 'shell_exec', 'web_fetch'],
  coder: ['fs_list', 'fs_read', 'fs_write', 'shell_exec'],
  researcher: ['fs_list', 'fs_read', 'web_fetch'],
}

class AbortedError extends Error {
  constructor() {
    super('cancelled')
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
}

export class Engine {
  private readonly store = new EventStore()
  private readonly memory = new Memory()
  private provider: Provider = createProvider()
  private readonly active = new Map<string, AbortController>()
  private readonly approvals = new Map<string, (ok: boolean) => void>()

  constructor() {
    // 执行内核（ACP）的权限请求最终落到 Telos 自己的审批卡片上
    setPermissionBridge((ask) =>
      this.requestApproval({
        sessionId: ask.sessionId,
        runId: ask.runId || 'run-acp',
        callId: newId('acp'),
        tool: ask.tool,
        title: ask.title,
        detail: ask.detail,
      }),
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

  /** 设置变更后热替换 provider：不重启进程、不丢事件日志。 */
  reloadProvider(): void {
    this.provider = createProvider()
  }

  /** 所有终端（web / cli / 未来的 IM）共用同一条事件流。 */
  subscribe(fn: (ev: HarnessEvent) => void): () => void {
    return this.store.subscribe(fn)
  }

  init(): void {
    this.memory.load()
    this.seedResources()
    this.ensureSkillResources()
    this.reconcileCrashedRuns()
    this.store.compactIfNeeded()
  }

  /** 记忆的快照：给 /api/memory 与 UI 的「进化」面板用。 */
  memorySnapshot() {
    return this.memory.snapshot()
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

  /**
   * 删除会话：连同它的消息、任务、运行记录一起删（事件里只带 id，投影负责级联）。
   * 正在跑的时候拒绝——删除一个活着的会话，等于把运行器的写入目标抽掉。
   */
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

  postUserMessage(sessionId: string, text: string): Message {
    const session = this.ensureSession(sessionId)
    if (this.isBusy(sessionId)) throw new Error('该会话正在执行中，请等待当前任务结束')
    const seq = this.store.state.seq + 1
    const message: Message = {
      id: newId('msg'),
      seq,
      sessionId,
      runId: null,
      role: 'user',
      agent: null,
      text: text.trim(),
      createdAt: Date.now(),
    }
    this.store.append('message.upsert', message, sessionId)
    const patch: Session = {
      ...session,
      title: session.title === '新会话' ? message.text.slice(0, 24) || '新会话' : session.title,
      updatedAt: Date.now(),
    }
    this.store.append('session.upsert', patch)
    void this.runDispatcher(sessionId).catch((err: unknown) => {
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
    // 级联取消由本次运行派出的子 worker，避免主控停了但后台执行者仍在跑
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
    // 这次运行及子运行里还挂着等审批的工具，直接判拒：
    // 否则 MCP 那条 HTTP 请求会一直吊着，opencode 侧也卡在工具调用上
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

  /* ── 任务 ─────────────────────────────────────────────── */

  createTask(
    sessionId: string,
    input: { title: string; objective: string; parentId?: string | null; resourceId?: string | null },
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
      createdAt: now,
      updatedAt: now,
      revision: 1,
    }
    this.store.append('task.upsert', task, sessionId)
    this.touchSession(sessionId)
    return task
  }

  patchTask(id: string, patch: Partial<Pick<Task, 'title' | 'objective' | 'phase' | 'resourceId' | 'blockerCode' | 'blockerNote' | 'runId'>>): Task {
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
    needsApproval?: boolean
  }): Resource {
    if (!RESOURCE_KINDS.includes(input.kind)) throw new Error(`非法 kind：${input.kind}`)
    const now = Date.now()
    const profile = input.profile && PROFILES.includes(input.profile) ? input.profile : input.kind === 'agent' ? 'general' : null
    const resource: Resource = {
      id: newId('res'),
      kind: input.kind,
      name: input.name.trim(),
      description: input.description.trim(),
      tags: (input.tags ?? []).map((t) => t.trim()).filter(Boolean),
      profile,
      needsApproval: input.needsApproval ?? true,
      online: true,
      createdAt: now,
      updatedAt: now,
    }
    this.store.append('resource.upsert', resource)
    return resource
  }

  patchResource(id: string, patch: Partial<Pick<Resource, 'name' | 'description' | 'tags' | 'online' | 'needsApproval' | 'profile'>>): Resource {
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

  private async runDispatcher(sessionId: string): Promise<void> {
    const tools = dispatcherTools
    await this.runAgent({
      sessionId,
      agent: 'dispatcher',
      profile: 'general',
      tools,
    })
  }

  private async runAgent(
    opts: RunOptions & { tools: ToolDef[] },
  ): Promise<{ runId: string; text: string }> {
    const runId = opts.runId ?? newId('run')
    const agent = opts.agent
    const controller = new AbortController()
    const startedAt = Date.now()
    const run: Run = {
      id: runId,
      sessionId: opts.sessionId,
      agent,
      parentRunId: opts.parentRunId ?? null,
      title: agent === 'dispatcher' ? '主控调度' : `执行者 · ${opts.profile ?? 'general'}`,
      status: 'running',
      startedAt,
      stepCount: 0,
      tokenIn: 0,
      tokenOut: 0,
    }
    this.store.append('run.started', run, opts.sessionId)
    this.active.set(runId, controller)

    const messages: ChatMessage[] = agent === 'dispatcher'
      ? [
          { role: 'system', content: dispatcherPrompt(config.workspace, this.memory.promptBlock()) },
          ...this.historyFor(opts.sessionId),
        ]
      : [
          { role: 'system', content: workerPrompt(opts.profile ?? 'general', config.workspace) },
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
    // 执行内核（ACP）自己跑的工具调用：callId -> 已落库的起始信息，结束时补全同一条
    const agentTools = new Map<string, { seq: number; at: number; name: string; args: unknown }>()

    try {
      while (steps < config.maxSteps) {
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
        })

        for await (const ev of this.streamWithGuard(stream, controller.signal)) {
          if (ev.type === 'tool') {
            this.recordAgentTool(opts.sessionId, runId, ev.tool, agentTools)
            continue
          }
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

        if (!calls.length) break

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
          })
          messages.push({ role: 'tool', toolCallId: call.id, name: call.name, content: result })
        }

        if (steps >= config.maxSteps) {
          this.notice(opts.sessionId, 'warn', `已达到单轮最大步数 ${config.maxSteps}，本轮提前结束。`)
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
      return { runId, text: lastText }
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
        // 失败原因写到对话里，否则用户只看到"没反应"
        const message: Message = {
          id: newId('msg'),
          seq: this.store.state.seq + 1,
          sessionId: opts.sessionId,
          runId,
          role: 'assistant',
          agent,
          text: `这一轮没能开始：${errorText(err)}`,
          createdAt: Date.now(),
        }
        this.store.append('message.upsert', message, opts.sessionId)
        throw err
      }
      return { runId, text: '' }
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
    return Object.values(this.store.state.messages)
      .filter((m) => m.sessionId === sessionId)
      .sort((a, b) => a.seq - b.seq)
      .filter((m) => m.role === 'user' || (m.agent === 'dispatcher' && m.text.trim().length > 0))
      .slice(-config.historyMessages)
      .map((m) => ({ role: m.role, content: m.text }))
  }

  /**
   * 执行内核自己跑的工具（opencode 通过 ACP 上报）。
   * 这类调用不由我们执行：ACP 先给一条 in_progress，结束时再给 completed/failed，
   * 所以同一个 callId 要落到同一条记录上，界面才不会出现两条半截卡片。
   */
  private recordAgentTool(
    sessionId: string,
    runId: string,
    tool: AgentToolEvent,
    started: Map<string, { seq: number; at: number; name: string; args: unknown }>,
  ): void {
    const known = started.get(tool.callId)
    const ended = tool.status === 'completed' || tool.status === 'failed' || tool.status === 'cancelled'

    if (!known && !ended) {
      const seq = this.store.state.seq + 1
      const at = Date.now()
      started.set(tool.callId, { seq, at, name: tool.name, args: tool.args })
      this.store.append(
        'tool.started',
        {
          callId: tool.callId,
          seq,
          sessionId,
          runId,
          name: tool.name,
          args: tool.args ?? {},
          status: 'running',
          startedAt: at,
        },
        sessionId,
      )
      return
    }

    if (!ended) return

    const at = known?.at ?? Date.now()
    const error = tool.status === 'failed'
    this.store.append(
      'tool.finished',
      {
        callId: tool.callId,
        seq: known?.seq ?? this.store.state.seq + 1,
        sessionId,
        runId,
        name: tool.name || known?.name || 'tool',
        args: tool.args ?? known?.args ?? {},
        status: error ? 'error' : 'ok',
        ...(error ? { error: tool.result ?? '执行失败' } : { result: tool.result }),
        startedAt: at,
        endedAt: Date.now(),
        durationMs: Date.now() - at,
      },
      sessionId,
    )
    started.delete(tool.callId)
  }

  private async execTool(
    tool: ToolDef,
    call: ToolCall,
    scope: { sessionId: string; runId: string },
  ): Promise<string> {
    return (await this.execToolDetailed(tool, call, scope)).text
  }

  /**
   * 单模型模式的入口：opencode 的主控会话通过 MCP 调 Telos 工具，请求最终落到这里。
   * 与双模型模式走的是同一套 execTool —— 审批、事件、任务库行为完全一致，
   * 区别只是「谁在决定调哪个工具」。
   */
  async runMcpTool(input: {
    sessionKey: string
    name: string
    args: Record<string, unknown>
  }): Promise<{ text: string; ok: boolean }> {
    const sessionId = sessionFromKey(input.sessionKey)
    if (!sessionId) throw new Error('这个会话没有挂 Telos MCP：只有主控会话能调用调度工具')
    if (!this.store.state.sessions[sessionId]) throw new Error(`会话不存在：${sessionId}`)

    const run = this.activeRun(sessionId)
    if (!run) throw new Error('当前没有正在执行的主控回合：工具调用没有可归属的运行')

    const tool = dispatcherTools.find((t) => t.name === input.name)
    if (!tool) {
      const names = dispatcherTools.map((t) => t.name).join(' / ')
      throw new Error(`没有这个工具：${input.name}（可用：${names}）`)
    }

    return this.execToolDetailed(
      tool,
      { id: newId('call'), name: tool.name, args: input.args ?? {} },
      { sessionId, runId: run.id },
    )
  }

  private async execToolDetailed(
    tool: ToolDef,
    call: ToolCall,
    scope: { sessionId: string; runId: string },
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
            online: r.online,
          })),
      readSkill: (id) => this.memory.getSkill(id)?.body ?? `没有这条技能：${id}`,
      delegate: (input) => this.delegate(scope.sessionId, scope.runId, input),
    }

    try {
      const result = await tool.run(call.args, ctx)
      this.store.append(
        'tool.finished',
        { ...record, status: 'ok', result: result.text, endedAt: Date.now(), durationMs: Date.now() - record.startedAt },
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
    input: { taskId: string; resourceId: string; objective: string; context?: string },
  ): Promise<string> {
    const task = this.store.state.tasks[input.taskId]
    if (!task) throw new Error(`任务不存在：${input.taskId}`)
    const resource = this.store.state.resources[input.resourceId]
    if (!resource) throw new Error(`资源不存在：${input.resourceId}`)
    if (!resource.online) throw new Error(`资源离线：${resource.name}`)

    const profile = resource.profile ?? 'general'
    const allowed = new Set(PROFILE_TOOLS[profile])
    const tools = workerTools.filter((t) => allowed.has(t.name))
    const runId = newId('run')

    this.patchTask(task.id, { phase: 'running', resourceId: resource.id, runId })
    const skill = resource.kind === 'skill'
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
      })
      this.patchTask(task.id, { phase: 'completed', runId })
      this.learn({ sessionId, task, resource, profile, outcome: 'completed', blockerCode: null, runId })
      return child.text.trim() || `执行者完成，但未返回文本（run ${runId}）。`
    } catch (err) {
      this.patchTask(task.id, {
        phase: 'blocked',
        blockerCode: 'error',
        blockerNote: errorText(err),
        runId,
      })
      this.learn({ sessionId, task, resource, profile, outcome: 'blocked', blockerCode: 'error', runId })
      throw err
    }
  }

  /**
   * 一次执行 = 一条经验。经验先落 L4 归档，再尝试固化成 L3 技能。
   * 固化不是「让模型写总结」，而是确定性规则：同类成功两次才建 SOP，
   * 这样技能树不会因为一次偶然成功就长出噪音。
   */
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
    this.notice(input.sessionId, 'info', `已固化为技能：${skill.name}（${skill.success}/${skill.attempts}）— 同类任务下次会直接复用它。`)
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
        this.store.append(
          'approval.resolved',
          { ...approval, status: 'denied' },
          input.sessionId,
        )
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

  /* ── 内部工具 ─────────────────────────────────────────── */

  private touchSession(sessionId: string): void {
    const session = this.store.state.sessions[sessionId]
    if (!session) return
    this.store.append('session.upsert', { ...session, updatedAt: Date.now() })
  }

  private notice(sessionId: string, level: 'info' | 'warn' | 'error', text: string): void {
    this.store.append('notice', { level, text }, sessionId)
  }

  private seedResources(): void {
    if (Object.keys(this.store.state.resources).length > 0) return
    const seeds: Array<{ id: string; name: string; description: string; tags: string[]; profile: WorkerProfile }> = [
      {
        id: 'res-worker',
        name: '通用执行者',
        description: '能读写文件、执行命令、检索网页，适合综合性任务。',
        tags: ['通用', '文件', '命令', '调研'],
        profile: 'general',
      },
      {
        id: 'res-coder',
        name: '编码执行者',
        description: '只处理代码、脚本与文件改动；没有联网工具，避免被网页噪声带偏。',
        tags: ['编码', '脚本', '重构', '文件'],
        profile: 'coder',
      },
      {
        id: 'res-researcher',
        name: '调研执行者',
        description: '只读资料与网页并整理结论；不能写文件、不能执行命令。',
        tags: ['调研', '网页', '资料', '摘要'],
        profile: 'researcher',
      },
    ]
    seeds.forEach((seed, index) => {
      const now = Date.now() + index
      const resource: Resource = {
        id: seed.id,
        kind: 'agent',
        name: seed.name,
        description: seed.description,
        tags: seed.tags,
        profile: seed.profile,
        needsApproval: true,
        online: true,
        createdAt: now,
        updatedAt: now,
      }
      this.store.append('resource.upsert', resource)
    })
  }

  /** 进程被强杀时，running 状态的 run 永远等不到 finished —— 启动时统一收尸。 */
  private reconcileCrashedRuns(): void {
    let changed = false
    for (const run of Object.values(this.store.state.runs)) {
      if (run.status !== 'running') continue
      this.store.append('run.finished', {
        ...run,
        status: 'failed',
        endedAt: Date.now(),
        error: '守护进程重启，本次运行已中断',
      }, run.sessionId)
      changed = true
    }
    for (const task of Object.values(this.store.state.tasks)) {
      if (task.phase !== 'running') continue
      this.store.append('task.upsert', {
        ...task,
        phase: 'blocked',
        blockerCode: 'error',
        blockerNote: '守护进程重启，执行中任务已中断',
        revision: task.revision + 1,
        updatedAt: Date.now(),
      }, task.sessionId)
      changed = true
    }
    if (changed) {
      // 收尸结果已经写入日志，无需再压缩；这里只是让类型检查器不把 changed 当未使用变量
      void changed
    }
  }
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message
  return String(err)
}
