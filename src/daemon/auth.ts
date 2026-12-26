import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { FastifyRequest } from 'fastify'
import { dataFile } from './config'

export const SESSION_COOKIE_NAME = 'telos_session'
const COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60
const GRANT_PREFIX = 'g1.'

export interface PairedSessionGrant {
  grantId: string
  secretHash: string
  tokenEpoch: string
  createdAt: number
  lastSeenAt: number
  lastIp: string
  ua: string
  revokedAt: number | null
}

let grantsCache: Map<string, PairedSessionGrant> | null = null
let grantsCachePath = ''

function grantsFile(): string {
  return dataFile('paired-devices.json')
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest()
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function safeHexEqual(aHex: string, bHex: string): boolean {
  const a = Buffer.from(aHex.trim(), 'utf8')
  const b = Buffer.from(bHex.trim(), 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function loadGrants(): Map<string, PairedSessionGrant> {
  const path = grantsFile()
  if (grantsCache && grantsCachePath === path) return grantsCache
  const map = new Map<string, PairedSessionGrant>()
  if (existsSync(path)) {
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as PairedSessionGrant[]
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item.grantId === 'string' && typeof item.secretHash === 'string') {
            map.set(item.grantId, item)
          }
        }
      }
    } catch {
      // 损坏时重置为空表，不影响启动
    }
  }
  grantsCache = map
  grantsCachePath = path
  return map
}

