import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { hostname, networkInterfaces } from 'node:os'
import type { ConnectionRoute, LanEndpoint, PairCodeResult } from '../shared/protocol'
import { config, LOOPBACK_HOST } from './config'
import { getOrCreateRelayIdentity, relayTunnel } from './tunnel'

const PAIR_CODE_TTL_MS = 5 * 60 * 1000

interface PairEntry {
  expiresAt: number
}

const activePairCodes = new Map<string, PairEntry>()

let tailscaleCliCache: { at: number; ips: string[]; dnsName: string | null } | null = null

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

/**
 * 探测本机 Tailscale 运行状态（兼容命令行 `tailscale` 与 macOS App Store / 独立版 Tailscale.app），
 * 结果缓存 12 秒，单次最多等待 450ms，绝不阻塞主线程或无 Tailscale 环境。
 */
function probeTailscaleCli(): { ips: string[]; dnsName: string | null } {
  const now = Date.now()
  if (tailscaleCliCache && now - tailscaleCliCache.at < 12_000) {
    return { ips: tailscaleCliCache.ips, dnsName: tailscaleCliCache.dnsName }
  }

  const candidates = [
    '/opt/homebrew/bin/tailscale',
    '/usr/local/bin/tailscale',
    '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
    'tailscale',
  ]

  for (const bin of candidates) {
    if (bin.startsWith('/') && !existsSync(bin)) continue
    try {
      const raw = execFileSync(bin, ['status', '--json'], {
        encoding: 'utf8',
        timeout: 450,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
      const parsed = JSON.parse(raw) as {
        BackendState?: string
        Self?: { TailscaleIPs?: string[]; DNSName?: string; Online?: boolean }
      }
      if (parsed.BackendState !== 'Running' || parsed.Self?.Online === false) {
        tailscaleCliCache = { at: now, ips: [], dnsName: null }
        return { ips: [], dnsName: null }
      }
      const ips = (parsed.Self?.TailscaleIPs ?? []).filter((ip) => isTailscaleIp(ip))
      const rawDns = (parsed.Self?.DNSName ?? '').trim().replace(/\.+$/, '')
      const dnsName = rawDns && rawDns.includes('.') ? rawDns : null
      tailscaleCliCache = { at: now, ips, dnsName }
      return { ips, dnsName }
    } catch {
      // ignore missing or stopped tailscale binary
    }
  }

  tailscaleCliCache = { at: now, ips: [], dnsName: null }
  return { ips: [], dnsName: null }
}

/**
 * 按严格优先级发现当前电脑全部可用连接通道（隧道与中继互为远程热备，优先公网隧道）：
 * 1. 局域网直连 (priority 10..15)：同一 Wi-Fi 下延迟最低 (~1ms)
 * 2. Tailscale 组网 (priority 20..25)：开启 Tailscale 后走 WireGuard 点对点加密直连
 * 3. 公网隧道 (priority 30)：Cloudflare Named Tunnel / 自有 HTTPS 域名优先
 * 4. Telos Relay 中继 (priority 40)：反向多路复用中继（与公网隧道互为备份）
 */
export function discoverConnectionRoutes(port: number): ConnectionRoute[] {
  const ifaces = networkInterfaces()
  const lanRoutes: ConnectionRoute[] = []
  const tailscaleRoutes: ConnectionRoute[] = []
  const remoteRoutes: ConnectionRoute[] = []
  const seenUrls = new Set<string>()

  const pushRoute = (list: ConnectionRoute[], route: ConnectionRoute) => {
    const cleanUrl = route.url.replace(/\/+$/, '')
    if (seenUrls.has(cleanUrl)) return
    seenUrls.add(cleanUrl)
    list.push({ ...route, url: cleanUrl })
  }

  // 1 & 2. 网卡扫描：当开启局域网/全网卡监听 (0.0.0.0) 时，同时提取局域网 IP 与 Tailscale 100.x 虚拟网卡 IP
  if (config.lanEnabled) {
    for (const [name, addrs] of Object.entries(ifaces)) {
      for (const addr of addrs ?? []) {
        if (addr.internal || addr.family !== 'IPv4') continue
        const ip = addr.address
        if (ip.startsWith('169.254.')) continue
        const url = `http://${ip}:${port}`
        if (isTailscaleIp(ip)) {
          pushRoute(tailscaleRoutes, {
            kind: 'tailscale',
            label: `Tailscale (${ip})`,
            host: ip,
            url,
            priority: 20,
          })
        } else if (isPrivateLan(ip)) {
          const tag = /^en0|wlan|wi-fi/i.test(name) ? '局域网 Wi-Fi' : `局域网 ${name}`
          pushRoute(lanRoutes, {
            kind: 'lan',
            label: `${tag} (${ip})`,
            host: ip,
            url,
            priority: 10,
          })
        }
      }
    }

    // 补充 mDNS .local 主机名（路由器 DHCP 换 IP 后仍能在局域网内寻址；排除 DHCP 把 hostname 设为纯 IP 的情况）
    const rawHost = hostname().trim().replace(/\.+$/, '')
    if (rawHost && !rawHost.includes(' ') && !/^\d+\.\d+\.\d+\.\d+$/.test(rawHost)) {
      const localHost = rawHost.toLowerCase().endsWith('.local') ? rawHost : `${rawHost}.local`
      pushRoute(lanRoutes, {
        kind: 'lan',
        label: `局域网 Bonjour (${localHost})`,
        host: localHost,
        url: `http://${localHost}:${port}`,
        priority: 15,
      })
    }

    // 补充 Tailscale CLI 状态（MagicDNS 域名与 CLI 报告的 100.x 地址）
    if (!process.env.NODE_TEST_CONTEXT) {
      const ts = probeTailscaleCli()
      for (const ip of ts.ips) {
        pushRoute(tailscaleRoutes, {
          kind: 'tailscale',
          label: `Tailscale (${ip})`,
          host: ip,
          url: `http://${ip}:${port}`,
          priority: 20,
        })
      }
      if (ts.dnsName) {
        pushRoute(tailscaleRoutes, {
          kind: 'tailscale',
          label: `Tailscale MagicDNS (${ts.dnsName})`,
          host: ts.dnsName,
          url: `http://${ts.dnsName}:${port}`,
          priority: 22,
        })
      }
    }
  }

  // 3. 公网隧道 / 反代域名（如 Cloudflare Named Tunnel，远程连接优先走自有隧道）
  const pub = config.publicUrl.trim().replace(/\/+$/, '')
  if (pub) {
    try {
      const parsed = new URL(pub)
      pushRoute(remoteRoutes, {
        kind: 'public',
        label: `公网隧道 (${parsed.host})`,
        host: parsed.host,
        url: pub,
        priority: 30,
      })
    } catch {
      // ignore invalid URL
    }
  }

  // 4. Telos Relay 反向中继（与公网隧道互为备份，隧道不可达时自动切换兜底）
  const relayStatus = relayTunnel.status()
  if (relayStatus.connected && relayStatus.publicRelayUrl) {
    const cleanRelay = relayStatus.publicRelayUrl.replace(/\/+$/, '')
    try {
      const parsed = new URL(cleanRelay)
      pushRoute(remoteRoutes, {
        kind: 'relay',
        label: `远程中继 (${parsed.host})`,
        host: parsed.host,
        url: cleanRelay,
        priority: 40,
      })
    } catch {
      // ignore invalid URL
    }
  }

  const ordered = [...lanRoutes, ...tailscaleRoutes, ...remoteRoutes].sort((a, b) => a.priority - b.priority)
  if (ordered.length > 0) return ordered

  return [
    {
      kind: 'lan',
      label: '本机地址',
      host: 'localhost',
      url: `http://localhost:${port}`,
      priority: 10,
    },
  ]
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
        tailscale.push({ label: `Tailscale (${ip})`, host: ip, url, kind: 'tailscale', priority: 20 })
      } else if (isPrivateLan(ip)) {
        const tag = /^en0|wlan|wi-fi/i.test(name) ? '局域网 Wi-Fi' : `局域网 ${name}`
        lan.push({ label: `${tag} (${ip})`, host: ip, url, kind: 'lan', priority: 10 })
      }
    }
  }
  return [...lan, ...tailscale]
}

