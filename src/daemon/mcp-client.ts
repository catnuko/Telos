import type { ExternalServerConfig, ExternalServerProbeResult, McpToolSummary } from '../shared/protocol'

interface JsonRpcResponse {
  jsonrpc?: string
  id?: string | number | null
  result?: unknown
  error?: { code?: number; message?: string }
}

/**
 * 零依赖 Streamable HTTP MCP 客户端：
 * 可接入任意外部 MCP 服务（kind='mcp'）或远程电脑网关（kind='device'，如家里的 Mac / 公司 Windows）。
 * 兼容标准 JSON 响应与 SSE (text/event-stream) 响应，并透传 mcp-session-id。
 */
async function rpcRequest(
  server: Pick<ExternalServerConfig, 'url' | 'bearerToken'>,
  method: string,
  params: Record<string, unknown>,
  sessionId: string | null,
  timeoutMs = 20_000,
): Promise<{ result: unknown; sessionId: string | null }> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  }
  if (server.bearerToken.trim()) {
    headers.authorization = `Bearer ${server.bearerToken.trim()}`
  }
  if (sessionId) {
    headers['mcp-session-id'] = sessionId
  }

  const res = await fetch(server.url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: `telos-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      method,
      params,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  })

  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`MCP 服务返回 HTTP ${res.status}：${body.slice(0, 300) || res.statusText}`)
  }

  const nextSession = res.headers.get('mcp-session-id') ?? sessionId
  const contentType = res.headers.get('content-type') ?? ''

  let parsed: JsonRpcResponse | null = null
  if (contentType.includes('text/event-stream')) {
    const raw = await res.text()
    const normalized = raw.replace(/\r\n/g, '\n')
    for (const frame of normalized.split('\n\n')) {
      const dataLines = frame
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trimStart())
      if (!dataLines.length) continue
      const text = dataLines.join('\n').trim()
      if (!text || text === '[DONE]') continue
      try {
        const obj = JSON.parse(text) as JsonRpcResponse
        if ('result' in obj || 'error' in obj) parsed = obj
      } catch {
        // 忽略非 JSON 注释帧
      }
    }
  } else {
    parsed = (await res.json()) as JsonRpcResponse
  }

  if (!parsed) throw new Error('MCP 服务未返回有效的 JSON-RPC 响应')
  if (parsed.error) {
    throw new Error(`MCP 错误 (${parsed.error.code ?? 'unknown'})：${parsed.error.message ?? '调用失败'}`)
  }
  return { result: parsed.result, sessionId: nextSession }
}

async function openSession(
  server: Pick<ExternalServerConfig, 'url' | 'bearerToken'>,
  timeoutMs = 15_000,
): Promise<string | null> {
  const init = await rpcRequest(
    server,
    'initialize',
    {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'telos', version: '0.2.0' },
    },
    null,
    timeoutMs,
  )
  // 通知 initialized（部分无状态服务端不要求响应体，失败不阻断）
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  }
  if (server.bearerToken.trim()) headers.authorization = `Bearer ${server.bearerToken.trim()}`
  if (init.sessionId) headers['mcp-session-id'] = init.sessionId
  await fetch(server.url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    signal: AbortSignal.timeout(5000),
  }).catch(() => undefined)
  return init.sessionId
}

/** 探测外部 MCP / 远程设备服务并拉取其工具清单。 */
export async function probeExternalServer(
  server: Pick<ExternalServerConfig, 'url' | 'bearerToken'>,
): Promise<ExternalServerProbeResult> {
  const startedAt = Date.now()
  try {
    const sessionId = await openSession(server, 15_000)
    const listed = await rpcRequest(server, 'tools/list', {}, sessionId, 15_000)
    const rawTools = (listed.result as { tools?: Array<Record<string, unknown>> } | null)?.tools ?? []
    const tools: McpToolSummary[] = rawTools
      .filter((t) => typeof t.name === 'string' && t.name.trim().length > 0)
      .map((t) => ({
        name: String(t.name),
        description: typeof t.description === 'string' ? t.description : '',
        ...(t.inputSchema && typeof t.inputSchema === 'object'
          ? { inputSchema: t.inputSchema as Record<string, unknown> }
          : {}),
      }))
    return {
      ok: true,
      latencyMs: Date.now() - startedAt,
      tools,
    }
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      tools: [],
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

/** 调用外部 MCP / 远程设备上的指定工具，并把 content blocks 整理为纯文本。 */
export async function callExternalTool(
  server: Pick<ExternalServerConfig, 'url' | 'bearerToken'>,
  toolName: string,
  args: Record<string, unknown>,
  timeoutMs = 60_000,
): Promise<string> {
  const sessionId = await openSession(server, 15_000)
  const called = await rpcRequest(
    server,
    'tools/call',
    { name: toolName, arguments: args ?? {} },
    sessionId,
    timeoutMs,
  )
  const payload = called.result as {
    isError?: boolean
    content?: Array<{ type?: string; text?: string; mimeType?: string }>
  } | null

  const blocks = payload?.content ?? []
  const text = blocks
    .map((b) => {
      if (b.type === 'text' && typeof b.text === 'string') return b.text
      if (b.type === 'image') return `[图片 ${b.mimeType ?? 'image'}]`
      return JSON.stringify(b)
    })
    .filter(Boolean)
    .join('\n')

  if (payload?.isError) {
    throw new Error(text || `外部工具 ${toolName} 返回错误`)
  }
  return (text || JSON.stringify(called.result ?? '(无输出)')).slice(0, 14_000)
}
