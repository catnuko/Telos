import { createHash } from 'node:crypto'
import type { FastifyRequest } from 'fastify'
import type { ConnectedClientView, ConnectedDeviceKind } from '../shared/protocol'
import { isSessionGrantRevoked, revokeSessionGrant, verifiedGrantIdFromRequest } from './auth'
import { config, LOOPBACK_HOST } from './config'

export interface LiveClientSocket {
  readyState: number
  send(data: string): void
  close(code?: number, reason?: string): void
}

interface ClientRecord {
  id: string
  grantId: string | null
  name: string
  kind: ConnectedDeviceKind
  os: string
  app: string
  ip: string
  isLocal: boolean
  firstSeenAt: number
  lastSeenAt: number
  revokedAt: number | null
  sockets: Set<LiveClientSocket>
}

const clients = new Map<string, ClientRecord>()
const STALE_OFFLINE_TTL_MS = 24 * 60 * 60 * 1000
const RECENT_HTTP_ONLINE_MS = 35_000

function normalizeIp(raw: string): { ip: string; isLocal: boolean } {
  const clean = raw.replace(/^::ffff:/i, '').trim()
  if (!clean || clean === '::1' || clean === 'localhost' || clean === LOOPBACK_HOST) {
    return { ip: '本机回环', isLocal: true }
  }
  return { ip: clean, isLocal: false }
}

