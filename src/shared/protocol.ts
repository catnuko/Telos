/**
 * Telos protocol.
 *
 * 这一份文件同时被 daemon 与 web / cli / mobile 终端引用：
 * 它是「终端与守护进程之间唯一的契约」。任何新终端只要实现这里的 ServerMsg / ClientMsg，
 * 就自动获得同一份状态、同一条事件流、统一资源池与后台定时任务。
 */

export const PROTOCOL_VERSION = 3

/* ── 领域模型 ───────────────────────────────────────────── */

export type TaskPhase = 'pending' | 'running' | 'blocked' | 'completed' | 'cancelled'

export type BlockerCode = 'needs_human' | 'resource_offline' | 'budget_exhausted' | 'error'

/**
 * 一切皆资源：模型（脑力）、执行者（工作流/画像）、工具（含浏览器/定时器）、技能、外部 MCP、设备
 * 都在同一张注册表里，由主控模型按任务目标与预算统一调度。
 */
export type BuiltinResourceKind = 'model' | 'api_key' | 'device' | 'skill' | 'mcp' | 'tool' | 'agent'
/** 开放式动态资源类型：既支持内置推荐基类，也支持在对话中动态创建任意新类型（如 database / webhook / bookmark / dataset / prompt_template 等） */
export type ResourceKind = BuiltinResourceKind | (string & {})

export type CostTier = 'free' | 'low' | 'medium' | 'high'

export type ModelTier = 'fast' | 'balanced' | 'strong'

export type ModelProtocol = 'openai' | 'anthropic'

export type BudgetPreset = 'saver' | 'balanced' | 'max'

/**
 * 执行者画像：决定 worker 拿到的工具子集，而不只是一个标签。
 * - bash：极简单一 bash 工具，让模型自由调用系统命令与脚本完成工作流。
 * - general / coder / researcher：按工具权限切分的结构化画像（支持浏览器与外部 MCP 资源调用）。
 */
export type WorkerProfile = 'bash' | 'general' | 'coder' | 'researcher'

export type RunAgent = 'dispatcher' | 'worker'

export type RunStatus = 'running' | 'completed' | 'failed' | 'cancelled'

export interface Session {
  id: string
  title: string
  createdAt: number
  updatedAt: number
}

export interface Attachment {
  id: string
  name: string
  mimeType: string
  size: number
  kind: 'image' | 'file'
  workspacePath: string
  url: string
}

export interface Message {
  id: string
  seq: number
  sessionId: string
  runId: string | null
  role: 'user' | 'assistant'
  agent: RunAgent | null
  text: string
  attachments?: Attachment[]
  scheduleId?: string | null
  scheduleName?: string | null
  /** 工具调用轮次中伴随产生的中间过渡文本（不在主聊/旁聊消息流刷屏展示，仅保留在运行详情时间线中） */
  intermediate?: boolean
  createdAt: number
}

export interface GenerativeUIMetric {
  label: string
  value: string
  trend?: string
}

export interface GenerativeUIItem {
  label: string
  value: string
  hint?: string
}

export interface GenerativeUIAction {
  label: string
  prompt: string
  style?: 'primary' | 'secondary' | 'destructive'
}

export interface GenerativeUIResourceSnapshot {
  id?: string
  kind: string
  categoryLabel: string
  icon?: string
  name: string
  description: string
  fields?: Record<string, string>
  envName?: string
  hasSecret?: boolean
  secretMask?: string
  contentPreview?: string
  online?: boolean
}

export interface GenerativeUITaskSnapshot {
  id: string
  title: string
  objective: string
  phase: TaskPhase
}

export interface GenerativeUIScheduleSnapshot {
  id: string
  name: string
  cron: string
  enabled: boolean
  nextRunAt: number | null
}

export interface GenerativeUISpaceSnapshot {
  id: string
  name: string
  description?: string
  icon?: string
  accent?: string
  summary?: string
  badge?: string
  version?: number
  autoRefreshCron?: string | null
  dataUpdatedAt?: number
}

export interface GenerativeUISideChatSnapshot {
  id: string
  title: string
  preview?: string
}

