import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Provider, StreamEvent } from '../src/daemon/provider'
import policy from '../src/shared/followups.cjs'

const home = mkdtempSync(join(tmpdir(), 'telos-followups-'))
process.env.TELOS_HOME = home
process.env.TELOS_WORKSPACE = join(home, 'work')
const { config } = await import('../src/daemon/config')
const { Engine } = await import('../src/daemon/engine')
const { createServer } = await import('../src/daemon/server')
const { EventStore } = await import('../src/daemon/store')
test.beforeEach(() => {
  config.home = mkdtempSync(join(home, 'case-'))
})
test.after(() => rmSync(home, { recursive: true, force: true }))

const hour = 3600000
const now = Date.parse('2026-12-24T02:00:00Z')
const args = { action: 'track', topic: '试用新版', known: '昨天刚装好', missing: '是否还会闪烁', hours: 3 }
function fixture(): Parameters<typeof policy.decide>[0] {
  return {
    mode: 'natural', zone: 'Asia/Shanghai', sessionId: 's', now, busy: false, receipts: {},
    messages: [{ role: 'assistant', id: 'a', seq: 1, agent: 'dispatcher', runId: null, sessionId: 's', text: '装好了', createdAt: now - hour }],
    tasks: [], tools: [{ callId: 't', name: 'follow_up', args, status: 'ok', seq: 2, startedAt: now - 4 * hour, runId: 'r', sessionId: 's' }],
  }
}

test('quiet hours, mode, busy, latest turn, timing, failed calls and close suppress review', () => {
  const f = fixture()
  assert.equal(policy.decide(f)?.candidate.topic, args.topic)
  for (const change of [{ busy: true }, { mode: 'off' }, { mode: 'quiet' }, { zone: 'UTC' }, { sessionId: 'other' }]) {
    assert.equal(policy.decide({ ...f, ...change }), null)
  }
  for (const change of [{ startedAt: now }, { status: 'error' as const }, { sessionId: 'side' }]) {
    assert.equal(policy.decide({ ...f, tools: [{ ...f.tools[0]!, ...change }] }), null)
  }
  f.messages[0]!.createdAt = now - 14 * 60000
  assert.equal(policy.decide(f), null)
  f.messages[0]!.createdAt = now - hour
  f.messages[0]!.role = 'user'
  assert.equal(policy.decide(f), null)
  f.tools.push({ ...f.tools[0]!, args: { action: 'close', topic: args.topic }, seq: 3 })
  assert.deepEqual(policy.items(f), [])
})

test('new facts replace the old topic, and completed or removed tasks never prompt', () => {
  const f = fixture()
  f.tools.push({ ...f.tools[0]!, args: { ...args, known: '已试用', taskId: 'x' }, seq: 4 })
  assert.equal(policy.items(f).length, 0)
  f.tasks.push({ id: 'x', title: '实际测试', sessionId: 's', objective: '核实', phase: 'running', parentId: null,
    resourceId: null, runId: null, blockerCode: null, blockerNote: null, createdAt: now, updatedAt: now, revision: 1 })
  assert.equal(policy.items(f).length, 1)
  assert.equal(policy.items(f)[0]?.known, '已试用')
  f.tasks[0]!.phase = 'completed'
  assert.deepEqual(policy.items(f), [])
})

test('same question never repeats, active mode also requires a reply and six hours', () => {
  const f = fixture()
  const id = policy.decide(f)!.candidate.id
  const first = f.messages[0]!
  f.messages.push({ ...first, id: 'follow-' + id, createdAt: now - 7 * hour })
  f.tools.push({ ...f.tools[0]!, callId: 'next', args: { ...args, topic: '第二件事' } })
  assert.equal(policy.decide(f), null)
  f.mode = 'active'
  assert.equal(policy.decide(f), null)
  f.messages.push({ ...first, id: 'b', role: 'user', createdAt: now - 2 * hour })
  assert.equal(policy.decide(f)?.candidate.topic, '第二件事')
  f.messages[1]!.createdAt = now - 4 * hour
  assert.equal(policy.decide(f), null)
})

test('local evidence is selected, private details and untrusted output are suppressed', () => {
  const f = fixture()
  const plan = policy.decide(f)!
  const text = policy.context(plan, '试用新版后闪烁消失\n试用新版的密码 12345\n不相干的内容', '晚间不要打扰', f)
  assert.ok(text.includes('消失'))
  const lookup = JSON.stringify({ action: 'lookup', query: '新版' })
  const evidence = policy.lookup(lookup, plan, f, '新版已稳定\n新版密码 12345')
  assert.ok(evidence?.includes('已稳定'))
  assert.ok(!evidence?.includes('12345'))
  assert.equal(policy.lookup('{"action":"lookup","query":"无关主题"}', plan, f, ''), null)
  assert.equal(policy.parse(lookup, plan, now).question, undefined)
  assert.doesNotMatch(text, /12345|不相干/)
  for (const question of ['发一下验证码？', 'a？b？', '打开 https://example.org？', '空话']) {
    assert.equal(policy.parse(JSON.stringify({ action: 'ask', question }), plan, now).question, undefined)
  }
  assert.equal(policy.parse('not json', plan, now).next, now + 6 * hour)
  assert.ok(policy.parse('{"action":"close"}', plan, now).closed)
  assert.equal(policy.parse('{"action":"wait","hours":12}', plan, now).next, now + 12 * hour)
})

