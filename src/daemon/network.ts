import { randomBytes } from 'node:crypto'
import { networkInterfaces } from 'node:os'
import type { LanEndpoint, PairCodeResult } from '../shared/protocol'
import { config } from './config'
import { relayTunnel } from './tunnel'

const PAIR_CODE_TTL_MS = 5 * 60 * 1000

interface PairEntry {
  expiresAt: number
}

const activePairCodes = new Map<string, PairEntry>()

function isPrivateLan(ip: string): boolean {
  const parts = ip.split('.').map(Number)
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return false
  if (parts[0] === 192 && parts[1] === 168) return true
  if (parts[0] === 10) return true
  if (parts[0] === 172 && parts[1]! >= 16 && parts[1]! <= 31) return true
  return false
}

function isTailscaleIp(ip: string): boolean {
  const parts = ip.split('.').map(Number)
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return false
  return parts[0] === 100 && parts[1]! >= 64 && parts[1]! <= 127
}

export function discoverLanEndpoints(port: number): LanEndpoint[] {
  const ifaces = networkInterfaces()
  const lan: LanEndpoint[] = []
  const tailscale: LanEndpoint[] = []
  const seen = new Set<string>()

  for (const [name, addrs] of Object.entries(ifaces)) {
    for (const addr of addrs ?? []) {
      if (addr.internal || addr.family !== 'IPv4') continue
      const ip = addr.address
      if (ip.startsWith('169.254.') || seen.has(ip)) continue
      seen.add(ip)
      const url = `http://${ip}:${port}`
      if (isTailscaleIp(ip)) {
        tailscale.push({ label: `Tailscale (${ip})`, host: ip, url })
      } else if (isPrivateLan(ip)) {
        const tag = /^en0|wlan|wi-fi/i.test(name) ? '局域网 Wi-Fi' : `局域网 ${name}`
        lan.push({ label: `${tag} (${ip})`, host: ip, url })
      }
    }
  }
  return [...lan, ...tailscale]
}

export function discoverRemoteEndpoints(): LanEndpoint[] {
  const out: LanEndpoint[] = []
  const seen = new Set<string>()

  const relayStatus = relayTunnel.status()
  if (relayStatus.connected && relayStatus.publicRelayUrl) {
    const cleanRelay = relayStatus.publicRelayUrl.replace(/\/+$/, '')
    try {
      const parsed = new URL(cleanRelay)
      seen.add(cleanRelay)
      out.push({
        label: `远程中继 (${parsed.host})`,
        host: parsed.host,
        url: cleanRelay,
      })
    } catch {
      // ignore invalid URL
    }
  }

  const pub = config.publicUrl.trim().replace(/\/+$/, '')
  if (pub && !seen.has(pub)) {
    try {
      const parsed = new URL(pub)
      seen.add(pub)
      out.push({
        label: `外网随身 (${parsed.host})`,
        host: parsed.host,
        url: pub,
      })
    } catch {
      // ignore invalid URL
    }
  }

  return out
}

function purgeExpiredCodes(now = Date.now()): void {
  for (const [code, entry] of activePairCodes.entries()) {
    if (entry.expiresAt <= now) activePairCodes.delete(code)
  }
}

export function createPairCode(port: number): PairCodeResult {
  const now = Date.now()
  purgeExpiredCodes(now)
  const code = randomBytes(16).toString('hex')
  const expiresAt = now + PAIR_CODE_TTL_MS
  activePairCodes.set(code, { expiresAt })

  const remote = discoverRemoteEndpoints()
  const discovered = discoverLanEndpoints(port)
  const combined = [...remote, ...(config.lanEnabled || remote.length === 0 ? discovered : [])]
  const fallback =
    combined.length > 0
      ? combined
      : [{ label: '本机地址', host: 'localhost', url: `http://localhost:${port}` }]

  return {
    code,
    expiresAt,
    endpoints: fallback.map((ep) => ({
      label: ep.label,
      url: ep.url,
      pairUrl: `${ep.url}/pair?code=${encodeURIComponent(code)}`,
    })),
  }
}

export function consumePairCode(code: string): boolean {
  const clean = code.trim()
  if (!clean) return false
  const now = Date.now()
  purgeExpiredCodes(now)
  const entry = activePairCodes.get(clean)
  if (!entry || entry.expiresAt <= now) return false
  activePairCodes.delete(clean)
  return true
}
