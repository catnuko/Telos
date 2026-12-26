import { createPrivateKey, createHash, sign } from 'node:crypto'
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs'
import { connect } from 'node:http2'
import type { FastifyInstance } from 'fastify'
import type { Approval, HarnessEvent, Message, Run } from '../shared/protocol'
import { config, dataFile } from './config'
import { clientKeyFromRequest } from './clients'
import { grantCanReceivePush } from './auth'
import { sealSecret, unsealSecret } from './vault'
import type { Engine } from './engine'
import { computeNextRun } from './scheduler'
import { sendWeb, webPushKey, webToken } from './web-push'

type Kind = 'main' | 'side' | 'reports' | 'failures' | 'approvals'
type Prefs = Record<Kind | 'enabled' | 'badge' | 'sound' | 'preview' | 'quiet', boolean> & {
  start: number; end: number; muted: string[]; due: string[]
}
interface Registration {
  preferences: Prefs
  zone: string
  environment: 'sandbox' | 'production' | 'web'
  topic: string
  read: Record<string, number>
  token?: string
}
interface Device extends Omit<Registration, 'read'> {
  grant: string
  expires: number
  problem?: string
}
interface Job {
  key: string
  device: string
  kind: Kind
  session: string
  message?: string
  approval?: string
  until: number
  attempts: number
  next: number
}
interface Journal {
  clients: Record<string, Device>
  read: Record<string, number>
  jobs: Job[]
  seen: string[]
}
const labels: Record<Kind, string> = {
  main: '主聊有新回复', side: '旁聊有新回复', reports: '定时任务已完成',
  failures: '定时任务执行失败，请查看详情', approvals: '有一项操作需要你审批',
}

function apnsConfig(environment: string) {
  const prefix = environment === 'production' ? 'TELOS_APNS_PRODUCTION_' : 'TELOS_APNS_SANDBOX_'
  const team = process.env.TELOS_APNS_TEAM_ID
  const topic = process.env.TELOS_APNS_TOPIC
  const kid = process.env[prefix + 'KEY_ID']
  const file = process.env[prefix + 'KEY_FILE']
  return team && kid && file && topic && existsSync(file) ? { team, kid, file, topic } : null
}

const bearerCache = new Map<string, { token: string; at: number }>()
function bearer(c: NonNullable<ReturnType<typeof apnsConfig>>) {
  const now = Math.floor(Date.now() / 1000)
  const key = [c.team, c.kid, c.file].join('|')
  const saved = bearerCache.get(key)
  if (saved && now - saved.at < 2700) return saved.token
  const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')
  const input = enc({ alg: 'ES256', kid: c.kid }) + '.' + enc({ iss: c.team, iat: now })
  const signature = sign('sha256', Buffer.from(input), {
    key: createPrivateKey(readFileSync(c.file)), dsaEncoding: 'ieee-p1363',
  })
  const token = input + '.' + signature.toString('base64url')
  bearerCache.set(key, { token, at: now })
  return token
}

async function deliver(device: Device, job: Job, body: object): Promise<number> {
  if (device.environment === 'web') {
    return device.token ? sendWeb(device.token, device.topic, job.key, job.until, body) : 410
  }
  const c = apnsConfig(device.environment)
  if (!c || device.topic !== c.topic || !device.token) return 403
  const token = unsealSecret(device.token)
  const auth = bearer(c)
  const url = device.environment === 'production' ? 'https://api.push.apple.com' : 'https://api.sandbox.push.apple.com'
  return new Promise(resolve => {
    const session = connect(url)
    const finish = (status: number) => {
      clearTimeout(timeout)
      session.destroy()
      resolve(status)
    }
    const timeout = setTimeout(() => finish(504), 10000)
    session.on('error', () => finish(503))
    const req = session.request({
      ':method': 'POST', ':path': '/3/device/' + token,
      authorization: 'bearer ' + auth, 'apns-topic': c.topic, 'apns-push-type': 'alert',
      'apns-expiration': String(Math.floor(job.until / 1000)),
      'apns-collapse-id': createHash('sha256').update(job.key).digest('hex'),
    })
    req.on('error', () => finish(503))
    let status = 503
    let answer = ''
    req.on('response', headers => { status = Number(headers[':status']) })
    req.setEncoding('utf8')
    req.on('data', chunk => { answer += chunk })
    req.on('end', () => finish(status === 400 && /BadDeviceToken|DeviceTokenNotForTopic/.test(answer) ? 410 : status))
    req.end(JSON.stringify(body))
  })
}

export function silentNow(p: Prefs, zone: string, now = new Date()) {
  const h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' }).format(now))
  return p.quiet && (p.start < p.end ? h >= p.start && h < p.end : h >= p.start || h < p.end)
}