export interface GenerativeUIPayload {
  kind: 'resource_card' | 'task_card' | 'schedule_card' | 'space_card' | 'side_chat_card' | 'custom_card'
  action?: 'proposed' | 'created' | 'updated' | 'deleted' | 'delegated'
  title?: string
  subtitle?: string
  badge?: string
  icon?: string
  accent?: string
  body?: string
  resource?: GenerativeUIResourceSnapshot
  tasks?: GenerativeUITaskSnapshot[]
  schedule?: GenerativeUIScheduleSnapshot
  space?: GenerativeUISpaceSnapshot
  sideChat?: GenerativeUISideChatSnapshot
  metrics?: GenerativeUIMetric[]
  items?: GenerativeUIItem[]
  actions?: GenerativeUIAction[]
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
  ui?: GenerativeUIPayload
  startedAt: number
  endedAt?: number
  durationMs?: number
}

/** 主控为某个任务动态分配的资源与预算方案。 */
export interface TaskAllocation {
  modelId?: string | null
  modelTier: ModelTier
  resourceIds: string[]
  maxSteps: number
  maxTokens?: number
  rationale?: string
}

/** 任务累计消耗（随每次 worker run 累加，用于预算护栏与可视化透明展示）。 */
export interface TaskUsage {
  steps: number
  tokenIn: number
  tokenOut: number
  runs: number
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
  allocation?: TaskAllocation | null
  usage?: TaskUsage
  createdAt: number
  updatedAt: number
  revision: number
}

export interface Resource {
  id: string
  kind: ResourceKind
  /** 动态资源类型的中文显示名（如「数据库连接」「通知机器人」「单元模型」「API Key」） */
  categoryLabel?: string
  /** 可选：语义图标标识或 SF Symbol 名称 */
  icon?: string
  /** 可选：随动态资源类型自定义的结构化键值属性 */
  fields?: Record<string, string>
  name: string
  description: string
  /** 可选：详细配置、工作流处理方法（Markdown SOP）、模型参数或远程连接说明 */
  content?: string
  /** 可选：API Key 或带密钥资源注入终端环境时的环境变量名（如 DEEPSEEK_API_KEY） */
  envName?: string
  /** 是否已在加密保险箱中保存密钥（原文永不随协议广播） */
  hasSecret?: boolean
  /** 脱敏展示掩码（如 sk-••••9a2f） */
  secretMask?: string
  tags: string[]
  profile: WorkerProfile | null
  costTier?: CostTier
  meta?: Record<string, unknown>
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
  scheduleId?: string | null
  scheduleName?: string | null
  status: RunStatus
  modelId?: string
  model?: string
  protocol?: ModelProtocol
  maxSteps?: number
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
  ui?: GenerativeUIPayload
  status: 'pending' | 'approved' | 'denied'
  createdAt: number
}

/** 后台定时 / 持续追踪任务：即使关闭桌面/网页端，守护进程也会按 cron 自动唤醒执行。 */
export interface Schedule {
  id: string
  name: string
  prompt: string
  /** 标准 5 位 cron，例如 "0 8 * * *"（每天 8:00）或 "*\/30 * * * *"（每 30 分钟） */
  cron: string
  enabled: boolean
  budgetPreset?: BudgetPreset | null
  sessionId: string | null
  lastRunAt: number | null
  nextRunAt: number | null
  lastStatus: 'idle' | 'running' | 'ok' | 'error'
  lastError?: string | null
  runCount: number
  createdAt: number
  updatedAt: number
}

/* ── AI 动态生成的交互式个人空间（Mini-Apps） ──────────────── */

export interface SpaceSnapshotMeta {
  version: number
  createdAt: number
  note?: string
}

export interface SpaceSummary {
  id: string
  name: string
  description: string
  icon: string
  accent?: string
  summary?: string
  badge?: string
  autoRefreshCron?: string | null
  autoRefreshPrompt?: string | null
  scheduleId?: string | null
  version: number
  snapshotCount: number
  createdAt: number
  updatedAt: number
  dataUpdatedAt: number
}

export interface SpaceBundle {
  space: SpaceSummary
  html: string
  data: Record<string, unknown>
  snapshots: SpaceSnapshotMeta[]
}

