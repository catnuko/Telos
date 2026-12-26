import type {
  DiscoveredModelOption,
  DiscoveredModelSource,
  ModelEndpointConfig,
  ModelProtocol,
  ModelTestResult,
  ModelTier,
  RunAgent,
} from '../shared/protocol'
import type { HydratedAttachment } from './attachments'
import { resolveModelEndpoint } from './settings'

export interface ToolCall {
  id: string
  name: string
  args: Record<string, unknown>
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  attachments?: HydratedAttachment[]
  toolCalls?: ToolCall[]
  toolCallId?: string
  name?: string
}

export interface ToolSchema {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export type StreamEvent =
  | { type: 'text'; text: string }
  | { type: 'done'; toolCalls: ToolCall[]; usage: { in: number; out: number } }

export interface StreamRequest {
  kind: RunAgent
  messages: ChatMessage[]
  tools: ToolSchema[]
  maxOutputTokens?: number
  stream?: boolean
  signal: AbortSignal
  sessionId?: string
  runId?: string
  /** 可显式指定模型资源 id 或档位，由主控调度决定本次动用哪档脑力 */
  modelId?: string | null
  tier?: ModelTier | null
  endpoint?: ModelEndpointConfig | null
}

export interface Provider {
  name: string
  model: string
  resolve(req?: { modelId?: string | null; tier?: ModelTier | null }): ModelEndpointConfig | null
  stream(req: StreamRequest): AsyncGenerator<StreamEvent>
}

function parseJsonObject(raw: string): Record<string, unknown> {
  const trimmed = raw.trim()
  if (!trimmed) return {}
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
    return { value: parsed }
  } catch {
    return { _raw: trimmed }
  }
}

export function openaiChatUrl(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '')
  if (clean.endsWith('/chat/completions')) return clean
  return `${clean}/chat/completions`
}

export function anthropicMessagesUrl(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '')
  if (clean.endsWith('/messages')) return clean
  if (clean.endsWith('/v1')) return `${clean}/messages`
  return `${clean}/v1/messages`
}

export function gatewayModelsUrls(baseUrl: string): string[] {
  const clean = baseUrl
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/(?:v1\/)?(?:messages|chat\/completions)$/i, '')
  if (!clean) return []
  const candidates =
    clean.endsWith('/v1') || clean.endsWith('/v1beta')
      ? [`${clean}/models`, `${clean.replace(/\/v1(?:beta)?$/, '')}/api/tags`]
      : [`${clean}/v1/models`, `${clean}/models`, `${clean}/api/tags`]
  return [...new Set(candidates)]
}

