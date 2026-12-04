import type { RunAgent } from '../shared/protocol'
import { config } from './config'
import { engineStatus, runOpencode } from './opencode'

/**
 * 只有一个 provider：执行内核 opencode。
 *
 * 双模型时代这里还有一个手写的 OpenAI 兼容客户端给主控用。现在主控也跑在
 * opencode 上（工具通过 MCP 回连 daemon），所以「调 /chat/completions」那条路
 * 整条删掉了 —— 留着就是两套真相，迟早会走岔。
 */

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

function flatten(messages: ChatMessage[]): string {
  const parts: string[] = []
  for (const m of messages) {
    if (m.role === 'system' && m.content.trim()) parts.push(`# 角色与约束\n${m.content.trim()}`)
    else if (m.role === 'user' && m.content.trim()) parts.push(`# 本次任务\n${m.content.trim()}`)
  }
  return parts.join('\n\n')
}

/**
 * 主控也在 opencode 会话里：它自己保留对话历史，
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
  return new OpencodeProvider()
}
