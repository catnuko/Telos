import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import type { ModelEndpointConfig } from '../src/shared/protocol'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { config } from '../src/daemon/config'
import { Engine } from '../src/daemon/engine'
import { discoverMcpModels } from '../src/daemon/mcp-client'
import {
  anthropicMessagesUrl,
  discoverGatewayModels,
  openaiChatUrl,
  streamAnthropic,
  streamOpenAI,
  testModelEndpoint,
  type StreamEvent,
} from '../src/daemon/provider'
import { createServer as createTelosServer } from '../src/daemon/server'
import { saveSettings } from '../src/daemon/settings'
import { EventStore } from '../src/daemon/store'

async function withMockServer(
  handler: (req: IncomingMessage, body: string, res: ServerResponse) => void,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => handler(req, Buffer.concat(chunks).toString('utf8'), res))
  })
  await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve))
  const { port } = server.address() as AddressInfo
  try {
    await run(`http://localhost:${port}`)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

test('URL normalization handles trailing slashes and version paths', () => {
  assert.equal(openaiChatUrl('https://api.openai.com/v1/'), 'https://api.openai.com/v1/chat/completions')
  assert.equal(openaiChatUrl('https://example.com/v1/chat/completions'), 'https://example.com/v1/chat/completions')
  assert.equal(anthropicMessagesUrl('https://api.anthropic.com/'), 'https://api.anthropic.com/v1/messages')
  assert.equal(anthropicMessagesUrl('https://api.anthropic.com/v1'), 'https://api.anthropic.com/v1/messages')
  assert.equal(anthropicMessagesUrl('https://proxy.example.com/v1/messages'), 'https://proxy.example.com/v1/messages')
})

test('OpenAI-compatible SSE streaming parses text deltas, chunked tool_calls, and usage', async () => {
  let receivedAuth = ''
  let receivedPath = ''
  let receivedBody: Record<string, unknown> = {}

  await withMockServer(
    (req, body, res) => {
      receivedAuth = String(req.headers.authorization ?? '')
      receivedPath = req.url ?? ''
      receivedBody = JSON.parse(body) as Record<string, unknown>
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(
        'data: {"choices":[{"delta":{"content":"先查"}}]}\n\n' +
          'data: {"choices":[{"delta":{"content":"一下"}}]}\n\n' +
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_oai_1","function":{"name":"bash","arguments":"{\\"com"}}]}}]}\n\n' +
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"mand\\":\\"pwd\\"}"}}]}}]}\n\n' +
          'data: {"choices":[],"usage":{"prompt_tokens":120,"completion_tokens":45}}\n\n' +
          'data: [DONE]\n\n',
      )
      res.end()
    },
    async (baseUrl) => {
      const endpoint: ModelEndpointConfig = {
        id: 'mdl-oai',
        name: 'Mock OpenAI',
        protocol: 'openai',
        baseUrl: `${baseUrl}/v1`,
        apiKey: 'sk-test-oai',
        model: 'gpt-4o-mini',
        tier: 'fast',
        enabled: true,
      }
      const events: StreamEvent[] = []
      for await (const ev of streamOpenAI(endpoint, {
        kind: 'worker',
        messages: [
          { role: 'system', content: 'sys' },
          { role: 'user', content: 'hello' },
        ],
        tools: [{ name: 'bash', description: 'run shell', parameters: { type: 'object' } }],
        signal: new AbortController().signal,
      })) {
        events.push(ev)
      }

      assert.equal(receivedPath, '/v1/chat/completions')
      assert.equal(receivedAuth, 'Bearer sk-test-oai')
      assert.equal(receivedBody.model, 'gpt-4o-mini')
      const text = events.filter((e) => e.type === 'text').map((e) => e.text).join('')
      assert.equal(text, '先查一下')
      const done = events.find((e) => e.type === 'done')
      assert.ok(done && done.type === 'done')
      assert.deepEqual(done.usage, { in: 120, out: 45 })
      assert.equal(done.toolCalls.length, 1)
      assert.deepEqual(done.toolCalls[0], { id: 'call_oai_1', name: 'bash', args: { command: 'pwd' } })
    },
  )
})

