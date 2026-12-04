/**
 * Telos MCP 桥（stdio）。
 *
 * 为什么要有这个进程：
 *   单模型模式里，主控不再是 Telos 自己的 `while` 循环调 /chat/completions，
 *   而是 opencode 会话。opencode 要「创建任务 / 派发 worker / 读技能」时，
 *   唯一的入口就是 MCP —— 于是主控的六个工具从「喂给模型的 JSON Schema」
 *   变成「MCP server 暴露的工具」。
 *
 * 它只做转发，不持有业务状态：
 *   opencode --stdio JSON-RPC--> 本进程 --HTTP--> daemon /internal/mcp/call
 *
 * 工具清单也从 daemon 取（/internal/mcp/tools），schema 只有一份，在 tools.ts 里。
 * 故意不引 @modelcontextprotocol/sdk：stdio 的线格式就是换行分隔的 JSON-RPC，
 * 自己实现 60 行，省掉一个依赖和它的版本漂移。
 */

const baseUrl = (process.env.TELOS_MCP_URL || 'http://127.0.0.1:8787').replace(/\/+$/, '')
const token = process.env.TELOS_MCP_TOKEN || ''
const sessionKey = process.env.TELOS_SESSION_KEY || ''
const debug = Boolean(process.env.TELOS_MCP_DEBUG)

function log(line: string): void {
  if (debug) process.stderr.write(`[telos-mcp] ${line}\n`)
}

function send(msg: unknown): void {
  process.stdout.write(JSON.stringify(msg) + '\n')
}

interface McpTool {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

let cachedTools: McpTool[] | null = null

async function fetchTools(): Promise<McpTool[]> {
  if (cachedTools) return cachedTools
  const res = await fetch(`${baseUrl}/internal/mcp/tools`, {
    headers: { 'x-telos-token': token },
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) throw new Error(`取工具清单失败：HTTP ${res.status} ${(await res.text()).slice(0, 200)}`)
  const body = (await res.json()) as { tools?: McpTool[] }
  cachedTools = body.tools ?? []
  return cachedTools
}

async function callTool(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  // 派发一次 worker 可能跑好几分钟，超时给足；daemon 那边自己还有审批与取消
  const res = await fetch(`${baseUrl}/internal/mcp/call`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telos-token': token },
    body: JSON.stringify({ sessionKey, name, arguments: args }),
    signal: AbortSignal.timeout(30 * 60_000),
  })
  const raw = await res.text()
  if (!res.ok) {
    return { text: `工具调用失败：HTTP ${res.status} ${raw.slice(0, 500)}`, isError: true }
  }
  try {
    const body = JSON.parse(raw) as { text?: string; isError?: boolean }
    return { text: body.text ?? '', isError: Boolean(body.isError) }
  } catch {
    return { text: raw.slice(0, 4000), isError: false }
  }
}

async function handle(msg: Record<string, unknown>): Promise<void> {
  const id = msg.id as number | string | undefined
  const method = String(msg.method ?? '')
  const params = (msg.params ?? {}) as Record<string, unknown>

  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: (params.protocolVersion as string) || '2024-11-05',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'telos', version: '0.1.0' },
      },
    })
    return
  }

  if (method === 'ping') {
    send({ jsonrpc: '2.0', id, result: {} })
    return
  }

  if (method === 'tools/list') {
    try {
      const tools = await fetchTools()
      send({ jsonrpc: '2.0', id, result: { tools } })
    } catch (err) {
      send({
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
      })
    }
    return
  }

  if (method === 'tools/call') {
    const name = String(params.name ?? '')
    const args = (params.arguments ?? {}) as Record<string, unknown>
    log(`call ${name} ${JSON.stringify(args).slice(0, 300)}`)
    try {
      const result = await callTool(name, args)
      send({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: result.text }], isError: result.isError },
      })
    } catch (err) {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: `连不上 Telos daemon：${err instanceof Error ? err.message : String(err)}` }],
          isError: true,
        },
      })
    }
    return
  }

  if (method === 'resources/list') {
    send({ jsonrpc: '2.0', id, result: { resources: [] } })
    return
  }

  if (method === 'prompts/list') {
    send({ jsonrpc: '2.0', id, result: { prompts: [] } })
    return
  }

  // 通知类（notifications/initialized 等）没有 id，不该回包
  if (id == null) return

  send({ jsonrpc: '2.0', id, error: { code: -32601, message: `未实现的方法：${method}` } })
}

let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk: string) => {
  buffer += chunk
  const lines = buffer.split('\n')
  buffer = lines.pop() ?? ''
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(trimmed) as Record<string, unknown>
    } catch {
      log('收到非法 JSON，忽略')
      continue
    }
    void handle(msg).catch((err) => log('handler 崩了：' + String(err)))
  }
})

process.stdin.on('end', () => process.exit(0))
log(`启动：daemon=${baseUrl} session=${sessionKey || '(未绑定)'}`)