function saveGrants(): void {
  const map = loadGrants()
  try {
    const target = grantsFile()
    const tmp = `${target}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify([...map.values()], null, 2), { encoding: 'utf8', mode: 0o600 })
    renameSync(tmp, target)
  } catch {
    // 忽略只读或临时目录销毁后的写入异常
  }
}

export function resetSessionGrantsForTest(): void {
  grantsCache = null
  grantsCachePath = ''
}

export function tokenDigest(token: string): string {
  return createHash('sha256').update(`telos-auth-v1:${token}`, 'utf8').digest('hex')
}

export function verifyAccessToken(candidate: string, expected: string): boolean {
  const cleanExpected = expected.trim()
  if (!cleanExpected) return true
  const cleanCandidate = candidate.trim()
  if (!cleanCandidate) return false
  return timingSafeEqual(sha256(cleanCandidate), sha256(cleanExpected))
}

export function parseGrantCookie(cookieValue: string | null | undefined): {
  grantId: string
  secret: string
} | null {
  if (!cookieValue) return null
  const trimmed = cookieValue.trim()
  if (!trimmed.startsWith(GRANT_PREFIX)) return null
  const rest = trimmed.slice(GRANT_PREFIX.length)
  const dot = rest.indexOf('.')
  if (dot <= 0) return null
  const grantId = rest.slice(0, dot).trim()
  const secret = rest.slice(dot + 1).trim()
  if (!grantId || !secret) return null
  return { grantId, secret }
}

/**
 * 为当前登录或扫码配对的设备签发独立持久化的 SessionGrant：
 * 即使手机在户外 5G 切换基站频繁变更公网 IP，也能保持稳定设备身份，并支持随时精准吊销。
 */
export function issueDeviceSessionCookie(opts: {
  token: string
  secure: boolean
  ip?: string
  ua?: string
}): { cookieHeader: string; cookieValue: string; grantId: string } {
  const cleanToken = opts.token.trim()
  const grantId = randomBytes(8).toString('hex')
  const secret = randomBytes(24).toString('hex')
  const now = Date.now()
  const grant: PairedSessionGrant = {
    grantId,
    secretHash: sha256Hex(`telos-grant-v1:${grantId}:${secret}`),
    tokenEpoch: cleanToken ? tokenDigest(cleanToken) : '',
    createdAt: now,
    lastSeenAt: now,
    lastIp: opts.ip ?? '',
    ua: opts.ua ?? '',
    revokedAt: null,
  }
  const map = loadGrants()
  map.set(grantId, grant)
  saveGrants()

  const value = `${GRANT_PREFIX}${grantId}.${secret}`
  return {
    grantId,
    cookieValue: value,
    cookieHeader: formatCookieHeader(value, opts.secure),
  }
}

export function revokeSessionGrant(grantId: string): boolean {
  const map = loadGrants()
  const grant = map.get(grantId)
  if (!grant) return false
  grant.revokedAt = Date.now()
  saveGrants()
  return true
}

export function isSessionGrantRevoked(request: FastifyRequest): boolean {
  const cookieVal = extractCookie(request.headers.cookie, SESSION_COOKIE_NAME)
  const parsed = parseGrantCookie(cookieVal)
  if (!parsed) return false
  const grant = loadGrants().get(parsed.grantId)
  return Boolean(grant?.revokedAt)
}

/** 提取已通过验证的 grantId（供 clients.ts 绑定稳定设备 ID，避免蜂窝网换 IP 分裂设备）。 */
export function grantCanReceivePush(grantId: string, token: string): boolean {
  const grant = loadGrants().get(grantId)
  return !!grant && !grant.revokedAt &&
    (!token.trim() || !grant.tokenEpoch || safeHexEqual(grant.tokenEpoch, tokenDigest(token.trim())))
}

export function verifiedGrantIdFromRequest(request: FastifyRequest, expectedToken = ''): string | null {
  const cookieVal = extractCookie(request.headers.cookie, SESSION_COOKIE_NAME)
  const parsed = parseGrantCookie(cookieVal)
  if (!parsed) return null
  const grant = loadGrants().get(parsed.grantId)
  if (!grant || grant.revokedAt) return null
  const candidateHash = sha256Hex(`telos-grant-v1:${parsed.grantId}:${parsed.secret}`)
  if (!safeHexEqual(candidateHash, grant.secretHash)) return null
  const cleanExpected = expectedToken.trim()
  if (cleanExpected && grant.tokenEpoch && !safeHexEqual(grant.tokenEpoch, tokenDigest(cleanExpected))) {
    return null
  }
  return grant.grantId
}

export function verifySessionCookie(cookieValue: string | null, expected: string): boolean {
  const cleanExpected = expected.trim()
  if (!cleanExpected) return true
  if (!cookieValue) return false

  const parsed = parseGrantCookie(cookieValue)
  if (parsed) {
    const grant = loadGrants().get(parsed.grantId)
    if (!grant || grant.revokedAt) return false
    const candidateHash = sha256Hex(`telos-grant-v1:${parsed.grantId}:${parsed.secret}`)
    if (!safeHexEqual(candidateHash, grant.secretHash)) return false
    if (!grant.tokenEpoch) return false
    return safeHexEqual(grant.tokenEpoch, tokenDigest(cleanExpected))
  }

  return false
}

export function extractCookie(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    const key = part.slice(0, idx).trim()
    if (key === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim())
      } catch {
        return null
      }
    }
  }
  return null
}

/**
 * 校验 WebSocket 握手请求的 Origin 头，阻止外部恶意网页通过浏览器跨站连接本机回环 / 局域网守护进程。
 * 原生客户端（iOS SwiftUI / CLI / 服务端中继）不携带浏览器 Origin 头时放行（后续仍走口令/Cookie 鉴权）。
 */
export function isAllowedWebSocketOrigin(request: FastifyRequest): boolean {
  const rawOrigin = String(request.headers.origin ?? '').trim()
  if (!rawOrigin) return true
  let parsed: URL
  try {
    parsed = new URL(rawOrigin)
  } catch {
    return false
  }
  const originHost = parsed.host.toLowerCase()
  const originHostname = parsed.hostname.toLowerCase()
  const reqHost = String(request.headers['x-forwarded-host'] ?? request.headers.host ?? '')
    .split(',')[0]
    ?.trim()
    .toLowerCase()
  if (reqHost && originHost === reqHost) return true

  // 允许本地开发模式下 Vite (:5173) 连接本机回环守护进程
  const reqHostname = extractHostName(reqHost ?? '')
  const originIsLocal = originHostname === 'localhost' || originHostname === '::1' || isIpv4Loopback(originHostname)
  const targetIsLocal = reqHostname === 'localhost' || reqHostname === '::1' || isIpv4Loopback(reqHostname)
  if (originIsLocal && targetIsLocal) return true

  return false
}

export function isSecureRequest(request: FastifyRequest): boolean {
  const proto = String(request.headers['x-forwarded-proto'] ?? '').split(',')[0]?.trim().toLowerCase()
  if (proto === 'https') return true
  const rawSocket = request.raw.socket as { encrypted?: boolean } | undefined
  return Boolean(rawSocket?.encrypted)
}

function formatCookieHeader(value: string, secure: boolean): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${COOKIE_MAX_AGE_SECONDS}`,
  ]
  if (secure) parts.push('Secure')
  return parts.join('; ')
}