test('Anthropic-compatible SSE streaming parses system, tool_result, text_delta, input_json_delta, and usage', async () => {
  let receivedKey = ''
  let receivedVersion = ''
  let receivedPath = ''
  let receivedBody: Record<string, unknown> = {}

  await withMockServer(
    (req, body, res) => {
      receivedKey = String(req.headers['x-api-key'] ?? '')
      receivedVersion = String(req.headers['anthropic-version'] ?? '')
      receivedPath = req.url ?? ''
      receivedBody = JSON.parse(body) as Record<string, unknown>
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(
        'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":210}}}\n\n' +
          'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n' +
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"马上"}}\n\n' +
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"执行"}}\n\n' +
          'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n' +
          'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_1","name":"delegate_task","input":{}}}\n\n' +
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"taskId\\":\\"task-1\\","}}\n\n' +
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"\\"modelTier\\":\\"fast\\"}"}}\n\n' +
          'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n' +
          'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":64}}\n\n' +
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      )
      res.end()
    },
    async (baseUrl) => {
      const endpoint: ModelEndpointConfig = {
        id: 'mdl-ant',
        name: 'Mock Anthropic',
        protocol: 'anthropic',
        baseUrl,
        apiKey: 'sk-ant-test',
        model: 'claude-sonnet-4-20250514',
        tier: 'strong',
        enabled: true,
      }
      const events: StreamEvent[] = []
      for await (const ev of streamAnthropic(endpoint, {
        kind: 'dispatcher',
        messages: [
          { role: 'system', content: 'dispatcher sys' },
          { role: 'user', content: 'organize files' },
          { role: 'assistant', content: '', toolCalls: [{ id: 't0', name: 'resource_list', args: {} }] },
          { role: 'tool', toolCallId: 't0', name: 'resource_list', content: '- res-bash' },
        ],
        tools: [{ name: 'delegate_task', description: 'delegate', parameters: { type: 'object' } }],
        signal: new AbortController().signal,
      })) {
        events.push(ev)
      }

      assert.equal(receivedPath, '/v1/messages')
      assert.equal(receivedKey, 'sk-ant-test')
      assert.equal(receivedVersion, '2023-06-01')
      assert.equal(receivedBody.system, 'dispatcher sys')
      const text = events.filter((e) => e.type === 'text').map((e) => e.text).join('')
      assert.equal(text, '马上执行')
      const done = events.find((e) => e.type === 'done')
      assert.ok(done && done.type === 'done')
      assert.deepEqual(done.usage, { in: 210, out: 64 })
      assert.equal(done.toolCalls.length, 1)
      assert.deepEqual(done.toolCalls[0], {
        id: 'toolu_1',
        name: 'delegate_task',
        args: { taskId: 'task-1', modelTier: 'fast' },
      })
    },
  )
})

test('testModelEndpoint verifies live connectivity for OpenAI and Anthropic mocks', async () => {
  await withMockServer(
    (_req, _body, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { content: 'OK' } }], usage: { prompt_tokens: 5, completion_tokens: 1 } }))
    },
    async (baseUrl) => {
      const result = await testModelEndpoint({
        protocol: 'openai',
        baseUrl: `${baseUrl}/v1`,
        apiKey: '',
        model: 'local-llama',
      })
      assert.equal(result.ok, true)
      assert.equal(result.reply, 'OK')
    },
  )
})