test('host review posts one assistant message, survives restart, respects settings and cancels stale proposals', async () => {
  let calls = 0
  let intercept = () => {}
  const provider: Provider = {
    name: 'test', model: 'test', resolve: () => null,
    async *stream(req): AsyncGenerator<StreamEvent> {
      assert.equal(req.tools.length, 0)
      calls++
      intercept()
      yield { type: 'text', text: '{"action":"ask","question":"试用新版之后，收消息还会闪烁吗？"}' }
      yield { type: 'done', usage: { in: 70, out: 20 }, toolCalls: [] }
    },
  }
  const store = new EventStore()
  const engine = new Engine(store, provider)
  engine.init()
  const main = engine.ensureMainSession()
  const f = fixture()
  store.append('message.upsert', { ...f.messages[0], sessionId: main.id }, main.id)
  store.append('tool.finished', { ...f.tools[0], sessionId: main.id }, main.id)
  const app = await createServer(engine)
  try {
    const update = (payload: object) => app.inject({ method: 'POST', url: '/api/settings/follow-ups', payload })
    assert.equal((await update({ mode: 'bad' })).statusCode, 400)
    assert.equal((await update({ zone: 'Asia/Shanghai', mode: 'off' })).json().mode, 'off')
    await engine.followUps.tick(() => now)
    assert.equal(calls, 0)
    await update({ mode: 'natural' })
    intercept = () => { engine.followUps.configure({ mode: 'off' }) }
    await engine.followUps.tick(() => now)
    assert.equal(calls, 1)
    assert.equal(Object.keys(engine.state.messages).length, 1)
    await update({ mode: 'natural' })
    intercept = () => {}
    await Promise.all([engine.followUps.tick(() => now + hour), engine.followUps.tick(() => now + hour)])
    const sent = Object.values(engine.state.messages).filter(m => m.id.startsWith('follow-'))
    assert.equal(sent.length, 1)
    assert.equal(sent[0]!.role, 'assistant')
    assert.equal(sent[0]!.runId, null)
    assert.equal(calls, 2)
    const restart = new Engine(provider)
    restart.init()
    await restart.followUps.tick(() => now + 48 * hour)
    assert.equal(calls, 2)
  } finally { await app.close() }
})

test('real dispatcher tool track → timed ask → user answer closes topic, without a fake user turn', async () => {
  const seen: string[] = []
  const provider: Provider = {
    name: 'mock', model: 'test', resolve: () => null,
    async *stream(req): AsyncGenerator<StreamEvent> {
      const usage = { in: 60, out: 8 }
      if (req.kind === 'worker') {
        if (!seen.includes('lookup')) {
          seen.push('lookup')
          yield { type: 'text', text: '{"action":"lookup","query":"新装版本"}' }
          yield { type: 'done', usage, toolCalls: [] }
          return
        }
        assert.ok(req.messages.at(-1)?.content.includes('已完成本地资料查询'))
        seen.push('ask')
        yield { type: 'text', text: '{"action":"ask","question":"新装的版本收发消息还会闪烁吗？"}' }
        yield { type: 'done', usage, toolCalls: [] }
        return
      }
      const last = req.messages.at(-1)!
      if (last.role === 'tool') {
        yield { type: 'text', text: '好。' }
        yield { type: 'done', usage, toolCalls: [] }
        return
      }
      if (!req.tools.some(t => t.name === 'follow_up')) throw new Error('no follow_up')
      const closing = last.content.includes('已解决')
      if (closing && !req.messages[0]?.content.includes('等待答复')) throw new Error('missing prompt')
      seen.push(closing ? 'close' : 'track')
      yield { type: 'done', usage, toolCalls: [{ name: 'follow_up', id: 'test-' + seen.length,
        args: { ...args, topic: '新装版本的反馈', action: closing ? 'close' : 'track' } }] }
    },
  }
  const engine = new Engine(provider)
  engine.init()
  const session = engine.ensureMainSession()
  const chat = async (text: string) => {
    engine.postUserMessage(session.id, text)
    for (let i = 0; i < 200 && engine.isBusy(session.id); i++) await new Promise(r => setTimeout(r, 10))
    assert.equal(engine.isBusy(session.id), false)
  }
  engine.followUps.configure({ mode: 'natural', zone: 'Asia/Shanghai' })
  await chat('我准备明天试一下新装的版本。')
  const item = engine.followUps.status().items.find(i => i.topic === '新装版本的反馈')
  assert.ok(item)
  // Use tomorrow in Asia/Shanghai even before 08:00 local time (still yesterday in UTC).
  const tomorrow = Date.now() + 8 * hour + 86400000
  const clock = Math.floor(tomorrow / 86400000) * 86400000 + 2 * hour
  await engine.followUps.tick(() => clock)
  assert.equal(Object.values(engine.state.messages).filter(m => m.role === 'user').length, 1)
  assert.ok(engine.state.messages['follow-' + item.id])
  await chat('已解决，不用再问了')
  assert.ok(!engine.followUps.status().items.some(i => i.id === item.id))
  assert.deepEqual(seen, ['track','lookup','ask','close'])
})

test('blocked human decisions receive quiet-mode priority, with no checks after dismissal', () => {
  const f = fixture()
  f.mode = 'quiet'
  f.tasks.push({ id: 'task', title: '选择店铺', sessionId: 's', objective: '收货地址区域', phase: 'blocked',
    parentId: null, resourceId: null, runId: null, blockerCode: 'needs_human', blockerNote: '缺少地区',
    createdAt: now - 7 * hour, updatedAt: now - 5 * hour, revision: 2 })
  assert.equal(policy.decide(f)?.candidate.topic, '选择店铺')
  f.receipts['t-task-2'] = { closed: true }
  assert.equal(policy.decide(f), null)
  f.tasks[0]!.phase = 'completed'
  assert.ok(!policy.items(f).some(i => i.topic === '选择店铺'))
})

