import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { config } from './config'
import { dispatcherTools } from './tools'

/**
 * 主控 MCP 的 daemon 侧。
 *
 * 两件事：
 *   1. 发一张一次性 token，MCP 子进程靠它回连 /internal/*，别让本机其它进程随手调走主控工具。
 *   2. 决定「哪些 opencode 会话配哪些 MCP server」——只有主控会话（main- 前缀）才挂 telos，
 *      worker 会话挂了就能自己建任务、自己派活，递归失控。
 */

const TOKEN = randomUUID()
export const MCP_SERVER_NAME = 'telos'

export function mcpToken(): string {
  return TOKEN
}

export interface McpToolSpec {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

/** 工具清单只从 dispatcherTools 生成：MCP 侧看到的 schema 与双模型模式完全一致。 */
export function mcpToolSpecs(): McpToolSpec[] {
  return dispatcherTools.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.parameters,
  }))
}

export interface StdioMcpServerSpec {
  name: string
  command: string
  args: string[]
  env: Array<{ name: string; value: string }>
}

/** 编译产物优先；用 tsx 跑源码时退回到 tsx 直接执行 .ts。 */
function mcpEntry(): { command: string; args: string[] } {
  const built = join(process.cwd(), 'dist', 'mcp-server.js')
  if (existsSync(built)) return { command: process.execPath, args: [built] }

  const tsx = join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs')
  const source = join(process.cwd(), 'src', 'mcp', 'main.ts')
  if (existsSync(tsx) && existsSync(source)) return { command: process.execPath, args: [tsx, source] }

  return { command: process.execPath, args: [built] }
}

/**
 * acpx 会把 sessionKey 交给这个函数，所以「主控有没有 MCP」是按会话决定的，
 * 不需要为 worker 另起一个 runtime。
 */
export function mcpServersForSession(sessionKey: string): StdioMcpServerSpec[] {
  if (!sessionKey.startsWith('main-')) return []
  const entry = mcpEntry()
  return [
    {
      name: MCP_SERVER_NAME,
      command: entry.command,
      args: entry.args,
      env: [
        { name: 'TELOS_MCP_URL', value: `http://${config.host}:${config.port}` },
        { name: 'TELOS_MCP_TOKEN', value: TOKEN },
        { name: 'TELOS_SESSION_KEY', value: sessionKey },
      ],
    },
  ]
}

/** 从 sessionKey 还原 Telos 会话 id：`main-ses_xxx` -> `ses_xxx`。 */
export function sessionFromKey(sessionKey: string): string | null {
  if (!sessionKey.startsWith('main-')) return null
  const id = sessionKey.slice('main-'.length).trim()
  return id || null
}
