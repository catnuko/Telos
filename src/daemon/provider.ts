import type { RunAgent } from '../shared/protocol'
import { config } from './config'
import { runOpencode } from './opencode'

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

/**
 * mock provider：无 Key、无网络也能完整跑通
 * 「用户消息 -> 建任务 -> 路由派发 -> worker 执行 -> 回填状态」的整条链路。
 * 它不是玩具：它走的是和真实模型完全相同的运行器、工具、事件与 UI。
 */
class MockProvider implements Provider {
  name = 'mock'
  model = 'mock-dispatcher'

  async *stream(req: StreamRequest): AsyncGenerator<StreamEvent> {
    const { signal, kind, messages } = req
    const assistantTurns = messages.filter((m) => m.role === 'assistant').length
    const last = messages[messages.length - 1]
    const lastTool = last?.role === 'tool' ? last.content : ''
    const userText = [...messages].reverse().find((m) => m.role === 'user')?.content ?? ''

    const emit = async function* (text: string): AsyncGenerator<StreamEvent> {
      const chunks = text.match(/[\s\S]{1,6}/g) ?? []
      for (const chunk of chunks) {
        if (signal.aborted) return
        await sleep(14, signal)
        yield { type: 'text', text: chunk }
      }
    }

    if (kind === 'worker') {
      if (assistantTurns === 0) {
        yield* emit('先看一下工作目录，确认上下文。')
        yield {
          type: 'done',
          usage: { in: 0, out: 0 },
          toolCalls: [{ id: `call-${Date.now()}`, name: 'fs_list', args: { path: '.' } }],
        }
        return
      }
      const files = (lastTool.match(/^\s*\S+/gm) ?? []).slice(0, 6).join('、')
      yield* emit(
        `执行完毕。工作目录可见：${files || '（空）'}。\n\n` +
          `目标：${userText.slice(0, 80)}${userText.length > 80 ? '…' : ''}\n` +
          '没有产生破坏性改动；如果你需要真实产物，把具体文件要求补在任务目标里。',
      )
      yield { type: 'done', toolCalls: [], usage: { in: 0, out: 0 } }
      return
    }

    // dispatcher
    const isGreeting = /^(你好|hi|hello|在吗|嗨)[!！。.~ ]*$/i.test(userText.trim()) || userText.trim().length < 4
    if (isGreeting) {
      yield* emit('在。直接把要做的事说清楚就行——我会先记成任务，再派给执行者。')
      yield { type: 'done', toolCalls: [], usage: { in: 0, out: 0 } }
      return
    }

    if (assistantTurns === 0) {
      const title = userText.replace(/\s+/g, ' ').trim().slice(0, 22) || '未命名任务'
      yield* emit('收到。先落一条任务，再决定派给谁。')
      yield {
        type: 'done',
        usage: { in: 0, out: 0 },
        toolCalls: [
          {
            id: `call-${Date.now()}`,
            name: 'task_create',
            args: { title, objective: userText.trim() },
          },
        ],
      }
      return
    }

    if (lastTool && !lastTool.startsWith('已分发给')) {
      const taskId = lastTool.match(/task-[0-9a-f]{8}/)?.[0] ?? ''
      yield {
        type: 'done',
        usage: { in: 0, out: 0 },
        toolCalls: [
          {
            id: `call-${Date.now()}`,
            name: 'delegate_task',
            args: {
              taskId,
              resourceId: 'res-worker',
              objective: userText.trim(),
              context: '由主控拆解出的单一执行目标，完成后回报结果与产物路径。',
            },
          },
        ],
      }
      return
    }

    yield* emit(`已回填任务状态。\n\n执行者回报：\n${lastTool.slice(0, 400)}`)
    yield { type: 'done', toolCalls: [], usage: { in: 0, out: 0 } }
  }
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
    yield* runOpencode({
      prompt: flatten(req.messages),
      cwd: config.workspace,
      model: config.opencodeModel,
      sessionKey: req.sessionId ?? `oneshot-${Date.now().toString(36)}`,
      signal: req.signal,
    })
  }
}

/** 主控仍走轻量 planner（mock 或任意 OpenAI 兼容端点），只有 worker 落到 opencode。 */
class RoutedProvider implements Provider {
  constructor(private readonly planner: Provider) {}

  get name(): string {
    return `opencode+${this.planner.name}`
  }

  get model(): string {
    return config.opencodeModel
  }

  stream(req: StreamRequest): AsyncGenerator<StreamEvent> {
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

export function createProvider(): Provider {
  const planner: Provider =
    config.provider === 'openai' && config.apiKey
      ? new OpenAICompatibleProvider(config.baseUrl, config.apiKey, config.model)
      : new MockProvider()
  return config.engine === 'opencode' ? new RoutedProvider(planner) : planner
}