export interface SpaceContextPayload {
  resources: Array<{
    id: string
    kind: ResourceKind
    categoryLabel?: string
    icon?: string
    name: string
    description: string
    fields?: Record<string, string>
    tags: string[]
    online: boolean
    updatedAt: number
  }>
  tasks: Array<{
    id: string
    title: string
    objective: string
    phase: TaskPhase
    updatedAt: number
  }>
  schedules: Array<{
    id: string
    name: string
    cron: string
    enabled: boolean
    lastRunAt: number | null
    nextRunAt: number | null
    lastStatus: Schedule['lastStatus']
  }>
  spaces: SpaceSummary[]
}

/* ── Muse 风格个人灵魂与长期记忆档案 ──────────────────────── */

export type CorePersonaFileKey =
  | 'SOUL.md'
  | 'IDENTITY.md'
  | 'USER.md'
  | 'MEMORY.md'
  | 'CUSTOM_PROMPT.md'
  | 'AGENTS.md'
  | 'PROACTIVE_PREFERENCES.md'

export interface PersonaFileView {
  key: CorePersonaFileKey
  title: string
  subtitle: string
  content: string
  size: number
  updatedAt: number
}

export interface RelationshipEntry {
  kind: 'person' | 'group'
  slug: string
  target: string
  title: string
  summary: string
  content: string
  updatedAt: number
}

export interface PersonaSnapshot {
  assistantName: string
  avatarUpdatedAt?: number | null
  files: PersonaFileView[]
  relationships: RelationshipEntry[]
  systemPromptPath: string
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
  | 'task.removed'
  | 'resource.upsert'
  | 'resource.removed'
  | 'run.started'
  | 'run.finished'
  | 'approval.requested'
  | 'approval.resolved'
  | 'schedule.upsert'
  | 'schedule.removed'
  | 'space.upsert'
  | 'space.removed'
  | 'persona.updated'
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
  schedules: Schedule[]
  spaces?: SpaceSummary[]
}

export interface DaemonMeta {
  version: string
  provider: string
  model: string
  approval: string
  budgetPreset: BudgetPreset
  workspace: string
  startedAt: number
  assistantName?: string
  /** 至少有一个可用的模型资源，才允许开工 */
  ready: boolean
}

/* ── 模型池、外部 MCP / 设备与设置 ──────────────────────── */

export type DiscoveredModelSource = 'gateway' | 'mcp'

export interface DiscoveredModelOption {
  id: string
  label: string
  source: DiscoveredModelSource
  provider?: string
}

export interface ModelEndpointConfig {
  id: string
  name: string
  protocol: ModelProtocol
  baseUrl: string
  apiKey: string
  model: string
  tier: ModelTier
  enabled: boolean
  availableModels?: DiscoveredModelOption[]
}

/** 返回给前端的模型视图：隐藏原始 API Key，仅保留掩码。 */
export interface ModelEndpointView {
  id: string
  name: string
  protocol: ModelProtocol
  baseUrl: string
  apiKeyMask: string
  hasApiKey: boolean
  model: string
  tier: ModelTier
  enabled: boolean
  availableModels?: DiscoveredModelOption[]
}

export interface ModelEndpointInput {
  id?: string
  name: string
  protocol: ModelProtocol
  baseUrl: string
  /** 编辑时留空表示保留原密钥 */
  apiKey?: string
  model: string
  tier: ModelTier
  enabled?: boolean
  availableModels?: DiscoveredModelOption[]
}

export interface McpToolSummary {
  name: string
  description: string
  inputSchema?: Record<string, unknown>
}

/** 外部 MCP 服务或远程设备（均通过 Streamable HTTP MCP 接入并投影为统一资源）。 */
export interface ExternalServerConfig {
  id: string
  kind: 'mcp' | 'device'
  name: string
  description: string
  url: string
  bearerToken: string
  costTier: CostTier
  needsApproval: boolean
  enabled: boolean
  tools?: McpToolSummary[]
  lastProbedAt?: number | null
  lastError?: string | null
}

export interface ExternalServerView {
  id: string
  kind: 'mcp' | 'device'
  name: string
  description: string
  url: string
  tokenMask: string
  hasToken: boolean
  costTier: CostTier
  needsApproval: boolean
  enabled: boolean
  tools: McpToolSummary[]
  lastProbedAt: number | null
  lastError: string | null
}

export interface ExternalServerInput {
  id?: string
  kind: 'mcp' | 'device'
  name: string
  description: string
  url: string
  /** 编辑时留空表示保留原 Bearer Token */
  bearerToken?: string
  costTier?: CostTier
  needsApproval?: boolean
  enabled?: boolean
}