export function validRegistration(value: unknown): value is Registration {
  const r = value as Registration
  const p = r?.preferences
  if (!p || !['sandbox', 'production'].includes(r.environment) || typeof r.topic !== 'string' ||
      !/^[a-zA-Z0-9.-]{3,160}$/.test(r.topic) || typeof r.zone !== 'string' ||
      (r.token != null && (typeof r.token !== 'string' || !/^[a-f0-9]{32,256}$/i.test(r.token)))) return false
  try { silentNow(p, r.zone) } catch { return false }
  return ['enabled','badge','sound','preview','quiet',...Object.keys(labels)].every(k => typeof p[k as Kind] === 'boolean') &&
    [p.start,p.end].every(n => Number.isInteger(n) && n >= 0 && n < 24) &&
    [p.muted,p.due].every(a => Array.isArray(a) && a.length <= 1024 && a.every(s => typeof s === 'string')) &&
    !!r.read && typeof r.read === 'object' && !Array.isArray(r.read)
}

export class NotificationHub {
  private journal: Journal = { clients: {}, read: {}, jobs: [], seen: [] }
  private file = dataFile('notifications.json')
  private off: () => void
  private timer?: NodeJS.Timeout
  private sending = false
  private stopped = false

  constructor(private engine: Engine, private node: () => string, private send = deliver) {
    if (existsSync(this.file)) {
      try { this.journal = JSON.parse(readFileSync(this.file, 'utf8')) as Journal }
      catch { console.warn('通知记录无法读取，等待设备重新登记') }
    }
    this.off = engine.subscribe(ev => this.receive(ev))
    this.wake()
  }

  private persist() {
    const tmp = this.file + '.tmp'
    writeFileSync(tmp, JSON.stringify(this.journal), { mode: 0o600 })
    renameSync(tmp, this.file)
  }

  close() { this.stopped = true; this.off(); clearTimeout(this.timer) }

  webStatus(id: string) {
    const d = this.journal.clients['web:' + id]
    return { publicKey: webPushKey(), registered: !!d && d.expires > Date.now(), problem: d?.problem }
  }

  private readonly lastTest = new Map<string, number>()

  async testWeb(id: string) {
    const device = 'web:' + id
    const d = this.journal.clients[device]
    const now = Date.now()
    if (!d || !d.token || d.expires <= now || !grantCanReceivePush(d.grant, config.accessToken)) return 410
    if (now - (this.lastTest.get(id) ?? 0) < 15000) return 429
    this.lastTest.set(id, now)
    const status = await sendWeb(d.token, d.topic, 'test', now + 60000, {
      aps: { alert: { title: 'Telos', body: '网页推送已连通' }, sound: 'default' },
    })
    if (status === 410 && d === this.journal.clients[device]) this.revoke(device)
    return status
  }

  revokeClient(id: string) {
    this.revoke('web:' + id)
    this.revoke(id)
  }

  revoke(id: string) {
    if (!this.journal.clients[id]) return
    delete this.journal.clients[id]
    this.journal.jobs = this.journal.jobs.filter(j => j.device !== id)
    this.persist()
  }

  register(id: string, grant: string, r: Registration) {
    const { token, preferences, zone, topic, environment } = r
    const c = apnsConfig(environment)
    const configured = environment === 'web' || c?.topic === topic
    const old = this.journal.clients[id]
    if (preferences.enabled && configured && token) {
      for (const [other, d] of Object.entries(this.journal.clients)) {
        if (other === id || !d.token) continue
        try { if (unsealSecret(d.token) === token) this.revoke(other) } catch { this.revoke(other) }
      }
      this.journal.clients[id] = {
        grant, preferences, zone, topic, environment, token: sealSecret(token),
        expires: Date.now() + 30 * 86400000, problem: old?.problem,
      }
    } else this.revoke(id)
    this.markRead(r.read)
    this.persist()
    const upcoming: Record<string, number[]> = {}
    for (const sc of this.engine.listSchedules()) {
      if (!sc.enabled || !preferences.due.includes(sc.id)) continue
      const dates: number[] = []
      let at = sc.nextRunAt
      while (at && dates.length < 16) {
        if (at > Date.now()) dates.push(at)
        at = computeNextRun(sc.cron, Math.max(at, Date.now()))
      }
      upcoming[sc.id] = dates
    }
    return { read: this.journal.read, zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      configured, registered: !!this.journal.clients[id], upcoming, problem: this.journal.clients[id]?.problem }
  }