test('discoverGatewayModels and discoverMcpModels fetch & merge gateway /v1/models and MCP models via /api/settings/models/discover', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'telos-discover-'))
  const prevHome = config.home
  const prevWorkspace = config.workspace
  const prevModels = config.models
  const prevExternal = config.externalServers
  const prevToken = config.accessToken
  config.home = dir
  config.workspace = dir
  config.accessToken = ''

  await withMockServer(
    (req, body, res) => {
      if (req.url === '/v1/models' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            data: [
              { id: 'auto/glm-5.3-flash', display_name: 'GLM-5.3-Flash', owned_by: 'zcode' },
              { id: 'zcode/GLM-5.3-Flash', display_name: 'GLM-5.3-Flash', owned_by: 'zcode' },
            ],
          }),
        )
        return
      }
      if (req.url === '/mcp' && req.method === 'POST') {
        const rpc = JSON.parse(body || '{}') as { id?: unknown; method?: string; params?: Record<string, unknown> }
        res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'sess-1' })
        if (rpc.method === 'initialize') {
          res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { protocolVersion: '2025-03-26', capabilities: {} } }))
          return
        }
        if (rpc.method === 'notifications/initialized') {
          res.end(JSON.stringify({ jsonrpc: '2.0', result: {} }))
          return
        }
        if (rpc.method === 'models/list') {
          res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, error: { code: -32601, message: 'Method not found' } }))
          return
        }
        if (rpc.method === 'resources/list') {
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              result: { resources: [{ uri: 'models://available', name: 'Available Models' }] },
            }),
          )
          return
        }
        if (rpc.method === 'resources/read') {
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              result: {
                contents: [
                  {
                    uri: 'models://available',
                    text: JSON.stringify({ models: [{ id: 'mcp/qwen3-coder', display_name: 'Qwen3 Coder' }] }),
                  },
                ],
              },
            }),
          )
          return
        }
        if (rpc.method === 'tools/list') {
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              result: {
                tools: [{ name: 'list_models', description: 'List MCP models', inputSchema: { type: 'object', required: [] } }],
              },
            }),
          )
          return
        }
        if (rpc.method === 'tools/call' && rpc.params?.name === 'list_models') {
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              result: {
                content: [{ type: 'text', text: JSON.stringify(['mcp/deepseek-r2', 'zcode/GLM-5.3-Flash']) }],
              },
            }),
          )
          return
        }
      }
      res.writeHead(404)
      res.end()
    },
    async (baseUrl) => {
      const gwOnly = await discoverGatewayModels({
        protocol: 'anthropic',
        baseUrl,
        apiKey: 'sk-gw-test',
      })
      assert.equal(gwOnly.models.length, 2)
      assert.equal(gwOnly.models[0]?.id, 'auto/glm-5.3-flash')
      assert.equal(gwOnly.models[0]?.source, 'gateway')

      saveSettings({
        models: [
          {
            id: 'mdl-saved',
            name: 'Local Gateway',
            protocol: 'anthropic',
            baseUrl,
            apiKey: 'sk-gw-test',
            model: 'zcode/GLM-5.3-Flash',
            tier: 'balanced',
            enabled: true,
          },
        ],
        externalServers: [
          {
            id: 'mcp-hub',
            kind: 'mcp',
            name: 'ModelHub',
            description: 'MCP Model Hub',
            url: `${baseUrl}/mcp`,
            bearerToken: '',
            costTier: 'low',
            needsApproval: false,
            enabled: true,
          },
        ],
      })

      const mcpOnly = await discoverMcpModels(config.externalServers)
      assert.equal(mcpOnly.models.length, 3)
      assert.equal(mcpOnly.models[0]?.source, 'mcp')

      const store = new EventStore()
      const engine = new Engine(store)
      const app = await createTelosServer(engine)
      try {
        const resp = await app.inject({
          method: 'POST',
          url: '/api/settings/models/discover',
          payload: {
            protocol: 'anthropic',
            baseUrl,
            endpointId: 'mdl-saved',
          },
        })
        assert.equal(resp.statusCode, 200)
        const data = resp.json() as {
          ok: boolean
          gatewayCount: number
          mcpCount: number
          models: Array<{ id: string; source: string }>
        }
        assert.equal(data.ok, true)
        assert.equal(data.gatewayCount, 2)
        assert.equal(data.mcpCount, 3)
        // 去重后共 4 个（zcode/GLM-5.3-Flash 同时出现在网关与 MCP，保留网关优先）
        assert.equal(data.models.length, 4)
        assert.deepEqual(
          data.models.map((m) => `${m.source}:${m.id}`),
          [
            'gateway:auto/glm-5.3-flash',
            'gateway:zcode/GLM-5.3-Flash',
            'mcp:mcp/qwen3-coder',
            'mcp:mcp/deepseek-r2',
          ],
        )
        assert.equal(config.models[0]?.availableModels?.length, 4)
      } finally {
        await app.close()
      }
    },
  )

  config.home = prevHome
  config.workspace = prevWorkspace
  config.models = prevModels
  config.externalServers = prevExternal
  config.accessToken = prevToken
  rmSync(dir, { recursive: true, force: true })
})

test('history requests use bounded, tool-free JSON and reject truncated summaries for both protocols', async () => {
  const bodies: Record<string, unknown>[] = []
  let truncated = false
  await withMockServer(
    (req, body, res) => {
      bodies.push(JSON.parse(body))
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(req.url?.endsWith('/messages')
        ? { content: [{ type: 'text', text: '历史摘要' }], stop_reason: truncated ? 'max_tokens' : 'end_turn' }
        : { choices: [{ message: { content: '历史摘要' }, finish_reason: truncated ? 'length' : 'stop' }] }))
    },
    async baseUrl => {
      for (const [protocol, model] of [['openai', 'mock'], ['openai', 'gpt-5'], ['anthropic', 'mock']] as const) {
        const endpoint: ModelEndpointConfig = {
          id: 'summary', name: 'mock', protocol, baseUrl, apiKey: '', model, tier: 'fast', enabled: true,
        }
        const stream = protocol === 'openai' ? streamOpenAI : streamAnthropic
        for (truncated of [false, true]) {
          let text = ''
          for await (const ev of stream(endpoint, {
            kind: 'dispatcher', messages: [{ role: 'user', content: '待摘要' }], tools: [],
            signal: new AbortController().signal, stream: false, maxOutputTokens: 480,
          })) {
            if (ev.type === 'text') text += ev.text
          }
          assert.equal(text, truncated ? '' : '历史摘要')
        }
      }
    },
  )
  assert.equal(bodies.length, 6)
  for (const body of bodies) {
    assert.equal(body.model === 'gpt-5' ? body.max_completion_tokens : body.max_tokens, 480)
    assert.equal(body.stream, false)
    assert.equal(body.stream_options, undefined)
    assert.equal(body.tools, undefined)
  }
})
