import { spawnSync } from 'node:child_process'
import { createECDH, randomBytes } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { webPushKey, webToken } from '../src/daemon/web-push'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { config } from '../src/daemon/config'
import { issueDeviceSessionCookie, revokeSessionGrant } from '../src/daemon/auth'
import { Engine } from '../src/daemon/engine'
import { EventStore } from '../src/daemon/store'
import { NotificationHub, silentNow, validRegistration } from '../src/daemon/notifications'
import { createServer } from '../src/daemon/server'
import { SchedulerLoop } from '../src/daemon/scheduler'
import { getOrCreateRelayIdentity } from '../src/daemon/tunnel'
import type { Message } from '../src/shared/protocol'

const root = mkdtempSync(join(tmpdir(), 'telos-notices-'))
const mockFile = join(root, 'mock')
writeFileSync(mockFile, 'no real signing key')
process.env.TELOS_VAULT_KEY = 'isolated-notice-test'
process.env.TELOS_APNS_SANDBOX_KEY_FILE = mockFile
process.env.TELOS_APNS_SANDBOX_KEY_ID = 'test'
process.env.TELOS_APNS_TEAM_ID = 'test'
process.env.TELOS_APNS_TOPIC = 'test.telos'
Object.assign(config, { workspace: root, accessToken: 'test-only' })
test.beforeEach(() => { config.home = mkdtempSync(join(root, 'case-')) })
test.after(() => rmSync(root, { recursive: true, force: true }))

function registration() {
  return {
    topic: 'test.telos', environment: 'sandbox' as const, zone: 'Asia/Shanghai', token: '12'.repeat(32),
    preferences: {
      enabled: true, main: true, side: true, reports: true, failures: true, approvals: true,
      sound: true, badge: true, preview: false, quiet: false, start: 22, end: 8,
      muted: [] as string[], due: [] as string[],
    }, read: {} as Record<string, number>,
  }
}

function setup() {
  const store = new EventStore()
  const engine = new Engine(store)
  const session = engine.ensureMainSession().id
  const side = engine.createSession('side').id
  const { grantId, cookieHeader } = issueDeviceSessionCookie({ token: config.accessToken, secure: false })
  const sent: any[] = []
  let response = 200
  const open = () => new NotificationHub(engine, () => 'mockNode', async (_, __, body) => {
    sent.push(body)
    return response
  })
  const hub = open()
  const reg = registration()
  const register = () => hub.register('device', grantId, reg)
  register()
  function message(id: string, meta: Partial<Message> = {}) {
    const msg: Message = {
      id, sessionId: session, role: 'assistant', agent: 'dispatcher', runId: null, seq: store.state.seq + 1,
      text: 'PRIVATE', createdAt: Date.now(), ...meta,
    }
    store.append('message.upsert', msg, msg.sessionId)
    return msg
  }
  return { hub, reg, register, message, session, side, engine, store, grantId, sent, open, cookieHeader,
    fail: (status: number) => { response = status } }
}

test('notify once on final reply, no intermediate text or muted side chat, redact payload', async t => {
  const f = setup()
  t.after(() => f.hub.close())
  f.reg.preferences.muted = [f.side]
  f.register()
  f.message('m0', { intermediate: true })
  f.message('m1', { sessionId: f.side })
  f.message('m2', { runId: 'run' })
  f.store.append('run.finished', {id: 'run', status: 'completed', agent: 'dispatcher'})
  f.message('m2', { runId: 'run' })
  await f.hub.drain(Date.now() + 2500)
  assert.equal(f.sent.length, 1)
  assert.equal(f.sent[0].kind, 'main')
  assert.equal(f.sent[0].node, 'mockNode')
  assert.doesNotMatch(JSON.stringify(f.sent), /PRIVATE/)
  const journal = readFileSync(join(config.home, 'notifications.json'), 'utf8')
  assert.equal(journal.includes(f.reg.token), false)
  assert.equal(journal.includes('PRIVATE'), false)
})

test('read receipts, expired alerts and resolved approvals cancel queued deliveries', async t => {
  const f = setup()
  t.after(() => f.hub.close())
  f.reg.read[f.session] = f.message('read').seq
  assert.equal(f.register().read[f.session], f.reg.read[f.session])
  f.store.append('approval.requested', {id: 'a', status: 'pending', sessionId: f.session})
  f.store.append('approval.resolved', {id: 'a', status: 'approved', sessionId: f.session})
  await f.hub.drain(Date.now() + 3000)
  f.message('expired')
  await f.hub.drain(Date.now() + 3700000)
  assert.equal(f.sent.length, 0)
})

