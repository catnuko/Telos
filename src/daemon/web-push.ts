import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dataFile } from './config'
import { sealSecret, unsealSecret } from './vault'

type Keys = { publicKey: string; privateKey: string }
type Subscription = { endpoint: string; keys: { p256dh: string; auth: string } }
const push = createRequire(import.meta.url)('web-push') as {
  generateVAPIDKeys(): Keys
  sendNotification(sub: Subscription, body: string, options: {
    vapidDetails: Keys & { subject: string }; TTL: number; timeout: number; topic: string
  }): Promise<unknown>
}

function keys(): Keys {
  const file = dataFile('web-push.json')
  if (existsSync(file)) {
    const saved: Keys = JSON.parse(readFileSync(file, 'utf8'))
    return { publicKey: saved.publicKey, privateKey: unsealSecret(saved.privateKey) }
  }
  const pair = push.generateVAPIDKeys()
  writeFileSync(file, JSON.stringify({ publicKey: pair.publicKey, privateKey: sealSecret(pair.privateKey) }),
    { flag: 'wx', mode: 0o600 })
  return pair
}

export function webPushKey() { return keys().publicKey }

export function webToken(value: unknown, origin?: string): string | null {
  const sub = value as Subscription
  try {
    if (!origin || new URL(origin).origin !== origin || !origin.startsWith('https://')) return null
    if (typeof sub?.endpoint !== 'string' || sub.endpoint.length > 4096) return null
    const u = new URL(sub.endpoint)
    if (u.protocol !== 'https:' || u.port || u.username || u.password || u.hash || u.pathname === '/') return null
    if (!['web.push.apple.com','fcm.googleapis.com','updates.push.services.mozilla.com'].includes(u.hostname)) return null
    const { p256dh, auth } = sub.keys
    if (typeof p256dh !== 'string' || typeof auth !== 'string' || !/^[\w-]{87}$/.test(p256dh) ||
        !/^[\w-]{22}$/.test(auth) || Buffer.from(p256dh, 'base64url')[0] !== 4) return null
    return JSON.stringify({ endpoint: u.href, keys: { p256dh, auth } })
  } catch { return null }
}

export async function sendWeb(token: string, origin: string, key: string, until: number, body: object) {
  const sub: Subscription = JSON.parse(unsealSecret(token))
  if (!webToken(sub, origin)) return 410
  try {
    await push.sendNotification(sub, JSON.stringify(body), {
      vapidDetails: { ...keys(), subject: process.env.TELOS_WEB_PUSH_SUBJECT || origin },
      TTL: Math.max(1, Math.ceil((until - Date.now()) / 1000)), timeout: 10000,
      topic: createHash('sha256').update(key).digest('base64url').slice(0, 32),
    })
    return 200
  } catch (e) {
    const code = Number((e as { statusCode?: number }).statusCode) || 503
    return code === 404 ? 410 : code
  }
}
