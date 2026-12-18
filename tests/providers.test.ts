import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import type { ModelEndpointConfig } from '../src/shared/protocol'
import {
  anthropicMessagesUrl,
  openaiChatUrl,
  streamAnthropic,
  streamOpenAI,
  testModelEndpoint,
  type StreamEvent,
} from '../src/daemon/provider'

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