export function discoverRemoteEndpoints(): LanEndpoint[] {
  return discoverConnectionRoutes(config.port)
    .filter((r) => r.kind === 'relay' || r.kind === 'public')
    .map((r) => ({ label: r.label, host: r.host, url: r.url, kind: r.kind, priority: r.priority }))
}

function purgeExpiredCodes(now = Date.now()): void {
  for (const [code, entry] of activePairCodes.entries()) {
    if (entry.expiresAt <= now) activePairCodes.delete(code)
  }
}

export function createPairCode(port: number): PairCodeResult {
  const now = Date.now()
  purgeExpiredCodes(now)
  const code = randomBytes(12).toString('hex')
  const expiresAt = now + PAIR_CODE_TTL_MS
  activePairCodes.set(code, { expiresAt })

  const nodeId = getOrCreateRelayIdentity().nodeId
  const routes = discoverConnectionRoutes(port)

  // 若配置了 HTTPS 公网隧道/中继地址，优先用公网隧道作 URL 外壳兼容 5G 下 iPhone 系统相机直扫；
  // 而 Telos 原生客户端会解析 `r=` 参数并严格按 LAN -> Tailscale -> Public -> Relay 自动竞速优选与故障切换！
  const httpsRoute = routes.find((r) => r.url.startsWith('https://'))
  const shellOrigin = (httpsRoute ?? routes[0])!.url

  // 紧凑编码非主壳候选通道：省略已作为 URL 主域的地址，且在已有 IPv4 直连时不在码面重复塞入冗长的 .local/.ts.net 域名
  // （扫码调用 /api/auth/pair-exchange 成功后服务端会下发完整 routes 列表，含 Bonjour 与 MagicDNS）
  const hasLanIp = routes.some((r) => r.kind === 'lan' && !r.host.toLowerCase().endsWith('.local'))
  const hasTsIp = routes.some((r) => r.kind === 'tailscale' && !r.host.toLowerCase().endsWith('.ts.net'))
  const compactPool = routes
    .filter((r) => {
      if (hasLanIp && r.kind === 'lan' && r.host.toLowerCase().endsWith('.local')) return false
      if (hasTsIp && r.kind === 'tailscale' && r.host.toLowerCase().endsWith('.ts.net')) return false
      return true
    })
    .map((r) => r.url)

  const buildPairUrl = (baseOrigin: string) => {
    const extra = compactPool.filter((u) => u !== baseOrigin).slice(0, 4)
    let url = `${baseOrigin}/pair?code=${encodeURIComponent(code)}&n=${encodeURIComponent(nodeId)}`
    if (extra.length > 0) {
      const encoded = Buffer.from(JSON.stringify(extra), 'utf8').toString('base64url')
      url += `&r=${encodeURIComponent(encoded)}`
    }
    return url
  }

  const universalPairUrl = buildPairUrl(shellOrigin)

  return {
    code,
    expiresAt,
    nodeId,
    universalPairUrl,
    routes,
    endpoints: routes.map((ep) => ({
      label: ep.label,
      url: ep.url,
      kind: ep.kind,
      pairUrl: buildPairUrl(ep.url),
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

export { LOOPBACK_HOST }