export interface ExternalServerProbeResult {
  ok: boolean
  latencyMs: number
  tools: McpToolSummary[]
  error?: string
}

export type VaultBackend = 'keychain' | 'dpapi' | 'env' | 'file'

export type ConnectionRouteKind = 'lan' | 'tailscale' | 'relay' | 'public'

export interface ConnectionRoute {
  kind: ConnectionRouteKind
  label: string
  host: string
  url: string
  priority: number
}

export interface LanEndpoint {
  label: string
  host: string
  url: string
  kind?: ConnectionRouteKind
  priority?: number
}

export interface PairCodeResult {
  code: string
  expiresAt: number
  nodeId: string
  universalPairUrl: string
  routes: ConnectionRoute[]
  endpoints: Array<{ label: string; url: string; kind?: ConnectionRouteKind; pairUrl: string }>
}

export interface PairExchangeResult {
  ok: boolean
  nodeId: string
  sessionCookieName: string
  sessionCookieValue: string
  routes: ConnectionRoute[]
}

export interface RelayTunnelStatus {
  enabled: boolean
  connected: boolean
  relayServerUrl: string
  nodeId: string | null
  publicRelayUrl: string | null
  hasAuthToken?: boolean
  lastConnectedAt: number | null
  lastError: string | null
}

export interface SettingsState {
  version: string
  home: string
  workspace: string
  models: ModelEndpointView[]
  defaultModelId: string | null
  externalServers: ExternalServerView[]
  browser: { available: boolean; path: string | null }
  budgetPreset: BudgetPreset
  approval: 'ask' | 'auto'
  maxSteps: number
  accessTokenEnabled: boolean
  accessTokenMask: string
  lanEnabled: boolean
  lanEndpoints: LanEndpoint[]
  publicUrl: string
  relay: RelayTunnelStatus
  vaultBackend: VaultBackend
  listenHost: string
  listenPort: number
  missing: Array<'model'>
  ready: boolean
}

export interface SettingsPatch {
  models?: ModelEndpointInput[]
  defaultModelId?: string | null
  externalServers?: ExternalServerInput[]
  budgetPreset?: BudgetPreset
  approval?: 'ask' | 'auto'
  maxSteps?: number
  /** 留 undefined 保持不变；传空字符串清除口令；传非空字符串设置/更换远程访问口令 */
  accessToken?: string
  /** 一键开启/关闭局域网监听（0.0.0.0 <-> 本机回环） */
  lanEnabled?: boolean
  /** 自定义公网 HTTPS 访问地址（如 Cloudflare Tunnel / Caddy 反代域名）；传空字符串清除 */
  publicUrl?: string
  /** 内置 Telos Relay 远程中继配置 */
  relayEnabled?: boolean
  relayServerUrl?: string
  relayAuthToken?: string
}

export interface AuthStatusBody {
  required: boolean
  authenticated: boolean
}

export interface ModelTestBody {
  protocol: ModelProtocol
  baseUrl: string
  apiKey?: string
  endpointId?: string
  model: string
}

export interface ModelTestResult {
  ok: boolean
  latencyMs: number
  reply?: string
  error?: string
}

export interface ModelDiscoverBody {
  protocol: ModelProtocol
  baseUrl?: string
  apiKey?: string
  endpointId?: string
}

export interface ModelDiscoverResult {
  ok: boolean
  latencyMs: number
  models: DiscoveredModelOption[]
  gatewayCount: number
  mcpCount: number
  warnings?: string[]
  error?: string
}

/* ── 已连接设备与本机实时浏览器视窗 ───────────────────────── */

export type ConnectedDeviceKind = 'mobile' | 'desktop' | 'web' | 'cli'

export interface ConnectedClientView {
  id: string
  name: string
  kind: ConnectedDeviceKind
  os: string
  app: string
  ip: string
  isLocal: boolean
  isCurrent: boolean
  online: boolean
  wsCount: number
  firstSeenAt: number
  lastSeenAt: number
}

export type BrowserControlMode = 'agent' | 'user'

export type BrowserInputKind = 'text' | 'email' | 'password' | 'tel' | 'number' | 'search' | 'url' | 'otp'