export function buildSessionCookie(token: string, secure: boolean): string {
  return issueDeviceSessionCookie({ token, secure }).cookieHeader
}

export function buildClearSessionCookie(): string {
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
}

const PROXY_OR_TUNNEL_HEADERS = [
  'cf-connecting-ip',
  'cf-ray',
  'cf-visitor',
  'cdn-loop',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
  'forwarded',
  'x-telos-via-relay',
] as const

function isIpv4Loopback(host: string): boolean {
  const parts = host.split('.')
  if (parts.length !== 4) return false
  const nums = parts.map((p) => Number(p))
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false
  return nums[0] === 127
}

function isLoopbackAddress(raw: string): boolean {
  const clean = raw.trim().toLowerCase()
  if (!clean) return false
  if (clean === '::1' || clean === '0:0:0:0:0:0:0:1') return true
  const v4 = clean.startsWith('::ffff:') ? clean.slice(7) : clean
  return isIpv4Loopback(v4)
}

function extractHostName(hostHeader: string): string {
  const trimmed = hostHeader.trim().toLowerCase()
  if (!trimmed) return ''
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']')
    return end > 1 ? trimmed.slice(1, end) : ''
  }
  const colon = trimmed.indexOf(':')
  return colon >= 0 ? trimmed.slice(0, colon) : trimmed
}

/**
 * 判定请求是否来自本机主控桌面（Electron 桌面端或本机浏览器直连 loopback）：
 * - 必须源自本机回环网卡（127.x / ::1），Host 也必须为 localhost 或回环地址；
 * - 绝不能携带任何 Cloudflare Tunnel、反向代理（Caddy/Nginx）或 Telos Relay 转发头。
 * 满足条件时本机桌面端天然免密直进，访问口令仅拦截局域网其他设备与公网远程流量。
 */
export function isDirectLocalOwnerRequest(request: FastifyRequest): boolean {
  // A headless server may share its loopback interface with other users or proxies.
  if (process.env.TELOS_SERVER_MODE === '1') return false
  if (process.env.NODE_TEST_CONTEXT && process.env.TELOS_TEST_LOCAL_BYPASS !== '1') {
    return false
  }
  for (const h of PROXY_OR_TUNNEL_HEADERS) {
    const val = request.headers[h]
    if (typeof val === 'string' && val.trim().length > 0) return false
    if (Array.isArray(val) && val.length > 0) return false
  }
  const remoteAddr = String(request.raw.socket?.remoteAddress ?? request.ip ?? '')
  if (!isLoopbackAddress(remoteAddr)) return false

  const hostName = extractHostName(String(request.headers.host ?? ''))
  if (!hostName) return false
  if (hostName === 'localhost' || hostName === '::1' || isIpv4Loopback(hostName)) {
    return true
  }
  return false
}

export function isRequestAuthorized(request: FastifyRequest, expectedToken: string): boolean {
  if (isDirectLocalOwnerRequest(request)) return true
  const cleanExpected = expectedToken.trim()
  if (!cleanExpected) return true

  const authHeader = String(request.headers.authorization ?? '').trim()
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const bearer = authHeader.slice(7).trim()
    if (verifyAccessToken(bearer, cleanExpected)) return true
  }

  const headerToken = String(request.headers['x-telos-token'] ?? '').trim()
  if (headerToken && verifyAccessToken(headerToken, cleanExpected)) return true

  const cookieVal = extractCookie(request.headers.cookie, SESSION_COOKIE_NAME)
  if (verifySessionCookie(cookieVal, cleanExpected)) return true

  // 仅允许 WebSocket / SSE 流在无法带自定义头时通过 query token 兜底
  const urlPath = (request.raw.url ?? '').split('?')[0]
  if (urlPath === '/ws' || urlPath === '/api/stream') {
    const query = (request.query ?? {}) as { token?: string }
    if (typeof query.token === 'string' && verifyAccessToken(query.token, cleanExpected)) return true
  }

  return false
}