test('schedule outcome once per run, approval routing, sandbox service retry survives restart', async t => {
  const f = setup()
  t.after(() => f.hub.close())
  f.store.append('schedule.upsert', {id: 's', lastStatus: 'error'})
  f.message('failure', {scheduleId: 's', runId: 'fail'})
  f.message('repeat', {scheduleId: 's', runId: 'fail'})
  f.store.append('schedule.upsert', {id: 's', lastStatus: 'ok'})
  f.message('report', {scheduleId: 's', runId: 'success'})
  f.store.append('approval.requested', {id: 'a', status: 'pending', sessionId: f.session})
  f.fail(503)
  await f.hub.drain(Date.now() + 3000)
  assert.deepEqual(f.sent.map(p => p.kind), ['failures','reports','approvals'])
  f.hub.close()
  const reopened = f.open()
  t.after(() => reopened.close())
  f.fail(200)
  await reopened.drain(Date.now() + 16000)
  await reopened.drain(Date.now() + 30000)
  assert.equal(f.sent.length, 6)
  assert.equal(f.sent.at(-1).approval, 'a')
})

test('revoked grants and stale device tokens cannot receive further notifications', async t => {
  const f = setup()
  t.after(() => f.hub.close())
  f.message('invalid')
  f.fail(410)
  await f.hub.drain(Date.now() + 2500)
  f.message('ignored')
  await f.hub.drain(Date.now() + 3000)
  f.register()
  f.message('revoked')
  revokeSessionGrant(f.grantId)
  await f.hub.drain(Date.now() + 5000)
  assert.equal(f.sent.length, 1)
})

test('quiet hours respect device time zone and cross midnight', () => {
  const r = registration()
  r.preferences.quiet = true
  assert.equal(silentNow(r.preferences, r.zone, new Date('2026-06-01T15:00:00Z')), true)
  assert.equal(silentNow(r.preferences, r.zone, new Date('2026-06-02T00:00:00Z')), false)
  assert.ok(validRegistration(r))
  assert.ok(!validRegistration({ ...r, zone: 'wrong' }))
  assert.ok(!validRegistration({ ...r, token: 'invalid' }))
})

test('notification API requires pairing and mobile schedule retries are idempotent', async t => {
  const f = setup()
  f.hub.close()
  const app = await createServer(f.engine)
  t.after(() => app.close())
  const headers = { cookie: f.cookieHeader.split(';')[0]! }
  const post = { method: 'POST' as const, url: '/api/notifications', payload: registration() }
  assert.equal((await app.inject(post)).statusCode, 401)
  const id = 'sch-ios-12345678-1234-1234-1234-123456789012'
  const data = { id, name: 'daily', cron: '0 8 * * *', prompt: 'report', node: getOrCreateRelayIdentity().nodeId }
  for (let i = 0; i < 2; i++) {
    const reply = await app.inject({ method: 'POST', url: '/api/schedules/mobile', headers, payload: data })
    assert.equal(reply.json().id, id)
  }
  assert.equal(f.engine.listSchedules().length, 1)
  post.payload.preferences.due = [id]
  const response = await app.inject({ ...post, headers })
  assert.equal(response.statusCode, 200)
  assert.equal(response.json().upcoming[id].length, 16)
  assert.equal(response.json().registered, true)
  assert.equal((await app.inject({method:'DELETE', url: '/api/notifications', headers})).statusCode, 204)
})

test('sleep gaps are recorded and same-minute restarts never duplicate execution', () => {
  const now = new Date(2026, 11, 24, 9, 1)
  const fired: string[] = []
  const missed: string[] = []
  const loop = new SchedulerLoop(() => [
    { id: 'gap', cron: '0 9 * * *', enabled: true, nextRunAt: now.getTime() - 60000 },
    { id: 'done', cron: '* * * * *', enabled: true, lastRunAt: now.getTime() },
  ], id => fired.push(id), id => missed.push(id))
  loop.tick(now)
  assert.deepEqual(missed, ['gap'])
  assert.deepEqual(fired, [])
})