export function parseUserAgent(uaRaw: string): {
  kind: ConnectedDeviceKind
  os: string
  app: string
  name: string
} {
  const ua = uaRaw.trim()
  if (!ua) {
    return { kind: 'cli', os: '未知系统', app: '终端 / API', name: '未知终端' }
  }

  let os = '未知系统'
  if (/iPhone/i.test(ua)) os = 'iPhone'
  else if (/iPad/i.test(ua)) os = 'iPad'
  else if (/Android/i.test(ua)) os = 'Android'
  else if (/Macintosh|Mac OS X/i.test(ua)) os = 'macOS'
  else if (/Windows/i.test(ua)) os = 'Windows'
  else if (/Linux/i.test(ua)) os = 'Linux'

  // Telos iOS WKWebView 原生壳特征：显式 UA 标记，或 iPhone/iPad AppleWebKit 且无 Safari/Version 浏览器壳
  if (/TelosMobile/i.test(ua) || ((os === 'iPhone' || os === 'iPad') && /AppleWebKit/i.test(ua) && !/Safari\//i.test(ua))) {
    return {
      kind: 'mobile',
      os,
      app: 'Telos 移动端',
      name: `${os} · Telos 移动端`,
    }
  }

  if (/Electron/i.test(ua)) {
    return {
      kind: 'desktop',
      os,
      app: 'Telos 桌面端',
      name: `${os} · Telos 桌面端`,
    }
  }

  if (/curl|wget|HTTPie|python-requests|undici|node|Telos\//i.test(ua)) {
    return {
      kind: 'cli',
      os,
      app: 'CLI / 脚本',
      name: `${os === '未知系统' ? '本机' : os} · CLI 工具`,
    }
  }

  let browser = '浏览器'
  if (/Edg\//i.test(ua)) browser = 'Edge'
  else if (/Chrome\//i.test(ua) || /CriOS\//i.test(ua)) browser = 'Chrome'
  else if (/Firefox\//i.test(ua) || /FxiOS\//i.test(ua)) browser = 'Firefox'
  else if (/Safari\//i.test(ua)) browser = 'Safari'

  const isMobile = os === 'iPhone' || os === 'iPad' || os === 'Android' || /Mobile/i.test(ua)
  return {
    kind: isMobile ? 'mobile' : 'web',
    os,
    app: browser,
    name: `${os} · ${browser}`,
  }
}

function isSocketLoopback(request: FastifyRequest): boolean {
  const remote = String(request.raw.socket?.remoteAddress ?? request.ip ?? '')
    .replace(/^::ffff:/i, '')
    .trim()
  return !remote || remote === '::1' || remote === 'localhost' || remote === LOOPBACK_HOST
}

function extractRawIp(request: FastifyRequest): string {
  // 仅当物理连接来自本机反向隧道（如 cloudflared / 内置 Telos Relay 客户端）时信任 X-Forwarded-For，防止局域网伪造源 IP
  if (isSocketLoopback(request)) {
    const fwd = String(request.headers['x-forwarded-for'] ?? '')
      .split(',')[0]
      ?.trim()
    if (fwd) return fwd
  }
  return request.ip || ''
}

export function clientKeyFromRequest(request: FastifyRequest): {
  id: string
  grantId: string | null
  ip: string
  isLocal: boolean
  ua: string
} {
  const { ip, isLocal } = normalizeIp(extractRawIp(request))
  const ua = String(request.headers['user-agent'] ?? '').trim()
  const hint = String(request.headers['x-telos-client-id'] ?? '').trim()
  const grantId = verifiedGrantIdFromRequest(request, config.accessToken)

  // 已签发 SessionGrant 的配对设备优先按 grantId 锁定身份，手机在 5G 基站间漫游换公网 IP 时不会分裂新设备记录
  const seed = grantId ? `telos-grant-dev-v1|${grantId}` : `telos-dev-v1|${ip}|${hint || ua}`
  const id = createHash('sha256').update(seed).digest('hex').slice(0, 12)
  return { id, grantId, ip, isLocal, ua }
}

function ensureRecord(request: FastifyRequest, now = Date.now()): ClientRecord {
  const { id, grantId, ip, isLocal, ua } = clientKeyFromRequest(request)
  const existing = clients.get(id)
  const parsed = parseUserAgent(ua)
  if (existing) {
    existing.grantId = grantId ?? existing.grantId
    existing.ip = ip
    existing.isLocal = isLocal
    existing.name = parsed.name
    existing.kind = parsed.kind
    existing.os = parsed.os
    existing.app = parsed.app
    existing.lastSeenAt = now
    return existing
  }
  const created: ClientRecord = {
    id,
    grantId,
    name: parsed.name,
    kind: parsed.kind,
    os: parsed.os,
    app: parsed.app,
    ip,
    isLocal,
    firstSeenAt: now,
    lastSeenAt: now,
    revokedAt: null,
    sockets: new Set(),
  }
  clients.set(id, created)
  return created
}

function pruneStale(now = Date.now()): void {
  for (const [id, rec] of clients.entries()) {
    if (rec.sockets.size === 0 && now - rec.lastSeenAt > STALE_OFFLINE_TTL_MS && !rec.revokedAt) {
      clients.delete(id)
    }
  }
}

export function touchClient(request: FastifyRequest): void {
  const ua = String(request.headers['user-agent'] ?? '').trim()
  const urlPath = (request.raw.url ?? '/').split('?')[0] ?? '/'
  if (!ua && urlPath === '/api/health') return
  ensureRecord(request)
}

export function isClientRevoked(request: FastifyRequest): boolean {
  if (isSessionGrantRevoked(request)) return true
  const { id } = clientKeyFromRequest(request)
  const rec = clients.get(id)
  return Boolean(rec?.revokedAt)
}

export function clearClientRevocation(request: FastifyRequest): void {
  const rec = ensureRecord(request)
  rec.revokedAt = null
}

export function attachClientSocket(request: FastifyRequest, socket: LiveClientSocket): () => void {
  const rec = ensureRecord(request)
  rec.sockets.add(socket)
  rec.lastSeenAt = Date.now()
  return () => {
    rec.sockets.delete(socket)
    rec.lastSeenAt = Date.now()
  }
}

export function listConnectedClients(currentRequest?: FastifyRequest): ConnectedClientView[] {
  const now = Date.now()
  pruneStale(now)
  const currentId = currentRequest ? clientKeyFromRequest(currentRequest).id : ''
  const out: ConnectedClientView[] = []

  for (const rec of clients.values()) {
    if (rec.revokedAt && rec.sockets.size === 0) continue
    const online = rec.sockets.size > 0 || now - rec.lastSeenAt < RECENT_HTTP_ONLINE_MS
    out.push({
      id: rec.id,
      name: rec.name,
      kind: rec.kind,
      os: rec.os,
      app: rec.app,
      ip: rec.ip,
      isLocal: rec.isLocal,
      isCurrent: rec.id === currentId,
      online,
      wsCount: rec.sockets.size,
      firstSeenAt: rec.firstSeenAt,
      lastSeenAt: rec.lastSeenAt,
    })
  }

  const kindRank: Record<ConnectedDeviceKind, number> = {
    mobile: 0,
    desktop: 1,
    web: 2,
    cli: 3,
  }

  return out.sort(
    (a, b) =>
      Number(b.online) - Number(a.online) ||
      kindRank[a.kind] - kindRank[b.kind] ||
      b.lastSeenAt - a.lastSeenAt,
  )
}

export function disconnectClient(id: string): boolean {
  const rec = clients.get(id)
  if (!rec) return false
  rec.revokedAt = Date.now()
  if (rec.grantId) {
    revokeSessionGrant(rec.grantId)
  }
  const payload = JSON.stringify({ t: 'kicked', reason: '该设备连接已被主控端移除' })
  for (const ws of [...rec.sockets]) {
    try {
      if (ws.readyState === 1) ws.send(payload)
      ws.close(4001, 'revoked_by_host')
    } catch {
      // ignore socket close errors
    }
  }
  rec.sockets.clear()
  return true
}

export function resetClientsForTest(): void {
  for (const rec of clients.values()) {
    for (const ws of rec.sockets) {
      try {
        ws.close()
      } catch {
        // ignore
      }
    }
  }
  clients.clear()
}
