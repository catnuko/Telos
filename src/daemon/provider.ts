import type { RunAgent } from '../shared/protocol'
import { config } from './config'
import { engineStatus, runOpencode } from './opencode'

export interface ToolCall {
  id: string
  name: string
  args: Record<string, unknown>
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  toolCalls?: ToolCall[]
  toolCallId?: string
  name?: string
}

export interface ToolSchema {
  name: string
  description: string
  parameters: Record<string, unknown>
}

/** 执行内核自己跑出来的工具调用（ACP 的 tool_call，不是模型让我们代跑的那种）。 */
export interface AgentToolEvent {
  callId: string
  name: string
  title?: string
  /** ACP 原样状态：pending / in_progress / completed / failed */
  status: string
  args?: unknown
  result?: string
}

export type StreamEvent =
  | { type: 'text'; text: string }
  | { type: 'tool'; tool: AgentToolEvent }
  | { type: 'done'; toolCalls: ToolCall[]; usage: { in: number; out: number } }

export interface StreamRequest {
  kind: RunAgent
  messages: ChatMessage[]
  tools: ToolSchema[]
  signal: AbortSignal
  /** 会话 id：ACP 用它绑定一个可续接的执行会话 */
  sessionId?: string
  /** 运行 id：权限审批要能回到具体的那次运行 */
  runId?: string
}

export interface Provider {
  name: string
  model: string
  stream(req: StreamRequest): AsyncGenerator<StreamEvent>
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
      resolve()
    }, { once: true })
  })
}

interface OpenAIToolCallDelta {
  index: number
  id?: string
  function?: { name?: string; arguments?: string }
}

interface OpenAIChunk {
  choices?: Array<{
    delta?: { content?: string | null; tool_calls?: OpenAIToolCallDelta[] }
    finish_reason?: string | null
  }>
  usage?: { prompt_tokens?: number; completion_tokens?: number }
}

class OpenAICompatibleProvider implements Provider {
  name = 'openai-compatible'
  model: string

  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
    model: string,
  ) {
    this.model = model
  }

  async *stream(req: StreamRequest): AsyncGenerator<StreamEvent> {
    const url = `${this.baseUrl.replace(/\/+$/, '')}/chat/completions`
    const body = {
      model: this.model,
      stream: true,
      temperature: 0.3,
      stream_options: { include_usage: true },
      messages: req.messages.map(toOpenAIMessage),
      tools: req.tools.length
        ? req.tools.map((t) => ({
            type: 'function',
            function: { name: t.name, description: t.description, parameters: t.parameters },
          }))
        : undefined,
      tool_choice: req.tools.length ? 'auto' : undefined,
    }

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: req.signal,
    })

    if (!res.ok || !res.body) {
      const detail = await res.text().catch(() => '')
      throw new Error(`LLM ${res.status} ${res.statusText}: ${detail.slice(0, 400)}`)
    }

    const calls = new Map<number, { id: string; name: string; args: string }>()
    let usage = { in: 0, out: 0 }
    let buffer = ''
    const decoder = new TextDecoder()

    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed.startsWith('data:')) continue
        const data = trimmed.slice(5).trim()
        if (data === '[DONE]') continue
        let parsed: OpenAIChunk
        try {
          parsed = JSON.parse(data) as OpenAIChunk
        } catch {
          continue
        }
        if (parsed.usage) {
          usage = { in: parsed.usage.prompt_tokens ?? 0, out: parsed.usage.completion_tokens ?? 0 }
        }
        const delta = parsed.choices?.[0]?.delta
        if (!delta) continue
        if (delta.content) yield { type: 'text', text: delta.content }
        for (const tc of delta.tool_calls ?? []) {
          const entry = calls.get(tc.index) ?? { id: '', name: '', args: '' }
          if (tc.id) entry.id = tc.id
          if (tc.function?.name) entry.name += tc.function.name
          if (tc.function?.arguments) entry.args += tc.function.arguments
          calls.set(tc.index, entry)
        }
      }
    }

    const toolCalls: ToolCall[] = [...calls.entries()]
      .sort((a, b) => a[0] - b[0])
      .filter(([, v]) => v.name)
      .map(([index, v]) => ({
        id: v.id || `call-${index}-${Date.now()}`,
        name: v.name,
        args: safeParseArgs(v.args),
      }))

    yield { type: 'done', toolCalls, usage }
  }
}

function safeParseArgs(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    return { __raw: raw }
  }
}