export function parseModelEntries(
  payload: unknown,
  source: DiscoveredModelSource,
  fallbackProvider?: string,
): DiscoveredModelOption[] {
  let target: unknown = payload
  if (typeof target === 'string') {
    const trimmed = target.trim()
    if (!trimmed) return []
    try {
      target = JSON.parse(trimmed)
    } catch {
      const lines = trimmed
        .split(/\r?\n/)
        .map((l) => l.replace(/^[-*•\d.)\s]+/, '').trim())
        .filter((l) => /^[a-zA-Z0-9._:/\[\]-]{2,120}$/.test(l))
      target = lines
    }
  }

  let rawItems: unknown[] = []
  if (Array.isArray(target)) {
    rawItems = target
  } else if (target && typeof target === 'object') {
    const obj = target as Record<string, unknown>
    if (Array.isArray(obj.data)) rawItems = obj.data
    else if (Array.isArray(obj.models)) rawItems = obj.models
    else if (Array.isArray(obj.availableModels)) rawItems = obj.availableModels
    else if (Array.isArray(obj.items)) rawItems = obj.items
    else if (obj.result !== undefined && obj.result !== target) {
      return parseModelEntries(obj.result, source, fallbackProvider)
    }
  }

  const seen = new Set<string>()
  const out: DiscoveredModelOption[] = []

  for (const raw of rawItems) {
    if (typeof raw === 'string') {
      const id = raw.trim()
      if (!id || seen.has(id)) continue
      seen.add(id)
      out.push({
        id,
        label: source === 'mcp' ? (fallbackProvider ? `${id} · MCP: ${fallbackProvider}` : `${id} · MCP`) : id,
        source,
        ...(fallbackProvider ? { provider: fallbackProvider } : {}),
      })
      continue
    }
    if (!raw || typeof raw !== 'object') continue
    const rec = raw as Record<string, unknown>
    const rawId =
      typeof rec.id === 'string'
        ? rec.id
        : typeof rec.model === 'string'
          ? rec.model
          : typeof rec.name === 'string'
            ? rec.name
            : ''
    let id = rawId.trim()
    if (id.startsWith('models/') && Array.isArray(rec.supportedGenerationMethods)) {
      id = id.slice('models/'.length)
    }
    if (!id || seen.has(id)) continue
    seen.add(id)

    const displayName =
      typeof rec.display_name === 'string'
        ? rec.display_name.trim()
        : typeof rec.displayName === 'string'
          ? rec.displayName.trim()
          : typeof rec.title === 'string'
            ? rec.title.trim()
            : ''
    const owner =
      typeof rec.owned_by === 'string'
        ? rec.owned_by.trim()
        : typeof rec.provider === 'string'
          ? rec.provider.trim()
          : (fallbackProvider ?? '')

    let label: string
    if (source === 'mcp') {
      const base = displayName && displayName.toLowerCase() !== id.toLowerCase() ? `${displayName} (${id})` : id
      label = fallbackProvider ? `${base} · MCP: ${fallbackProvider}` : `${base} · MCP`
    } else if (displayName && displayName.toLowerCase() !== id.toLowerCase()) {
      if (
        owner &&
        !id.toLowerCase().startsWith(`${owner.toLowerCase()}/`) &&
        displayName.toLowerCase() !== owner.toLowerCase()
      ) {
        label = `${displayName} · ${owner} (${id})`
      } else {
        label = `${displayName} (${id})`
      }
    } else {
      label = id
    }

    out.push({
      id,
      label,
      source,
      ...(owner ? { provider: owner } : {}),
    })
  }

  return out
}

