import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { Message } from '../src/shared/protocol'
import type { Provider, StreamEvent, StreamRequest } from '../src/daemon/provider'
import { buildHistory, estimateTokens, messageCost } from '../src/daemon/history'
import { config } from '../src/daemon/config'
import { Engine } from '../src/daemon/engine'
import { EventStore } from '../src/daemon/store'

function message(i: number, text: string, sessionId = 'main'): Message {
  return {
    id: 'msg-' + i, sessionId, seq: i, createdAt: i, runId: null, text,
    role: i % 2 ? 'assistant' : 'user', agent: i % 2 ? 'dispatcher' : null,
  }
}

function mock() {
  const requests: StreamRequest[] = []
  const provider: Provider = {
    name: 'mock', model: 'mock', resolve: () => null,
    async *stream(req): AsyncGenerator<StreamEvent> {
      requests.push(req)
      yield { type: 'text', text: req.tools.length ? '正常回复' : '保留项目决定' }
      yield { type: 'done', toolCalls: [], usage: { in: 10, out: 4 } }
    },
  }
  return { requests, provider }
}

function options(list: Message[]) {
  const { requests, provider } = mock()
  return {
    list, requests, provider, budget: 1024, maxMessages: Infinity,
    model: { sessionId: 'main', signal: new AbortController().signal },
    account: () => {},
  }
}

test('short messages can exceed 24, a large current request is never truncated', async () => {
  const opts = options(Array.from({ length: 41 }, (_, i) => message(i, '你好')))
  const first = await buildHistory(opts)
  assert.equal(first.messages.length, 41)
  assert.equal(opts.requests.length, 0)
  assert.ok(estimateTokens('中文') > estimateTokens('ab'))
  const huge = '大'.repeat(3000)
  opts.list.push(message(42, huge))
  const second = await buildHistory(opts)
  assert.deepEqual(second.messages, [{ role: 'user', content: huge }])
  assert.equal(opts.requests.length, 0)
})

test('summary is incremental, bounded, and retrieves matching old text outside the summary', async () => {
  const opts = options(Array.from({ length: 9 }, (_, i) =>
    message(i, i === 0 ? 'Telos 端口 8787' : i === 8 ? 'Telos 端口是多少' : String(i) + '文'.repeat(160))))
  const first = await buildHistory(opts)
  assert.ok(first.update)
  assert.equal(opts.requests.length, 1)
  const req = opts.requests[0]!
  assert.deepEqual(req.tools, [])
  assert.ok(req.maxOutputTokens)
  assert.match(first.messages[0]!.content, /滚动摘要：保留项目决定/)
  assert.match(first.messages[0]!.content, /8787/)
  assert.equal(first.messages.at(-1)!.content, 'Telos 端口是多少')
  assert.ok(first.messages.reduce((sum, m) => sum + messageCost(m), 0) <= opts.budget)
  const more = await buildHistory({ ...opts, previous: first.update })
  assert.equal(more.update, undefined)
  assert.equal(opts.requests.length, 1)
  opts.list.push(message(9, '新'.repeat(450)), message(10, '继续'))
  const second = await buildHistory({ ...opts, previous: first.update })
  assert.ok(second.update)
  const batch = JSON.parse(opts.requests[1]!.messages[1]!.content)
  assert.equal(batch.summary, first.update.text)
  assert.equal(batch.messages[0].text, opts.list[opts.list.findIndex(m => m.id === first.update!.throughId) + 1]!.text)
  assert.doesNotMatch(JSON.stringify(batch.messages), /8787/)
})

test('summary failure, tool request or incomplete stream never advances the cursor', async () => {
  const opts = options(Array.from({ length: 12 }, (_, i) => message(i, '聊天' + i)))
  const previous = { sessionId: 'main', throughId: 'msg-1', text: '旧摘要' }
  for (const mode of ['throw', 'partial', 'tool', 'empty']) {
    opts.provider.stream = async function* () {
      if (mode === 'throw') throw new Error('offline')
      if (mode !== 'empty') yield { type: 'text', text: '不完整' }
      if (mode !== 'partial') yield {
        type: 'done', usage: { in: 1, out: 1 },
        toolCalls: mode === 'tool' ? [{ id: 't', name: 'unwanted', args: {} }] : [],
      }
    }
    const { messages, update } = await buildHistory({ ...opts, maxMessages: 4, previous })
    assert.equal(update, undefined)
    assert.match(messages[0]!.content, /旧摘要/)
    assert.match(messages[0]!.content, /待摘要摘录/)
    assert.doesNotMatch(messages[0]!.content, /不完整/)
    assert.equal(messages.at(-1)!.content, '聊天11')
  }
})

test('a large backlog is processed one batch per request and cancellation propagates', async () => {
  const opts = options(Array.from({ length: 60 }, (_, i) => message(i, '旧'.repeat(220))))
  const result = await buildHistory(opts)
  assert.equal(opts.requests.length, 1)
  assert.ok(result.update)
  assert.ok(JSON.parse(opts.requests[0]!.messages[1]!.content).messages.length < 6)
  assert.match(result.messages[0]!.content, /待摘要摘录/)
  const abort = new AbortController()
  opts.provider.stream = async function* () {
    abort.abort()
    yield { type: 'text', text: '取消' }
  }
  await assert.rejects(buildHistory({ ...opts, model: { ...opts.model, signal: abort.signal } }), /abort/i)
})