export interface BrowserFocusedInput {
  tag: string
  inputType: BrowserInputKind
  autocomplete?: string
  label?: string
  placeholder?: string
  /** 当前框内文本（密码框仅返回掩码或空串，绝不回显明文密码） */
  value?: string
  domain?: string
}

export interface BrowserCookieInput {
  name: string
  value: string
  domain: string
  path: string
  secure: boolean
  httpOnly: boolean
  sameSite?: 'Strict' | 'Lax' | 'None'
  expires?: number
}

export interface LiveBrowserState {
  available: boolean
  active: boolean
  controlMode: BrowserControlMode
  url: string
  title: string
  loading: boolean
  viewportWidth: number
  viewportHeight: number
  updatedAt: number
  frameSeq: number
  lastAction?: string
  focusedInput?: BrowserFocusedInput | null
  error?: string | null
}

export type LiveBrowserActionBody =
  | { action: 'open'; url: string }
  | { action: 'click'; xRatio: number; yRatio: number }
  | { action: 'type'; text: string; submit?: boolean }
  | { action: 'fill_active'; text: string; submit?: boolean }
  | { action: 'blur_active' }
  | { action: 'key'; key: string }
  | { action: 'scroll'; deltaY: number }
  | { action: 'sync_cookies'; url: string; cookies: BrowserCookieInput[]; autoHandback?: boolean }
  | { action: 'back' | 'forward' | 'reload' | 'takeover' | 'handback' | 'close' }

/* ── 终端 -> 守护进程 ───────────────────────────────────── */

export type ClientMsg = { t: 'ping' } | { t: 'subscribe'; sessionId?: string }

/* ── 守护进程 -> 终端 ───────────────────────────────────── */

export type ServerMsg =
  | { t: 'ready'; state: WireState; meta: DaemonMeta }
  | { t: 'event'; event: HarnessEvent }
  | { t: 'browser'; state: LiveBrowserState }
  | { t: 'kicked'; reason: string }
  | { t: 'pong'; ts: number }

/* ── HTTP 请求体 ───────────────────────────────────────── */

export interface SendMessageBody {
  text: string
  attachmentIds?: string[]
}

export interface CreateTaskBody {
  title: string
  objective: string
  sessionId?: string
  parentId?: string | null
  resourceId?: string | null
  allocation?: TaskAllocation | null
}

export interface PatchResourceBody {
  kind?: ResourceKind
  categoryLabel?: string
  icon?: string
  fields?: Record<string, string>
  name?: string
  description?: string
  content?: string
  envName?: string
  /** 仅写入：非空更新加密密钥，空字符串清除已保存密钥 */
  secret?: string
  tags?: string[]
  profile?: WorkerProfile | null
  costTier?: CostTier
  needsApproval?: boolean
  online?: boolean
}

export interface PatchTaskBody {
  phase?: TaskPhase
  resourceId?: string | null
  allocation?: TaskAllocation | null
  blockerCode?: BlockerCode | null
  blockerNote?: string | null
  title?: string
  objective?: string
}

export interface CreateResourceBody {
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
}

export interface CreateScheduleBody {
  name: string
  prompt: string
  cron: string
  enabled?: boolean
  budgetPreset?: BudgetPreset | null
}

export interface PatchScheduleBody {
  name?: string
  prompt?: string
  cron?: string
  enabled?: boolean
  budgetPreset?: BudgetPreset | null
}

export interface UpsertSpaceBody {
  id?: string
  name: string
  description?: string
  icon?: string
  accent?: string
  summary?: string
  badge?: string
  html?: string
  data?: Record<string, unknown>
  autoRefreshCron?: string | null
  autoRefreshPrompt?: string | null
  note?: string
}

export interface UpdateSpaceDataBody {
  data: Record<string, unknown>
  mode?: 'merge' | 'replace'
  summary?: string
  badge?: string
}

export interface SpaceActionBody {
  action: string
  payload?: Record<string, unknown>
}

export interface SpaceRollbackBody {
  version?: number
}

export interface ApprovalBody {
  decision: 'approved' | 'denied'
}

export interface HealthBody {
  ok: boolean
  nodeId?: string
  version: string
  uptimeMs: number
  provider: string
  model: string
  approval: string
  budgetPreset: BudgetPreset
  ready: boolean
  authRequired: boolean
  sessions: number
  tasks: number
  resources: number
  schedules: number
  spaces?: number
}
