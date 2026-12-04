import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  createAcpRuntime,
  createAgentRegistry,
  createFileSessionStore,
  type AcpRuntime,
  type AcpRuntimeEvent,
} from 'acpx/runtime'
import { config, dataFile } from './config'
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

function proxyEnv(): Record<string, string> | undefined {
  const proxy = config.opencodeProxy
  if (!proxy) return undefined
  return {
    HTTP_PROXY: proxy,
    HTTPS_PROXY: proxy,
    http_proxy: proxy,
    https_proxy: proxy,
    NO_PROXY: process.env.NO_PROXY ?? 'localhost,127.0.0.1',
  }
}

/**
 * 优先用装在本地的 opencode 二进制，没有再退回 acpx 内置的 npx 启动方式。
 * npx 那条路在慢网/受限网络里会卡在首次下载上（几十 MB 的平台包），
 * 本地装好（pnpm add -D opencode-ai）就能秒起。
 */
function localOpencodeBin(): string | null {
  const candidates = [
    config.opencodeBin && config.opencodeBin !== 'opencode' ? config.opencodeBin : '',
    join(process.cwd(), 'node_modules', 'opencode-ai', 'bin', 'opencode.exe'),
    join(process.cwd(), 'node_modules', 'opencode-ai', 'bin', 'opencode'),
  ].filter(Boolean)

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

function buildRegistry() {
  const bin = localOpencodeBin()
  if (!bin) return createAgentRegistry()
  return createAgentRegistry({ overrides: { opencode: [bin, 'acp'] } })
}

/** 整个 daemon 共用一个 runtime：它持有子进程与会话池，按需建立、按会话复用。 */
function getRuntime(): Promise<AcpRuntime> {
  if (!runtimePromise) {
    runtimePromise = (async () =>
      createAcpRuntime({
        cwd: config.workspace,
        agentRegistry: buildRegistry(),
        sessionStore: createFileSessionStore({ stateDir: dataFile('acp') }),
        // MVP：与改造前的 --dangerously-skip-permissions 对齐。下一步把
        // onPermissionRequest 接到 Telos 现有的审批卡片上，就切成 approve-reads。
        permissionMode: 'approve-all',
        agentProcessEnv: proxyEnv(),
      }))()
  }
  return runtimePromise
}

/** daemon 退出前调用：停掉它拥有的 agent 连接，已存的会话下次还能续。 */
export async function shutdownOpencode(): Promise<void> {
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

  try {
    for await (const ev of turn.events) {
      const mapped = mapEvent(ev)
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
  }
}

function mapEvent(ev: AcpRuntimeEvent): StreamEvent | null {
  if (ev.type === 'text_delta') {
    // 思考流不进正文，否则界面上会和最终回答混在一起
    if (ev.stream === 'thought') return null
    return ev.text ? { type: 'text', text: ev.text } : null
  }

  if (ev.type === 'tool_call') {
    // ACP 的 kind 是稳定的动作类别（read/write/edit/execute/search…），title 是人话描述。
    // opencode 有时不给 kind，此时用 'tool' 占位，把 title 放进 args 让界面当摘要显示。
    const title = ev.title?.trim()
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
