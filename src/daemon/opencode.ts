import { spawnSync } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  createAcpRuntime,
  createAgentRegistry,
  createFileSessionStore,
  type AcpPermissionRequest,
  type AcpRuntime,
  type AcpRuntimeEvent,
} from 'acpx/runtime'
import { APP_ROOT, config, dataFile } from './config'
import { MCP_SERVER_NAME, mcpServersForSession } from './mcp'
import type { AgentToolEvent, StreamEvent } from './provider'

/**
 * opencode 执行内核（ACP）。
 *
 * 以前这里是 spawn 一行 `opencode run ...`，把 stdout 当文本流、退出码当成败：
 * 拿不到工具调用、拿不到会话、取消只能 SIGTERM。现在换成 ACP：
 *
 *   daemon --stdio JSON-RPC--> `opencode acp` 子进程
 *
 * 由 acpx 负责起进程、握手、会话持久化、权限请求和取消（Windows 上它自己用
 * taskkill 收进程树）。Telos 只做三件事：拿文本增量、拿工具调用、把回合结束
 * 映射成 StreamEvent —— 至于 opencode 内部怎么循环、调了什么工具，不再需要猜。
 *
 * 会话按 Telos 的 sessionId 复用（mode: 'persistent'），所以同一会话里的第二个
 * 任务能接上上一轮的执行上下文，不用把历史重新拼进 prompt。
 */

let runtimePromise: Promise<AcpRuntime> | null = null

/**
 * opencode 自己的工具（改文件、跑命令）不走 ACP 的权限回调 —— 它按自己的配置决定要不要问。
 * 所以"写操作要问我"这个语义必须写进 opencode 的配置里，ACP 端的 onPermissionRequest
 * 只是接收它问出来的那一句，再转成 Telos 的审批卡片。
 */
function permissionConfig(): Record<string, unknown> {
  if (config.enginePermission === 'approve-all') {
    return { permission: { edit: 'allow', bash: 'allow', webfetch: 'allow' } }
  }
  if (config.enginePermission === 'deny-all') {
    return { permission: { edit: 'deny', bash: 'deny', webfetch: 'deny' } }
  }
  return { permission: { edit: 'ask', bash: 'ask', webfetch: 'ask' } }
}

let configPath: string | null = null

function opencodeConfigFile(): string {
  if (configPath) return configPath
  const file = dataFile('opencode.json')
  writeFileSync(file, JSON.stringify({ $schema: 'https://opencode.ai/config.json', ...permissionConfig() }, null, 2))
  configPath = file
  return file
}

function agentEnv(): Record<string, string> {
  const env: Record<string, string> = { OPENCODE_CONFIG: opencodeConfigFile() }
  const proxy = config.opencodeProxy
  if (proxy) {
    env.HTTP_PROXY = proxy
    env.HTTPS_PROXY = proxy
    env.http_proxy = proxy
    env.https_proxy = proxy
    env.NO_PROXY = process.env.NO_PROXY ?? 'localhost,127.0.0.1'
  }
  return env
}

/**
 * 优先用装在本地的 opencode 二进制，没有再退回 acpx 内置的 npx 启动方式。
 * npx 那条路在慢网/受限网络里会卡在首次下载上（几十 MB 的平台包），
 * 本地装好（pnpm add -D opencode-ai）就能秒起。
 */
function localOpencodeBin(): string | null {
  const candidates = [
    config.opencodeBin,
    join(APP_ROOT, 'node_modules', 'opencode-ai', 'bin', 'opencode.exe'),
    join(APP_ROOT, 'node_modules', 'opencode-ai', 'bin', 'opencode'),
    join(config.home, '..', 'bin', process.platform === 'win32' ? 'opencode.exe' : 'opencode'),
  ].filter((v): v is string => Boolean(v && v.trim()))

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

export interface EngineStatus {
  installed: boolean
  path: string | null
  version: string | null
}

let statusCache: { at: number; value: EngineStatus } | null = null

/** 探测本地 opencode 是否可用。结果缓存 3 秒，避免设置页轮询反复起进程。 */
export function engineStatus(force = false): EngineStatus {
  if (!force && statusCache && Date.now() - statusCache.at < 3000) return statusCache.value

  const bin = localOpencodeBin()
  let value: EngineStatus = { installed: false, path: null, version: null }
  if (bin) {
    const probe = spawnSync(bin, ['--version'], { timeout: 5000, encoding: 'utf8', windowsHide: true })
    const version = (probe.stdout ?? '').trim().split(/\r?\n/)[0] || null
    value = { installed: probe.status === 0, path: bin, version }
  }
  statusCache = { at: Date.now(), value }
  return value
}

/** 设置页的「安装」按钮：把 opencode 装进项目依赖，装完再探测一次。 */
export function installOpencode(): { ok: boolean; output: string } {
  const result = spawnSync('pnpm', ['add', '-D', 'opencode-ai'], {
    cwd: process.cwd(),
    timeout: 15 * 60_000,
    encoding: 'utf8',
    shell: true,
    windowsHide: true,
  })
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim().slice(-4000)
  statusCache = null
  return { ok: result.status === 0, output }
}

let modelCache: { at: number; models: string[]; error?: string } | null = null

/**
 * 让执行内核自己报它有哪些模型 —— `opencode models` 输出一行一个 `provider/model`。
 * 设置页的下拉框直接用这个列表，而不是我们硬编码一份会过期的清单。
 */
export function listModels(force = false): { models: string[]; error?: string } {
  if (!force && modelCache && Date.now() - modelCache.at < 60_000) {
    return { models: modelCache.models, error: modelCache.error }
  }
  const bin = localOpencodeBin()
  if (!bin) {
    const value = { models: [] as string[], error: '执行内核未安装' }
    modelCache = { at: Date.now(), ...value }
    return value
  }
  const probe = spawnSync(bin, ['models'], {
    timeout: 20_000,
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, ...agentEnv() },
  })
  const models = (probe.stdout ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^[\w.-]+\/[\w.:-]+$/.test(line))
  const error = probe.status === 0 ? undefined : `${probe.stderr ?? ''}`.trim().slice(0, 300) || '取模型列表失败'
  modelCache = { at: Date.now(), models, error }
  return { models, error }
}