export async function discoverGatewayModels(input: {
  protocol: ModelProtocol
  baseUrl: string
  apiKey: string
}): Promise<{ models: DiscoveredModelOption[]; error?: string }> {
  const baseUrl = input.baseUrl.trim()
  if (!baseUrl) return { models: [] }
  let parsedUrl: URL
  try {
    parsedUrl = new URL(baseUrl)
  } catch {
    return { models: [], error: `非法的接口地址：${baseUrl}` }
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return { models: [], error: `接口地址仅支持 http / https：${baseUrl}` }
  }

  const key = input.apiKey.trim()
  const isOfficialAnthropic = parsedUrl.hostname.toLowerCase() === 'api.anthropic.com'
  const primaryHeaders: Record<string, string> = { accept: 'application/json' }
  let fallbackHeaders: Record<string, string> | null = null

  if (input.protocol === 'anthropic') {
    primaryHeaders['anthropic-version'] = '2023-06-01'
    if (key) {
      primaryHeaders['x-api-key'] = key
      if (!isOfficialAnthropic) {
        primaryHeaders.authorization = `Bearer ${key}`
      }
      fallbackHeaders = {
        accept: 'application/json',
        authorization: `Bearer ${key}`,
      }
    }
  } else if (key) {
    primaryHeaders.authorization = `Bearer ${key}`
    fallbackHeaders = {
      accept: 'application/json',
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
    }
  }

  const urls = gatewayModelsUrls(baseUrl)
  let lastError = ''

  for (const url of urls) {
    try {
      let res = await fetch(url, {
        method: 'GET',
        headers: primaryHeaders,
        signal: AbortSignal.timeout(12_000),
      })
      if ((res.status === 401 || res.status === 403) && fallbackHeaders) {
        res = await fetch(url, {
          method: 'GET',
          headers: fallbackHeaders,
          signal: AbortSignal.timeout(12_000),
        })
      }
      if (!res.ok) {
        if (res.status !== 404) {
          const errText = await res.text().catch(() => '')
          lastError = `网关返回 HTTP ${res.status}${errText ? `：${errText.slice(0, 180)}` : ''}`
        }
        continue
      }
      const data = (await res.json()) as unknown
      const models = parseModelEntries(data, 'gateway')
      if (models.length > 0) {
        return { models }
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
    }
  }

  return {
    models: [],
    error: lastError || '网关未返回可用模型列表（请确认网关支持 /v1/models 或填写正确密钥）',
  }
}

async function* readSseFrames(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): AsyncGenerator<{ event?: string; data: string }> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  try {
    while (true) {
      if (signal.aborted) break
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const normalized = buffer.replace(/\r\n/g, '\n')
      const parts = normalized.split('\n\n')
      buffer = parts.pop() ?? ''

      for (const frame of parts) {
        if (!frame.trim()) continue
        let eventName: string | undefined
        const dataLines: string[] = []
        for (const line of frame.split('\n')) {
          if (line.startsWith('event:')) {
            eventName = line.slice(6).trim()
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trimStart())
          }
        }
        if (dataLines.length > 0) {
          yield { event: eventName, data: dataLines.join('\n') }
        }
      }
    }

    const tail = buffer.replace(/\r\n/g, '\n').trim()
    if (tail) {
      let eventName: string | undefined
      const dataLines: string[] = []
      for (const line of tail.split('\n')) {
        if (line.startsWith('event:')) eventName = line.slice(6).trim()
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart())
      }
      if (dataLines.length > 0) yield { event: eventName, data: dataLines.join('\n') }
    }
  } finally {
    reader.releaseLock()
  }
}

/* ── OpenAI 兼容协议 ──────────────────────────────────────── */

function attachmentContextNote(attachments: HydratedAttachment[]): string {
  const lines: string[] = []
  for (const att of attachments) {
    const kb = Math.max(1, Math.round(att.size / 1024))
    lines.push(`[附件: ${att.name} | 类型: ${att.mimeType} | 大小: ${kb} KB | ID: ${att.id} | 工作区路径: ${att.workspacePath}]`)
    if (att.textPreview) {
      lines.push('```text\n' + att.textPreview + '\n```')
    }
  }
  return lines.join('\n')
}

export function toOpenAiMessages(messages: ChatMessage[]): Array<Record<string, unknown>> {
  return messages.map((msg) => {
    if (msg.role === 'tool') {
      return {
        role: 'tool',
        tool_call_id: msg.toolCallId ?? '',
        content: msg.content,
      }
    }
    if (msg.role === 'assistant' && msg.toolCalls?.length) {
      return {
        role: 'assistant',
        content: msg.content || null,
        tool_calls: msg.toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: {
            name: call.name,
            arguments: JSON.stringify(call.args ?? {}),
          },
        })),
      }
    }
    if (msg.role === 'user' && msg.attachments?.length) {
      const note = attachmentContextNote(msg.attachments)
      const combinedText = [msg.content, note].filter(Boolean).join('\n\n')
      const images = msg.attachments.filter((a) => a.kind === 'image' && a.imageBase64)
      if (images.length > 0) {
        const parts: Array<Record<string, unknown>> = [{ type: 'text', text: combinedText || '请查看附件图片。' }]
        for (const img of images) {
          parts.push({
            type: 'image_url',
            image_url: { url: `data:${img.mimeType};base64,${img.imageBase64}` },
          })
        }
        return { role: 'user', content: parts }
      }
      return { role: 'user', content: combinedText }
    }
    return { role: msg.role, content: msg.content }
  })
}

