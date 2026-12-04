/**
 * Telos protocol.
 *
 * 这一份文件同时被 daemon 与 web / cli 终端引用：
 * 它是「终端与守护进程之间唯一的契约」。任何新终端（CLI、TUI、IM bot、手机）
 * 只要实现这里的 ServerMsg / ClientMsg，就自动获得同一份状态与同一条事件流。
 */

export const PROTOCOL_VERSION = 1

/* ── 领域模型 ───────────────────────────────────────────── */

export type TaskPhase = 'pending' | 'running' | 'blocked' | 'completed' | 'cancelled'

export type BlockerCode = 'needs_human' | 'resource_offline' | 'budget_exhausted' | 'error'

export type ResourceKind = 'agent' | 'skill' | 'mcp' | 'device'

/** 执行者画像：决定 worker 拿到的工具子集，而不只是一个标签。 */
export type WorkerProfile = 'general' | 'coder' | 'researcher'

export type RunAgent = 'dispatcher' | 'worker'

export type RunStatus = 'running' | 'completed' | 'failed' | 'cancelled'

export interface Session {
  id: string
  title: string
  createdAt: number
  updatedAt: number
}

export interface Message {
  id: string
  seq: number
  sessionId: string
  runId: string | null
  role: 'user' | 'assistant'
  agent: RunAgent | null
  text: string
  createdAt: number
}

export interface ToolCallRecord {
  callId: string
  seq: number
  sessionId: string
  runId: string
  name: string
  args: unknown
  status: 'running' | 'ok' | 'error' | 'denied'
  result?: string
  error?: string
  startedAt: number
  endedAt?: number
  durationMs?: number
}

export interface Task {
  id: string
  sessionId: string
  parentId: string | null
  title: string
  objective: string
  phase: TaskPhase
  resourceId: string | null
  runId: string | null
  blockerCode: BlockerCode | null
  blockerNote: string | null
  createdAt: number
  updatedAt: number
  revision: number
}

export interface Resource {
  id: string
  kind: ResourceKind
  name: string
  description: string
  tags: string[]
  profile: WorkerProfile | null
  needsApproval: boolean
  online: boolean
  createdAt: number
  updatedAt: number
}

export interface Run {
  id: string
  sessionId: string
  agent: RunAgent
  parentRunId: string | null
  title: string
  status: RunStatus
  startedAt: number
  endedAt?: number
  error?: string
  stepCount: number
  tokenIn: number
  tokenOut: number
}

export interface Approval {
  id: string
  seq: number
  sessionId: string
  runId: string
  callId: string
  tool: string
  title: string
  detail: string
  status: 'pending' | 'approved' | 'denied'
  createdAt: number
}

/* ── 事件 ──────────────────────────────────────────────── */

export type EventType =
  | 'session.upsert'
  | 'session.removed'
  | 'message.upsert'
  | 'message.delta'
  | 'tool.started'
  | 'tool.finished'
  | 'task.upsert'
  | 'resource.upsert'
  | 'resource.removed'
  | 'run.started'
  | 'run.finished'
  | 'approval.requested'
  | 'approval.resolved'
  | 'notice'
  | 'state.snapshot'

export interface HarnessEvent<T = unknown> {
  seq: number
  ts: number
  type: EventType
  sessionId?: string
  payload: T
}

export interface NoticePayload {
  level: 'info' | 'warn' | 'error'
  text: string
}

/** 流式增量不进事件日志，只做实时广播；落盘的是每轮结束后的完整消息。 */
export interface DeltaPayload {
  messageId: string
  delta: string
}

/* ── 全量快照（首连 / 断线重连） ────────────────────────── */

export interface WireState {
  seq: number
  sessions: Session[]
  messages: Message[]
  tools: ToolCallRecord[]
  tasks: Task[]
  resources: Resource[]
  runs: Run[]
  approvals: Approval[]
}

export interface DaemonMeta {
  version: string
  provider: string
  model: string
  approval: string
  workspace: string
  startedAt: number
  /** 模型服务与执行内核都就绪，才允许发任务 */
  ready: boolean
}

/* ── 设置 ─────────────────────────────────────────────── */

export type PlannerKind = 'deepseek' | 'openai' | 'ollama' | 'custom'

/** single：一套模型（都走 opencode）；split：主控另配 planner，worker 走 opencode。 */
export type EngineMode = 'single' | 'split'

export type EnginePermission = 'approve-reads' | 'approve-all' | 'deny-all'

export interface SettingsState {
  version: string
  home: string
  workspace: string
  mode: EngineMode
  planner: {
    kind: PlannerKind
    baseUrl: string
    model: string
    hasKey: boolean
    ready: boolean
  }
  engine: {
    state: 'installed' | 'missing'
    path: string | null
    version: string | null
    model: string
    proxy: string
    permission: EnginePermission
    ready: boolean
  }
  approval: 'ask' | 'auto'
  maxSteps: number
  /** single 模式只需要执行内核；split 模式两边都要 */
  missing: Array<'engine' | 'planner'>
  ready: boolean
}

export interface SettingsPatch {
  mode?: string
  plannerKind?: string
  baseUrl?: string
  model?: string
  apiKey?: string
  opencodeModel?: string
  opencodeProxy?: string
  enginePermission?: string
  approval?: string
  maxSteps?: number
}

/* ── 终端 -> 守护进程 ───────────────────────────────────── */

export type ClientMsg = { t: 'ping' } | { t: 'subscribe'; sessionId?: string }

/* ── 守护进程 -> 终端 ───────────────────────────────────── */

export type ServerMsg =
  | { t: 'ready'; state: WireState; meta: DaemonMeta }
  | { t: 'event'; event: HarnessEvent }
  | { t: 'pong'; ts: number }

/* ── HTTP 请求体 ───────────────────────────────────────── */

export interface SendMessageBody {
  text: string
}

export interface CreateTaskBody {
  title: string
  objective: string
  sessionId?: string
  parentId?: string | null
  resourceId?: string | null
}

export interface PatchResourceBody {
  name?: string
  description?: string
  tags?: string[]
  profile?: WorkerProfile | null
  needsApproval?: boolean
  online?: boolean
}

export interface PatchTaskBody {
  phase?: TaskPhase
  resourceId?: string | null
  blockerCode?: BlockerCode | null
  blockerNote?: string | null
  title?: string
  objective?: string
}

export interface CreateResourceBody {
  kind: ResourceKind
  name: string
  description: string
  tags?: string[]
  profile?: WorkerProfile | null
  needsApproval?: boolean
}

export interface ApprovalBody {
  decision: 'approved' | 'denied'
}

export interface HealthBody {
  ok: boolean
  version: string
  uptimeMs: number
  provider: string
  model: string
  approval: string
  ready: boolean
  sessions: number
  tasks: number
  resources: number
}