test('Web Push works without APNs configuration, binds to paired devices and protects subscription details', async t => {
  const f = setup()
  f.hub.revoke('device')
  f.hub.close()
  const app = await createServer(f.engine)
  t.after(() => app.close())
  const url = '/api/notifications/web'
  const origin = 'https://telos.example.org'
  const headers = { cookie: f.cookieHeader.split(';')[0]!, origin }
  const key = webPushKey()
  assert.equal(key, webPushKey())
  assert.equal((await app.inject({ method: 'GET', url })).statusCode, 401)
  const get = () => app.inject({ method: 'GET', url, headers })
  assert.equal((await get()).json().publicKey, key)
  const subscription = {
    endpoint: 'https://web.push.apple.com/example-subscription',
    keys: { p256dh: createECDH('prime256v1').generateKeys().toString('base64url'), auth: randomBytes(16).toString('base64url') },
  }
  assert.ok(webToken(subscription, origin))
  assert.equal(webToken(subscription, 'http://localhost'), null)
  for (const endpoint of ['https://example.com/foo','https://web.push.apple.com:123/test','https://user@web.push.apple.com/foo']) {
    assert.equal(webToken({ ...subscription, endpoint }, origin), null)
  }
  const payload = { subscription, zone: 'Asia/Shanghai', publicKey: key }
  const post = { method: 'POST' as const, url, headers, payload }
  assert.equal((await app.inject({ ...post, payload: { ...payload, publicKey: 'bad' } })).statusCode, 400)
  const saved = await app.inject(post)
  assert.equal(saved.statusCode, 200)
  assert.equal(saved.json().registered, true)
  assert.doesNotMatch(readFileSync(join(config.home, 'notifications.json'), 'utf8'), /example-subscription/)
  assert.equal((await app.inject({ method: 'DELETE', url, headers })).statusCode, 204)
  assert.equal((await get()).json().registered, false)
  await app.inject(post)
  await app.inject({ method: 'POST', url: '/api/auth/logout', headers })
  assert.equal(Object.keys(JSON.parse(readFileSync(join(config.home, 'notifications.json'), 'utf8')).clients).length, 0)
})

test('Web Push displays a visible, redacted notification and opens only a local conversation', async () => {
  const listeners: Record<string, (e: any) => void> = {}
  let shown: any
  let target = ''
  let work: Promise<unknown> | undefined
  const waitUntil = (p: Promise<unknown>) => { work = p }
  runInNewContext(readFileSync('public/telos-push.js', 'utf8'), { URL, self: {
    addEventListener: (type: string, fn: (e: any) => void) => { listeners[type] = fn },
    registration: { showNotification: async (_: string, opts: any) => { shown = opts } },
    clients: { matchAll: async () => [], openWindow: async (url: string) => { target = url } },
  } })
  listeners.push!({ data: { json: () => ({ session: 'a&b', message: 'm1', aps: { alert: { body: '主聊有新回复' } } }) }, waitUntil })
  await work
  assert.equal(shown.body, '主聊有新回复')
  assert.equal(shown.tag, 'm1')
  listeners.notificationclick!({ notification: { close() {}, data: shown.data }, waitUntil })
  await work
  assert.equal(target, '/#telosSession=a%26b')
  listeners.push!({ waitUntil })
  await work
  assert.equal(shown.body, '你有一条新通知')
})

test('iPhone local rules handle once, pause, daily, weekly, timezone and quiet hours', { skip: process.platform !== 'darwin' }, () => {
  const source = readFileSync('mobile/ios/Sources/Core/TelosNotices.swift', 'utf8')
  const rules = source.slice(source.indexOf('struct NoticePreferences:'), source.indexOf('struct ScheduleChange:'))
  const result = spawnSync('swift', ['-'], { encoding: 'utf8', timeout: 45000,
    input: 'import Foundation\n' + rules + `
let now = ISO8601DateFormatter().date(from: "2026-12-23T01:00:00Z")!
var rule = ReminderRule(title: "test", time: now, cadence: "once", zone: "Asia/Shanghai")
precondition(rule.next(after: now) == nil)
precondition(rule.next(after: now.addingTimeInterval(-60)) == now)
rule.cadence = "daily"
precondition(rule.next(after: now) == now.addingTimeInterval(86400))
precondition(rule.cron == "0 9 * * *")
rule.cadence = "weekly"
precondition(rule.next(after: now) == now.addingTimeInterval(7 * 86400))
precondition(rule.cron == "0 9 * * 3")
rule.enabled = false
precondition(rule.next(after: now) == nil)
var prefs = NoticePreferences()
prefs.quiet = true
for hour in [2, 8, 16, 22] {
    let t = Calendar.current.date(bySettingHour: hour, minute: 0, second: 0, of: now)!
    precondition(prefs.silent(t) == (hour < 8 || hour >= 22))
}
` })
  assert.equal(result.status, 0, result.stderr)
})