export async function* streamOpenAI(
  endpoint: ModelEndpointConfig,
  req: StreamRequest,
): AsyncGenerator<StreamEvent> {
  const url = openaiChatUrl(endpoint.baseUrl)
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'text/event-stream, application/json',
  }
  if (endpoint.apiKey.trim()) {
    headers.authorization = `Bearer ${endpoint.apiKey.trim()}`
  }

  const limitKey = /(?:^|\/)(?:gpt-[5-9]|o[1-9])(?:[.-]|$)/i.test(endpoint.model)
    ? 'max_completion_tokens' : 'max_tokens'
  const basePayload: Record<string, unknown> = {
    model: endpoint.model,
    messages: toOpenAiMessages(req.messages),
    ...(req.maxOutputTokens ? { [limitKey]: req.maxOutputTokens } : {}),
    stream: req.stream ?? true,
    ...(req.tools.length > 0
      ? {
          tools: req.tools.map((t) => ({
            type: 'function',
            function: {
              name: t.name,
              description: t.description,
              parameters: t.parameters,
            },
          })),
          tool_choice: 'auto',
        }
      : {}),
  }

  let res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(req.stream === false ? basePayload : { ...basePayload, stream_options: { include_usage: true } }),
    signal: req.signal,
  })

  // 部分第三方 OpenAI 兼容网关不支持 stream_options，收到 400 时自动退回标准请求体
  if (req.stream !== false && res.status === 400) {
    const errBody = await res.text().catch(() => '')
    if (/stream_options|unknown|unrecognized|extra_forbidden/i.test(errBody)) {
      res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(basePayload),
        signal: req.signal,
      })
    } else {
      throw new Error(`OpenAI 接口返回 400：${errBody.slice(0, 400) || res.statusText}`)
    }
  }

  if (!res.ok) {
    const errBody = await res.text().catch(() => '')
    throw new Error(`OpenAI 接口返回 ${res.status}：${errBody.slice(0, 400) || res.statusText}`)
  }

  const contentType = res.headers.get('content-type') ?? ''
  if (req.stream === false || (contentType.includes('application/json') && !contentType.includes('text/event-stream'))) {
    const data = (await res.json()) as {
      choices?: Array<{
        finish_reason?: string
        message?: {
          content?: string | null
          tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>
        }
      }>
      usage?: { prompt_tokens?: number; completion_tokens?: number }
    }
    const msg = data.choices?.[0]?.message
    const truncated = ['length', 'content_filter'].includes(data.choices?.[0]?.finish_reason ?? '')
    if (msg?.content && (req.stream !== false || !truncated)) {
      yield { type: 'text', text: msg.content }
    }
    const toolCalls: ToolCall[] = (msg?.tool_calls ?? []).map((tc, idx) => ({
      id: tc.id || `call_${idx}`,
      name: tc.function?.name || '',
      args: parseJsonObject(tc.function?.arguments ?? '{}'),
    })).filter((c) => c.name)
    yield {
      type: 'done',
      toolCalls,
      usage: {
        in: data.usage?.prompt_tokens ?? 0,
        out: data.usage?.completion_tokens ?? 0,
      },
    }
    return
  }

  if (!res.body) throw new Error('OpenAI 接口未返回可读响应流')

  const pendingCalls = new Map<number, { id: string; name: string; argsRaw: string }>()
  let usageIn = 0
  let usageOut = 0

  for await (const frame of readSseFrames(res.body, req.signal)) {
    if (frame.data === '[DONE]') break
    let chunk: {
      error?: { message?: string }
      usage?: { prompt_tokens?: number; completion_tokens?: number }
      choices?: Array<{
        delta?: {
          content?: string | null
          tool_calls?: Array<{
            index?: number
            id?: string
            function?: { name?: string; arguments?: string }
          }>
        }
      }>
    }
    try {
      chunk = JSON.parse(frame.data) as typeof chunk
    } catch {
      continue
    }

    if (chunk.error?.message) {
      throw new Error(`OpenAI 流错误：${chunk.error.message}`)
    }
    if (chunk.usage) {
      if (typeof chunk.usage.prompt_tokens === 'number') usageIn = chunk.usage.prompt_tokens
      if (typeof chunk.usage.completion_tokens === 'number') usageOut = chunk.usage.completion_tokens
    }

    const delta = chunk.choices?.[0]?.delta
    if (!delta) continue

    if (typeof delta.content === 'string' && delta.content.length > 0) {
      yield { type: 'text', text: delta.content }
    }

    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const index = typeof tc.index === 'number' ? tc.index : 0
        const current = pendingCalls.get(index) ?? {
          id: tc.id || `call_${index}`,
          name: '',
          argsRaw: '',
        }
        if (tc.id) current.id = tc.id
        if (tc.function?.name) current.name += tc.function.name
        if (tc.function?.arguments) current.argsRaw += tc.function.arguments
        pendingCalls.set(index, current)
      }
    }
  }

  const toolCalls: ToolCall[] = [...pendingCalls.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, item]) => ({
      id: item.id,
      name: item.name,
      args: parseJsonObject(item.argsRaw),
    }))
    .filter((c) => c.name)

  yield { type: 'done', toolCalls, usage: { in: usageIn, out: usageOut } }
}