function toOpenAIMessage(m: ChatMessage): Record<string, unknown> {
  if (m.role === 'assistant') {
    return {
      role: 'assistant',
      content: m.content || null,
      ...(m.toolCalls?.length
        ? {
            tool_calls: m.toolCalls.map((c) => ({
              id: c.id,
              type: 'function',
              function: { name: c.name, arguments: JSON.stringify(c.args) },
            })),
          }
        : {}),
    }
  }
  if (m.role === 'tool') {
    return { role: 'tool', tool_call_id: m.toolCallId ?? '', content: m.content }
  }
  return { role: m.role, content: m.content }
}

/** 没有可用模型时不假装在工作：直接抛一条能指导用户去设置页的错误。 */
export class NotConfiguredError extends Error {
  constructor(message = '尚未配置模型服务：打开设置，选择服务商并填写 API Key。') {
    super(message)
    this.name = 'NotConfiguredError'
  }
}

/**
 * 主控 planner：轻量、只要 OpenAI 兼容的 /chat/completions。
 * 没配 Key 就抛 NotConfiguredError —— 不再有 mock 兜底冒充智能。
 */
class PlannerProvider implements Provider {
  name = 'planner'

  get model(): string {
    return config.model
  }

  async *stream(req: StreamRequest): AsyncGenerator<StreamEvent> {
    if (!config.apiKey || !config.baseUrl || !config.model) throw new NotConfiguredError()
    yield* new OpenAICompatibleProvider(config.baseUrl, config.apiKey, config.model).stream(req)
  }
}

/**
 * opencode 内核：worker 这一层整段交给 ACP 会话。
 * 它自带工具与多轮循环，所以这里不传 tools —— 传了也只是噪音。
 */
class OpencodeProvider implements Provider {
  name = 'opencode'

  get model(): string {
    return config.opencodeModel
  }

  async *stream(req: StreamRequest): AsyncGenerator<StreamEvent> {
    if (!engineStatus().installed) {
      throw new Error('执行内核 opencode 未安装：打开设置 → 执行内核，点「安装」后再试。')
    }
    // 主控会话与 worker 会话分开：只有 main- 前缀的会话才会被挂上 Telos 的 MCP 工具
    const key = req.sessionId ?? `oneshot-${Date.now().toString(36)}`
    const main = req.kind === 'dispatcher'
    yield* runOpencode({
      prompt: main ? flattenForMain(req.messages) : flatten(req.messages),
      cwd: config.workspace,
      model: config.opencodeModel,
      sessionKey: `${main ? 'main' : 'worker'}-${key}`,
      sessionId: key,
      runId: req.runId ?? '',
      signal: req.signal,
    })
  }
}

/** 主控走 planner，只有 worker 落到 opencode。 */
class RoutedProvider implements Provider {
  constructor(private readonly planner: Provider) {}

  get name(): string {
    // 单模型模式下主控也是 opencode，对外就别再挂个假的 planner 名字
    return config.engineMode === 'single' ? 'opencode' : `opencode+${this.planner.name}`
  }

  get model(): string {
    return config.opencodeModel
  }

  stream(req: StreamRequest): AsyncGenerator<StreamEvent> {
    // 单模型：主控也交给 opencode 会话，它通过 MCP 调 Telos 的调度工具
    if (config.engineMode === 'single') return new OpencodeProvider().stream(req)
    if (req.kind === 'worker') return new OpencodeProvider().stream(req)
    return this.planner.stream(req)
  }
}

function flatten(messages: ChatMessage[]): string {
  const parts: string[] = []
  for (const m of messages) {
    if (m.role === 'system' && m.content.trim()) parts.push(`# 角色与约束\n${m.content.trim()}`)
    else if (m.role === 'user' && m.content.trim()) parts.push(`# 本次任务\n${m.content.trim()}`)
  }
  return parts.join('\n\n')
}

/**
 * 单模型模式下主控也在 opencode 会话里：它自己保留对话历史，
 * 所以我们只送「系统约定 + 这一轮用户说的那句话」。
 * 把整段历史再拼进去，等于让 opencode 把旧消息当新指令重放一遍。
 */
function flattenForMain(messages: ChatMessage[]): string {
  const system = messages
    .filter((m) => m.role === 'system' && m.content.trim())
    .map((m) => m.content.trim())
    .join('\n\n')
  const latest = [...messages].reverse().find((m) => m.role === 'user' && m.content.trim())
  const parts: string[] = []
  if (system) parts.push(`# 系统约定（每轮都会重复一遍，按最新一次执行）\n${system}`)
  if (latest) parts.push(`# 用户这一轮说\n${latest.content.trim()}`)
  return parts.join('\n\n')
}

export function createProvider(): Provider {
  return new RoutedProvider(new PlannerProvider())
}