function buildRegistry() {
  const bin = localOpencodeBin()
  if (!bin) return createAgentRegistry()
  return createAgentRegistry({ overrides: { opencode: [bin, 'acp'] } })
}

/** engine 侧登记的"问人"回调：ACP 的权限请求最终落到 Telos 的审批卡片上。 */
export interface PermissionAsk {
  sessionId: string
  runId: string
  tool: string
  title: string
  detail: string
}

export type PermissionBridge = (ask: PermissionAsk) => Promise<boolean>

let bridge: PermissionBridge | null = null

export function setPermissionBridge(fn: PermissionBridge | null): void {
  bridge = fn
}

/** ACP 会话 id -> Telos 的会话/运行。权限请求只带 ACP 会话 id，得靠这张表还原上下文。 */
const contexts = new Map<string, { sessionId: string; runId: string }>()

function describe(request: AcpPermissionRequest): { tool: string; title: string; detail: string } {
  const toolCall = (request.raw as { toolCall?: Record<string, unknown> }).toolCall ?? {}
  const options = (request.raw as { options?: Array<{ name?: string }> }).options ?? []
  const title =
    (typeof toolCall.title === 'string' && toolCall.title) ||
    (typeof toolCall.toolCallId === 'string' && toolCall.toolCallId) ||
    '执行内核请求权限'
  const tool = request.inferredKind ?? (typeof toolCall.kind === 'string' ? toolCall.kind : 'tool')
  const detail = options.map((o) => o.name).filter(Boolean).join(' / ') || '允许这次操作？'
  return { tool, title, detail }
}

async function onPermissionRequest(request: AcpPermissionRequest) {
  const ctx = contexts.get(request.sessionId)
  if (!ctx || !bridge) return { outcome: 'reject_once' as const }

  const ok = await bridge({ ...ctx, ...describe(request) }).catch(() => false)
  return ok ? { outcome: 'allow_once' as const } : { outcome: 'reject_once' as const }
}

/** 整个 daemon 共用一个 runtime：它持有子进程与会话池，按需建立、按会话复用。 */
function getRuntime(): Promise<AcpRuntime> {
  if (!runtimePromise) {
    runtimePromise = (async () =>
      createAcpRuntime({
        cwd: config.workspace,
        agentRegistry: buildRegistry(),
        sessionStore: createFileSessionStore({ stateDir: dataFile('acp') }),
        // 默认 approve-reads：读文件不问，写/执行交给人批。全放行只在设置里显式选。
        permissionMode: config.enginePermission,
        onPermissionRequest,
        agentProcessEnv: agentEnv(),
        // 只有主控会话（main- 前缀）挂 Telos 的 MCP：worker 挂上就能自己建任务、自己派活
        mcpServers: (session) => mcpServersForSession(session.sessionKey) as never,
      }))()
  }
  return runtimePromise
}

/** 改了权限策略、模型或代理就得重建 runtime —— 它把这些快照在构造时。 */
export async function shutdownOpencode(): Promise<void> {
  modelCache = null
  configPath = null
  if (!runtimePromise) return
  const runtime = await runtimePromise.catch(() => null)
  runtimePromise = null
  await runtime?.shutdown?.().catch(() => undefined)
}

export interface OpencodeOptions {
  prompt: string
  cwd: string
  model: string
  sessionKey: string
  /** Telos 的会话 id 与运行 id：权限请求要回填到对应的审批卡片 */
  sessionId: string
  runId: string
  signal: AbortSignal
}