/* ── Anthropic 兼容协议 ───────────────────────────────────── */

export function toAnthropicMessages(messages: ChatMessage[]): {
  system: string
  messages: Array<{ role: 'user' | 'assistant'; content: unknown }>
} {
  const systems: string[] = []
  const out: Array<{ role: 'user' | 'assistant'; content: Array<Record<string, unknown>> }> = []

  const pushBlock = (role: 'user' | 'assistant', block: Record<string, unknown>) => {
    const last = out[out.length - 1]
    if (last && last.role === role) {
      last.content.push(block)
    } else {
      out.push({ role, content: [block] })
    }
  }

  for (const msg of messages) {
    if (msg.role === 'system') {
      if (msg.content.trim()) systems.push(msg.content)
      continue
    }
    if (msg.role === 'user') {
      if (msg.attachments?.length) {
        for (const img of msg.attachments) {
          if (img.kind === 'image' && img.imageBase64) {
            pushBlock('user', {
              type: 'image',
              source: { type: 'base64', media_type: img.mimeType, data: img.imageBase64 },
            })
          }
        }
        const note = attachmentContextNote(msg.attachments)
        const combinedText = [msg.content, note].filter(Boolean).join('\n\n')
        pushBlock('user', { type: 'text', text: combinedText || '请查看附件。' })
      } else {
        pushBlock('user', { type: 'text', text: msg.content || ' ' })
      }
      continue
    }
    if (msg.role === 'assistant') {
      if (msg.content) {
        pushBlock('assistant', { type: 'text', text: msg.content })
      }
      if (msg.toolCalls?.length) {
        for (const call of msg.toolCalls) {
          pushBlock('assistant', {
            type: 'tool_use',
            id: call.id,
            name: call.name,
            input: call.args ?? {},
          })
        }
      }
      continue
    }
    if (msg.role === 'tool') {
      pushBlock('user', {
        type: 'tool_result',
        tool_use_id: msg.toolCallId ?? '',
        content: msg.content,
      })
    }
  }

  return { system: systems.join('\n\n'), messages: out }
}