test('daemon keeps session boundaries, usage, replay and deletion across snapshot compaction', async () => {
  const home = mkdtempSync(join(tmpdir(), 'telos-history-'))
  const saved = { ...config }
  Object.assign(config, { home, workspace: home, historyTokens: 1024, historyMessages: Infinity })
  try {
    const { provider, requests } = mock()
    const store = new EventStore()
    const engine = new Engine(store, provider)
    engine.init()
    const main = engine.ensureMainSession().id
    const side = engine.createSession('旁聊').id
    store.append('message.upsert', message(90, '旁聊私密', side), side)
    store.append('message.upsert', { ...message(91, '工具过程', main), intermediate: true }, main)
    for (let i = 0; i < 8; i++) store.append('message.upsert', message(i, '旧'.repeat(145), main), main)
    engine.postUserMessage(main, '继续项目')
    for (let i = 0; i < 100 && engine.isBusy(main); i++) await new Promise(r => setTimeout(r, 10))
    assert.equal(engine.isBusy(main), false)
    assert.equal(requests.length, 2)
    assert.doesNotMatch(JSON.stringify(requests.map(r => r.messages)), /旁聊私密|工具过程/)
    assert.match(requests[1]!.messages[1]!.content, /滚动摘要/)
    const run = Object.values(engine.state.runs)[0]!
    assert.equal(run.tokenIn, 20)
    assert.equal(run.tokenOut, 8)
    assert.equal(engine.state.summaries[main]!.text, '保留项目决定')
    assert.equal(engine.state.summaries[side], undefined)
    assert.equal(Object.values(engine.state.messages).some(m => m.text === '保留项目决定'), false)
    assert.equal(new EventStore().state.summaries[main]!.text, '保留项目决定')
    store.compactIfNeeded(1)
    const restarted = new Engine(new EventStore(), provider)
    restarted.init()
    assert.deepEqual(restarted.state.summaries, engine.state.summaries)
    restarted.postUserMessage(main, '接着说')
    for (let i = 0; i < 100 && restarted.isBusy(main); i++) await new Promise(r => setTimeout(r, 10))
    assert.equal(requests.length, 3)
    assert.match(requests[2]!.messages[1]!.content, /保留项目决定/)
    restarted.deleteSession(main)
    assert.deepEqual(new EventStore().state.summaries, {})
  } finally {
    Object.assign(config, saved)
    rmSync(home, { recursive: true, force: true })
  }
})

test('history summarization usage above the former run limit does not prevent a reply', async () => {
  const home = mkdtempSync(join(tmpdir(), 'telos-history-unlimited-'))
  const saved = { ...config }
  Object.assign(config, { home, workspace: home, historyTokens: 1024, historyMessages: Infinity })
  try {
    const { provider, requests } = mock()
    provider.stream = async function* (req) {
      requests.push(req)
      yield { type: 'text', text: req.tools.length ? '正常回复' : '保留项目决定' }
      yield { type: 'done', toolCalls: [], usage: req.tools.length ? { in: 10, out: 4 } : { in: 160_001, out: 4 } }
    }
    const store = new EventStore()
    const engine = new Engine(store, provider)
    engine.init()
    const main = engine.ensureMainSession().id
    for (let i = 0; i < 8; i++) store.append('message.upsert', message(i, '旧'.repeat(145), main), main)
    engine.postUserMessage(main, '继续项目')
    for (let i = 0; i < 100 && engine.isBusy(main); i++) await new Promise(r => setTimeout(r, 10))
    assert.equal(engine.isBusy(main), false)
    assert.equal(requests.length, 2)
    const run = Object.values(engine.state.runs)[0]!
    assert.equal(run.status, 'completed')
    assert.equal(run.tokenIn, 160_011)
    assert.equal(run.tokenOut, 8)
    assert.equal(engine.state.summaries[main]!.text, '保留项目决定')
  } finally {
    Object.assign(config, saved)
    rmSync(home, { recursive: true, force: true })
  }
})

test('manual and tool branches freeze recent context without importing other sessions', async () => {
  const home = mkdtempSync(join(tmpdir(), 'telos-branch-'))
  const saved = { ...config }
  Object.assign(config, { home, workspace: home })
  try {
    const { provider, requests } = mock()
    const store = new EventStore()
    const engine = new Engine(store, provider)
    engine.init()
    const main = engine.ensureMainSession().id
    store.append('message.upsert', message(2, '主题甲', main), main)
    store.append('message.upsert', { ...message(3, '过程', main), intermediate: true }, main)
    const manual = engine.createSession('手动', main)
    const auto = engine.createSideChat({ title: '自动' }, main)
    assert.equal(manual.branchContext, 'user: 主题甲')
    assert.equal(auto.branchContext, manual.branchContext)
    assert.equal(engine.createSession('空白').branchContext, undefined)
    store.append('message.upsert', message(4, '后来消息', main), main)
    engine.postUserMessage(auto.id, '继续')
    for (let i = 0; i < 100 && engine.isBusy(auto.id); i++) await new Promise(r => setTimeout(r, 10))
    const prompt = JSON.stringify(requests.map(r => r.messages))
    assert.match(prompt, /主题甲/)
    assert.doesNotMatch(prompt, /后来消息/)
    assert.equal(new EventStore().state.sessions[auto.id]?.branchContext, auto.branchContext)
  } finally {
    Object.assign(config, saved)
    rmSync(home, { recursive: true, force: true })
  }
})
