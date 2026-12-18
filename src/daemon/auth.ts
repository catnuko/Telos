import { createHash, timingSafeEqual } from 'node:crypto'
import type { FastifyRequest } from 'fastify'

export const SESSION_COOKIE_NAME = 'telos_session'
const COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest()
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

export function verifySessionCookie(cookieValue: string | null, expected: string): boolean {
  const cleanExpected = expected.trim()
  if (!cleanExpected) return true
  if (!cookieValue) return false
  const expectedDigest = tokenDigest(cleanExpected)
  const a = Buffer.from(cookieValue.trim(), 'utf8')
  const b = Buffer.from(expectedDigest, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

export function extractCookie(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    const key = part.slice(0, idx).trim()
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim())
    }
  }
  return null
}

export function isSecureRequest(request: FastifyRequest): boolean {
  const proto = String(request.headers['x-forwarded-proto'] ?? '').split(',')[0]?.trim().toLowerCase()
  if (proto === 'https') return true
  const rawSocket = request.raw.socket as { encrypted?: boolean } | undefined
  return Boolean(rawSocket?.encrypted)
}

export function buildSessionCookie(token: string, secure: boolean): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(tokenDigest(token.trim()))}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${COOKIE_MAX_AGE_SECONDS}`,
  ]
  if (secure) parts.push('Secure')
  return parts.join('; ')
}

export function buildClearSessionCookie(): string {
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
}

export function isRequestAuthorized(request: FastifyRequest, expectedToken: string): boolean {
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