  markRead(read: Record<string, number>) {
    const delta: Record<string, number> = {}
    for (const [session, seq] of Object.entries(read)) {
      if (!Object.hasOwn(this.engine.state.sessions, session) || !Number.isSafeInteger(seq) || seq > this.engine.state.seq) continue
      if (seq > (this.journal.read[session] ?? 0)) delta[session] = this.journal.read[session] = seq
    }
    if (Object.keys(delta).length) {
      this.persist()
      this.engine.broadcastRead(delta)
    }
  }

  private receive(ev: HarnessEvent) {
    if (ev.type === 'session.removed') {
      const { id } = ev.payload as { id: string }
      delete this.journal.read[id]
      this.journal.jobs = this.journal.jobs.filter(j => j.session !== id)
      this.persist()
      return
    }
    if (!Object.keys(this.journal.clients).length) return
    if (ev.type === 'approval.requested') {
      const a = ev.payload as Approval
      this.enqueue({ kind: 'approvals', key: 'a:' + a.id, session: a.sessionId, approval: a.id })
    } else if (ev.type === 'run.finished') {
      const run = ev.payload as Run
      if (run.agent !== 'dispatcher' || run.status !== 'completed' || run.scheduleId) return
      const m = Object.values(this.engine.state.messages)
        .filter(m => m.runId === run.id && m.role === 'assistant' && !m.intermediate && m.text.trim())
        .sort((a, b) => b.seq - a.seq)[0]
      if (m) this.reply(m)
    } else if (ev.type === 'message.upsert') {
      const m = ev.payload as Message
      if (m.role !== 'assistant' || m.agent !== 'dispatcher' || m.intermediate || !m.text.trim()) return
      if (m.scheduleId) {
        const failed = this.engine.state.schedules[m.scheduleId]?.lastStatus === 'error' ||
          (!!m.runId && this.engine.state.runs[m.runId]?.status === 'failed')
        this.enqueue({ kind: failed ? 'failures' : 'reports', key: 'r:' + (m.runId ?? m.id), session: m.sessionId, message: m.id })
      } else if (!m.runId || this.engine.state.runs[m.runId]?.status === 'completed') this.reply(m)
    }
  }

  private reply(m: Message) {
    const main = Object.values(this.engine.state.sessions).sort((a,b) => a.createdAt - b.createdAt)[0]
    this.enqueue({ kind: main?.id === m.sessionId ? 'main' : 'side', session: m.sessionId, key: 'm:' + m.id, message: m.id })
  }

  private enqueue(event: Pick<Job,'kind'|'session'|'key'|'message'|'approval'>) {
    if (this.journal.seen.includes(event.key)) return
    this.journal.seen = [...this.journal.seen.slice(-2047), event.key]
    const now = Date.now()
    for (const [device, d] of Object.entries(this.journal.clients)) {
      if (!d.preferences[event.kind] || d.preferences.muted.includes(event.session) && event.kind === 'side') continue
      this.journal.jobs.push({ ...event, device, attempts: 0, next: now + 1500, until: now + 3600000 })
    }
    this.persist()
    this.wake()
  }

  private wake() {
    clearTimeout(this.timer)
    if (!this.journal.jobs.length || this.stopped || this.sending) return
    const next = this.journal.jobs.reduce((n, j) => Math.min(n, j.next), Infinity)
    this.timer = setTimeout(() => {
      void this.drain().catch(() => console.warn('通知队列暂时无法写入'))
    }, Math.max(0, next - Date.now()))
    this.timer.unref()
  }

  async drain(now = Date.now()) {
    if (this.sending || this.stopped) return
    this.sending = true
    try {
      for (const job of [...this.journal.jobs]) {
        if (this.stopped || job.next > now) continue
        const d = this.journal.clients[job.device]
        if (!d || d.expires < now || !grantCanReceivePush(d.grant, config.accessToken)) {
          this.revoke(job.device)
          this.journal.jobs = this.journal.jobs.filter(j => j !== job)
          continue
        }
        const state = this.engine.state
        const p = d.preferences
        const message = job.message ? state.messages[job.message] : undefined
        const needed = job.approval ? state.approvals[job.approval]?.status === 'pending'
          : message && message.seq > (this.journal.read[job.session] ?? 0)
        if (needed && p[job.kind] && job.until > now && !(job.kind === 'side' && p.muted.includes(job.session))) {
          const badge = Object.values(state.messages).filter(m => m.role === 'assistant' && !m.intermediate &&
            m.text.trim() && m.seq > (this.journal.read[m.sessionId] ?? 0)).length +
            Object.values(state.approvals).filter(a => a.status === 'pending').length
          const body = p.preview && message && job.kind !== 'failures'
            ? Array.from(message.text).slice(0, 100).join('') : labels[job.kind]
          const payload = {
            aps: { alert: { title: 'Telos', body }, 'thread-id': job.session,
              ...(p.badge ? { badge } : {}), ...(p.sound && !silentNow(p, d.zone) ? { sound: 'default' } : {}) },
            node: this.node(), kind: job.kind, session: job.session, message: job.message, approval: job.approval,
          }
          const status = await this.send(d, job, payload).catch(() => 503)
          if (status === 410) { if (this.journal.clients[job.device] === d) this.revoke(job.device) }
          else if (status === 200) d.problem = undefined
          else {
            d.problem = '推送提交失败 (' + status + ')'
            if ((status === 429 || status >= 500) && ++job.attempts < 5) {
              job.next = now + 5000 * 3 ** (job.attempts - 1)
              continue
            }
          }
        }
        this.journal.jobs = this.journal.jobs.filter(j => j !== job)
      }
      this.persist()
    } finally {
      this.sending = false
      this.wake()
    }
  }
}