export async function* streamAnthropic(
  endpoint: ModelEndpointConfig,
  req: StreamRequest,
): AsyncGenerator<StreamEvent> {
  const url = anthropicMessagesUrl(endpoint.baseUrl)
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'anthropic-version': '2023-06-01',
    accept: 'text/event-stream, application/json',
  }
  if (endpoint.apiKey.trim()) {
    headers['x-api-key'] = endpoint.apiKey.trim()
  }

  const converted = toAnthropicMessages(req.messages)
  const payload: Record<string, unknown> = {
    model: endpoint.model,
    max_tokens: req.maxOutputTokens ?? 4096,
    stream: req.stream ?? true,
    ...(converted.system ? { system: converted.system } : {}),
    messages: converted.messages,
    ...(req.tools.length > 0
      ? {
          tools: req.tools.map((t) => ({
            name: t.name,
            description: t.description,
            input_schema: t.parameters,
          })),
        }
      : {}),
  }

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: req.signal,
  })

  if (!res.ok) {
    const errBody = await res.text().catch(() => '')
    throw new Error(`Anthropic 接口返回 ${res.status}：${errBody.slice(0, 400) || res.statusText}`)
  }

  const contentType = res.headers.get('content-type') ?? ''
  if (req.stream === false || (contentType.includes('application/json') && !contentType.includes('text/event-stream'))) {
    const data = (await res.json()) as {
      stop_reason?: string
      content?: Array<{
        type: string
        text?: string
        id?: string
        name?: string
        input?: Record<string, unknown>
      }>
      usage?: { input_tokens?: number; output_tokens?: number }
    }
    const toolCalls: ToolCall[] = []
    for (const block of data.content ?? []) {
      if (block.type === 'text' && block.text && (req.stream !== false || data.stop_reason !== 'max_tokens')) {
        yield { type: 'text', text: block.text }
      } else if (block.type === 'tool_use' && block.name) {
        toolCalls.push({
          id: block.id || `toolu_${toolCalls.length}`,
          name: block.name,
          args: block.input ?? {},
        })
      }
    }
    yield {
      type: 'done',
      toolCalls,
      usage: {
        in: data.usage?.input_tokens ?? 0,
        out: data.usage?.output_tokens ?? 0,
      },
    }
    return
  }

  if (!res.body) throw new Error('Anthropic 接口未返回可读响应流')

  const blocks = new Map<
    number,
    { type: string; id: string; name: string; initialInput?: Record<string, unknown>; jsonBuf: string }
  >()
  const toolCalls: ToolCall[] = []
  let usageIn = 0
  let usageOut = 0

  for await (const frame of readSseFrames(res.body, req.signal)) {
    if (frame.data === '[DONE]') break
    let ev: {
      type?: string
      index?: number
      error?: { message?: string }
      message?: { usage?: { input_tokens?: number; output_tokens?: number } }
      usage?: { input_tokens?: number; output_tokens?: number }
      content_block?: {
        type?: string
        id?: string
        name?: string
        text?: string
        input?: Record<string, unknown>
      }
      delta?: {
        type?: string
        text?: string
        partial_json?: string
      }
    }
    try {
      ev = JSON.parse(frame.data) as typeof ev
    } catch {
      continue
    }

    const type = ev.type ?? frame.event
    if (type === 'error') {
      throw new Error(`Anthropic 流错误：${ev.error?.message ?? frame.data}`)
    }
    if (type === 'message_start' && ev.message?.usage) {
      if (typeof ev.message.usage.input_tokens === 'number') usageIn = ev.message.usage.input_tokens
      if (typeof ev.message.usage.output_tokens === 'number') usageOut = ev.message.usage.output_tokens
    } else if (type === 'content_block_start' && typeof ev.index === 'number' && ev.content_block) {
      const cb = ev.content_block
      if (cb.type === 'text' && cb.text) {
        yield { type: 'text', text: cb.text }
      }
      blocks.set(ev.index, {
        type: cb.type ?? 'text',
        id: cb.id ?? `toolu_${ev.index}`,
        name: cb.name ?? '',
        initialInput: cb.input,
        jsonBuf: '',
      })
    } else if (type === 'content_block_delta' && typeof ev.index === 'number' && ev.delta) {
      if (ev.delta.type === 'text_delta' && typeof ev.delta.text === 'string' && ev.delta.text.length > 0) {
        yield { type: 'text', text: ev.delta.text }
      } else if (ev.delta.type === 'input_json_delta' && typeof ev.delta.partial_json === 'string') {
        const b = blocks.get(ev.index)
        if (b) b.jsonBuf += ev.delta.partial_json
      }
    } else if (type === 'content_block_stop' && typeof ev.index === 'number') {
      const b = blocks.get(ev.index)
      if (b && b.type === 'tool_use' && b.name) {
        const args = b.jsonBuf.trim()
          ? parseJsonObject(b.jsonBuf)
          : (b.initialInput ?? {})
        toolCalls.push({ id: b.id, name: b.name, args })
      }
      blocks.delete(ev.index)
    } else if (type === 'message_delta' && ev.usage) {
      if (typeof ev.usage.output_tokens === 'number') usageOut = ev.usage.output_tokens
    }
  }

  // 兜底：若流提前结束未发 content_block_stop，也把已收到的 tool_use 落出来
  for (const [, b] of [...blocks.entries()].sort((a, b) => a[0] - b[0])) {
    if (b.type === 'tool_use' && b.name) {
      toolCalls.push({
        id: b.id,
        name: b.name,
        args: b.jsonBuf.trim() ? parseJsonObject(b.jsonBuf) : (b.initialInput ?? {}),
      })
    }
  }

  yield { type: 'done', toolCalls, usage: { in: usageIn, out: usageOut } }
}