export async function* runOpencode(opts: OpencodeOptions): AsyncGenerator<StreamEvent> {
  if (opts.signal.aborted) throw new Error('cancelled')

  const runtime = await getRuntime()

  const handle = await runtime.ensureSession({
    sessionKey: opts.sessionKey,
    agent: 'opencode',
    mode: 'persistent',
    cwd: opts.cwd,
    ...(opts.model ? { sessionOptions: { model: opts.model } } : {}),
  })

  // 权限请求只带 ACP 会话 id，把 handle 上能对上的键都登记一遍
  const ctx = { sessionId: opts.sessionId, runId: opts.runId }
  const keys = [handle.sessionKey, handle.agentSessionId, handle.backendSessionId, handle.acpxRecordId].filter(
    (v): v is string => Boolean(v),
  )
  for (const key of keys) contexts.set(key, ctx)

  const turn = runtime.startTurn({
    handle,
    text: opts.prompt,
    mode: 'prompt',
    requestId: `telos-${Date.now().toString(36)}`,
    signal: opts.signal,
  })

  // 取消走 ACP 的 session/cancel，不是杀进程：子进程留着，会话还能续
  const onAbort = () => {
    void turn.cancel({ reason: 'telos: aborted' }).catch(() => undefined)
  }
  opts.signal.addEventListener('abort', onAbort, { once: true })

  const mcpCalls = new Set<string>()

  try {
    for await (const ev of turn.events) {
      const mapped = mapEvent(ev, mcpCalls)
      if (mapped) yield mapped
    }

    const result = await turn.result
    if (result.status === 'failed') {
      throw new Error(result.error?.message ?? 'opencode 执行失败')
    }
    if (result.status === 'cancelled') throw new Error('cancelled')

    yield { type: 'done', toolCalls: [], usage: { in: 0, out: 0 } }
  } finally {
    opts.signal.removeEventListener('abort', onAbort)
    for (const key of keys) {
      if (contexts.get(key) === ctx) contexts.delete(key)
    }
  }
}

function mapEvent(ev: AcpRuntimeEvent, mcpCalls: Set<string>): StreamEvent | null {
  if (ev.type === 'text_delta') {
    // 思考流不进正文，否则界面上会和最终回答混在一起
    if (ev.stream === 'thought') return null
    return ev.text ? { type: 'text', text: ev.text } : null
  }

  if (ev.type === 'tool_call') {
    // Telos 自己的 MCP 工具（telos_task_create 之类）不进这条通道：
    // 它们的卡片由 daemon 处理 MCP 请求时落库（带真实参数与结果），
    // 这里再来一遍就是两张重复卡片。opencode 的完成事件会丢掉 title，
    // 只剩 'tool call' + 同一个 toolCallId，所以必须按 id 记着它属于 MCP。
    const callId = ev.toolCallId ?? ''
    const title = ev.title?.trim() ?? ''
    if (callId && title.startsWith(`${MCP_SERVER_NAME}_`)) mcpCalls.add(callId)
    if (title.startsWith(`${MCP_SERVER_NAME}_`) || (callId && mcpCalls.has(callId))) {
      if (callId && (ev.status === 'completed' || ev.status === 'failed' || ev.status === 'cancelled')) {
        mcpCalls.delete(callId)
      }
      return null
    }

    // ACP 的 kind 是稳定的动作类别（read/write/edit/execute/search…），title 是人话描述。
    // opencode 有时不给 kind，此时用 'tool' 占位，把 title 放进 args 让界面当摘要显示。
    const args =
      ev.rawInput && typeof ev.rawInput === 'object' && !Array.isArray(ev.rawInput)
        ? { ...(ev.rawInput as Record<string, unknown>), ...(title ? { title } : {}) }
        : title
          ? { title, input: ev.rawInput ?? null }
          : ev.rawInput

    const tool: AgentToolEvent = {
      callId: ev.toolCallId ?? `acp-${(ev.title ?? 'tool').slice(0, 24)}-${Date.now().toString(36)}`,
      name: ev.kind ?? 'tool',
      title,
      status: ev.status ?? 'in_progress',
      args,
      result: outputText(ev.rawOutput),
    }
    return { type: 'tool', tool }
  }

  return null
}

function outputText(raw: unknown): string | undefined {
  if (raw == null) return undefined
  if (typeof raw === 'string') return raw
  if (typeof raw === 'object') {
    const content = (raw as { content?: unknown }).content
    if (Array.isArray(content)) {
      const text = content
        .map((c) =>
          typeof c === 'string'
            ? c
            : typeof (c as { text?: unknown })?.text === 'string'
              ? (c as { text: string }).text
              : '',
        )
        .join('')
      if (text) return text
    }
    try {
      return JSON.stringify(raw).slice(0, 4000)
    } catch {
      return undefined
    }
  }
  return String(raw)
}