export function installNotifications(app: FastifyInstance, engine: Engine, node: () => string) {
  const hub = new NotificationHub(engine, node)
  app.addHook('onClose', async () => hub.close())
  const web = '/api/notifications/web'
  app.get(web, async (req, reply) => {
    const { grantId, id } = clientKeyFromRequest(req)
    if (!grantId) return reply.code(403).send({ error: '请在此网页扫码配对或使用访问口令登录后再开启通知。' })
    return hub.webStatus(id)
  })
  app.post(web, { bodyLimit: 8192 }, async (req, reply) => {
    const { grantId, id } = clientKeyFromRequest(req)
    if (!grantId) return reply.code(403).send({ error: '请先验证设备配对' })
    const { subscription, zone, publicKey } = (req.body ?? {}) as { subscription?: unknown; zone?: string; publicKey?: string }
    const origin = req.headers.origin
    const token = webToken(subscription, origin)
    if (!token || !origin || publicKey !== webPushKey() || typeof zone !== 'string') {
      return reply.code(400).send({ error: '无法登记此订阅，请通过 HTTPS 使用 Safari、Chrome 或 Firefox 重试。' })
    }
    try { new Intl.DateTimeFormat('en', { timeZone: zone }) }
    catch { return reply.code(400).send({ error: '时区无效' }) }
    hub.register('web:' + id, grantId, {
      token, zone, topic: origin, environment: 'web', read: {},
      preferences: { enabled: true, main: true, side: true, reports: true, failures: true,
        approvals: true, sound: true, badge: false, preview: false, quiet: false,
        start: 22, end: 8, muted: [], due: [] },
    })
    return hub.webStatus(id)
  })
  app.post(web + '/test', async (req, reply) => {
    const { grantId, id } = clientKeyFromRequest(req)
    if (!grantId) return reply.code(403).send({ error: '请先验证设备配对' })
    const status = await hub.testWeb(id)
    if (status === 200) return { ok: true }
    if (status === 410) return reply.code(410).send({ error: '订阅已失效，请重新开启。' })
    if (status === 429) return reply.code(429).send({ error: '请稍后再测试。' })
    return reply.code(502).send({ error: '推送服务未接受测试，请检查主机网络和订阅。' })
  })
  app.delete(web, async (req, reply) => {
    const { grantId, id } = clientKeyFromRequest(req)
    if (!grantId) return reply.code(403).send({ error: '请先验证设备配对' })
    hub.revoke('web:' + id)
    return reply.code(204).send()
  })
  app.post('/api/notifications', { bodyLimit: 256 * 1024 }, async (req, reply) => {
    const { grantId, id } = clientKeyFromRequest(req)
    if (!grantId) return reply.code(403).send({ error: '请先验证设备配对' })
    if (!validRegistration(req.body)) return reply.code(400).send({ error: '通知配置无效' })
    return hub.register(id, grantId, req.body)
  })
  app.post('/api/notifications/read', async (req, reply) => {
    const { messageId } = (req.body ?? {}) as { messageId?: string }
    if (typeof messageId !== 'string' || !Object.hasOwn(engine.state.messages, messageId)) {
      return reply.code(404).send({ error: '消息不存在' })
    }
    const m = engine.state.messages[messageId]!
    if (m.role === 'assistant' && !m.intermediate && m.text.trim()) hub.markRead({ [m.sessionId]: m.seq })
    return { ok: true }
  })
  app.delete('/api/notifications', async (req, reply) => {
    const { grantId, id } = clientKeyFromRequest(req)
    if (!grantId) return reply.code(403).send({ error: '请先验证设备配对' })
    hub.revoke(id)
    return reply.code(204).send()
  })
  return hub
}