/* ── 统一路由 Provider ────────────────────────────────────── */

class MultiProtocolProvider implements Provider {
  get name(): string {
    return resolveModelEndpoint()?.protocol ?? 'unconfigured'
  }

  get model(): string {
    return resolveModelEndpoint()?.model ?? '未配置'
  }

  resolve(req?: { modelId?: string | null; tier?: ModelTier | null }): ModelEndpointConfig | null {
    return resolveModelEndpoint(req)
  }

  async *stream(req: StreamRequest): AsyncGenerator<StreamEvent> {
    const endpoint = req.endpoint ?? resolveModelEndpoint({ modelId: req.modelId, tier: req.tier })
    if (!endpoint) {
      throw new Error('还没有配置可用的模型资源：请打开设置 → 模型资源池，添加 OpenAI 兼容或 Anthropic 兼容接口。')
    }
    if (endpoint.protocol === 'anthropic') {
      yield* streamAnthropic(endpoint, req)
    } else {
      yield* streamOpenAI(endpoint, req)
    }
  }
}

export function createProvider(): Provider {
  return new MultiProtocolProvider()
}

export async function testModelEndpoint(input: {
  protocol: ModelProtocol
  baseUrl: string
  apiKey: string
  model: string
}): Promise<ModelTestResult> {
  const startedAt = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20_000)
  const endpoint: ModelEndpointConfig = {
    id: 'test',
    name: 'test',
    protocol: input.protocol,
    baseUrl: input.baseUrl.trim().replace(/\/+$/, ''),
    apiKey: input.apiKey.trim(),
    model: input.model.trim(),
    tier: 'fast',
    enabled: true,
  }

  try {
    let text = ''
    const req: StreamRequest = {
      kind: 'dispatcher',
      messages: [{ role: 'user', content: 'Reply with OK in 1 word.' }],
      tools: [],
      signal: controller.signal,
      endpoint,
    }
    const stream = endpoint.protocol === 'anthropic' ? streamAnthropic(endpoint, req) : streamOpenAI(endpoint, req)
    for await (const ev of stream) {
      if (ev.type === 'text') text += ev.text
    }
    return {
      ok: true,
      latencyMs: Date.now() - startedAt,
      reply: text.trim().slice(0, 120) || 'OK',
    }
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : String(err),
    }
  } finally {
    clearTimeout(timer)
  }
}
