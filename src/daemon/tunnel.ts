import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { request as httpRequest, type IncomingMessage } from 'node:http'
import type { RelayTunnelStatus } from '../shared/protocol'
import {
  deriveNodeIdFromPublicKeySpki,
  generateNodeIdentity,
  signRelayChallenge,
  type DaemonToRelayMsg,
  type Ed25519NodeIdentity,
  type RelayToDaemonMsg,
} from '../shared/relay-protocol'
import { config, dataFile, LOOPBACK_HOST } from './config'
import { sealSecret, unsealSecret } from './vault'

interface StoredRelayIdentity {
  nodeId: string
  publicKeySpkiB64: string
  privateKeySealed: string
  createdAt: number
}

const IDENTITY_FILE = (): string => dataFile('relay-identity.json')

export function getOrCreateRelayIdentity(): Ed25519NodeIdentity {
  const path = IDENTITY_FILE()
  if (existsSync(path)) {
    try {
      const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<StoredRelayIdentity>
      if (raw.publicKeySpkiB64 && raw.privateKeySealed) {
        const privateKeyPkcs8B64 = unsealSecret(raw.privateKeySealed)
        const expectedNodeId = deriveNodeIdFromPublicKeySpki(raw.publicKeySpkiB64)
        if (privateKeyPkcs8B64 && expectedNodeId) {
          return {
            nodeId: expectedNodeId,
            publicKeySpkiB64: raw.publicKeySpkiB64,
            privateKeyPkcs8B64,
            createdAt: raw.createdAt ?? Date.now(),
          }
        }
      }
    } catch {
      // 重新生成损坏的密钥文件
    }
  }
  const fresh = generateNodeIdentity()
  const persisted: StoredRelayIdentity = {
    nodeId: fresh.nodeId,
    publicKeySpkiB64: fresh.publicKeySpkiB64,
    privateKeySealed: sealSecret(fresh.privateKeyPkcs8B64),
    createdAt: fresh.createdAt,
  }
  try {
    const tmp = `${path}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(persisted, null, 2), { encoding: 'utf8', mode: 0o600 })
    renameSync(tmp, path)
  } catch {
    // 忽略只读环境
  }
  return fresh
}

export function normalizeRelayWsUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`非法中继服务地址：${trimmed}`)
  }
  if (parsed.protocol === 'https:') parsed.protocol = 'wss:'
  else if (parsed.protocol === 'http:') parsed.protocol = 'ws:'
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    throw new Error(`中继服务地址必须使用 https/wss 或 http/ws：${trimmed}`)
  }
  if (!parsed.pathname || parsed.pathname === '/') {
    parsed.pathname = '/_tunnel/connect'
  }
  return parsed.toString()
}

/**
 * Telos Daemon 内置反向多路复用隧道客户端：
 * 主动向中继服务器建立单条 WebSocket 长连接，无需公网 IP 或开放路由器端口即可让手机跨公网安全连回本机。
 */
export class RelayTunnelManager {
  private ws: WebSocket | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private pingTimer: ReturnType<typeof setInterval> | null = null
  private stopped = true
  private retryAttempt = 0
  private connected = false
  private publicRelayUrl: string | null = null
  private lastConnectedAt: number | null = null
  private lastError: string | null = null
  private activeHttpAbort = new Map<string, () => void>()
  private activeLocalWs = new Map<string, WebSocket>()
  private inFlightBrowserFrame = false

  status(): RelayTunnelStatus {
    const enabled = Boolean(config.relayEnabled && config.relayServerUrl.trim())
    const identity = enabled || existsSync(IDENTITY_FILE()) ? getOrCreateRelayIdentity() : null
    return {
      enabled,
      connected: enabled && this.connected,
      relayServerUrl: config.relayServerUrl,
      nodeId: identity?.nodeId ?? null,
      publicRelayUrl: enabled && this.connected ? this.publicRelayUrl : null,
      lastConnectedAt: this.lastConnectedAt,
      lastError: this.lastError,
    }
  }

  syncFromConfig(): void {
    const shouldRun = Boolean(config.relayEnabled && config.relayServerUrl.trim())
    if (!shouldRun) {
      this.stop()
      return
    }
    this.restart()
  }

  restart(): void {
    this.stop()
    if (!config.relayEnabled || !config.relayServerUrl.trim()) return
    this.stopped = false
    this.retryAttempt = 0
    this.connectOnce()
  }

  stop(): void {
    this.stopped = true
    this.connected = false
    this.publicRelayUrl = null
    this.inFlightBrowserFrame = false
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer)
      this.pingTimer = null
    }
    for (const abort of this.activeHttpAbort.values()) {
      try {
        abort()
      } catch {
        // ignore
      }
    }
    this.activeHttpAbort.clear()
    for (const lws of this.activeLocalWs.values()) {
      try {
        lws.close()
      } catch {
        // ignore
      }
    }
    this.activeLocalWs.clear()
    if (this.ws) {
      const cur = this.ws
      this.ws = null
      try {
        cur.close()
      } catch {
        // ignore
      }
    }
  }

  private send(msg: DaemonToRelayMsg): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg))
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return
    const delay = Math.min(20_000, 1000 * Math.pow(1.8, this.retryAttempt++))
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (!this.stopped) this.connectOnce()
    }, delay)
  }

  private connectOnce(): void {
    let wsUrl: string
    try {
      wsUrl = normalizeRelayWsUrl(config.relayServerUrl)
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err)
      return
    }

    const identity = getOrCreateRelayIdentity()
    let sock: WebSocket
    try {
      sock = new WebSocket(wsUrl)
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err)
      this.scheduleReconnect()
      return
    }
    this.ws = sock

    sock.addEventListener('message', (ev) => {
      if (this.ws !== sock) return
      const text = typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data as ArrayBuffer).toString('utf8')
      let msg: RelayToDaemonMsg
      try {
        msg = JSON.parse(text) as RelayToDaemonMsg
      } catch {
        return
      }
      this.handleRelayMessage(identity, msg)
    })

    sock.addEventListener('close', () => {
      if (this.ws !== sock) return
      this.ws = null
      this.connected = false
      if (this.pingTimer) {
        clearInterval(this.pingTimer)
        this.pingTimer = null
      }
      this.scheduleReconnect()
    })

    sock.addEventListener('error', () => {
      if (this.ws !== sock) return
      if (!this.connected) {
        this.lastError = '连接中继服务器失败，正在后台自动重连'
      }
    })
  }

  private handleRelayMessage(identity: Ed25519NodeIdentity, msg: RelayToDaemonMsg): void {
    if (msg.t === 'hello') {
      const timestamp = Date.now()
      const signatureB64 = signRelayChallenge(
        identity.privateKeyPkcs8B64,
        identity.nodeId,
        timestamp,
        msg.nonce,
      )
      this.send({
        t: 'register',
        nodeId: identity.nodeId,
        publicKeySpkiB64: identity.publicKeySpkiB64,
        timestamp,
        signatureB64,
        ...(config.relayAuthToken.trim() ? { authToken: config.relayAuthToken.trim() } : {}),
      })
      return
    }

    if (msg.t === 'registered') {
      this.connected = true
      this.retryAttempt = 0
      this.publicRelayUrl = msg.publicUrl.replace(/\/+$/, '')
      this.lastConnectedAt = Date.now()
      this.lastError = null
      if (this.pingTimer) clearInterval(this.pingTimer)
      this.pingTimer = setInterval(() => {
        this.send({ t: 'ping', ts: Date.now() })
      }, 25_000)
      return
    }

    if (msg.t === 'error') {
      this.lastError = msg.message
      return
    }

    if (msg.t === 'http.req') {
      this.forwardHttpToLocal(msg)
      return
    }

    if (msg.t === 'http.abort') {
      const abort = this.activeHttpAbort.get(msg.reqId)
      if (abort) {
        this.activeHttpAbort.delete(msg.reqId)
        abort()
      }
      return
    }

    if (msg.t === 'ws.open') {
      this.openLocalWsBridge(msg)
      return
    }

    if (msg.t === 'ws.msg') {
      const localWs = this.activeLocalWs.get(msg.wsId)
      if (localWs && localWs.readyState === WebSocket.OPEN) {
        const buf = Buffer.from(msg.dataB64, 'base64')
        localWs.send(msg.isBinary ? buf : buf.toString('utf8'))
      }
      return
    }

    if (msg.t === 'ws.close') {
      const localWs = this.activeLocalWs.get(msg.wsId)
      if (localWs) {
        this.activeLocalWs.delete(msg.wsId)
        try {
          localWs.close(msg.code ?? 1000, msg.reason ?? '')
        } catch {
          // ignore
        }
      }
    }
  }

  private forwardHttpToLocal(msg: Extract<RelayToDaemonMsg, { t: 'http.req' }>): void {
    const isBrowserFrame = msg.url.startsWith('/api/live/browser/frame')
    // 移动弱网防积压：若上一张实时浏览器帧仍在传输中，跳过堆积的旧轮询请求
    if (isBrowserFrame && this.inFlightBrowserFrame) {
      this.send({ t: 'http.res.head', reqId: msg.reqId, statusCode: 204, headers: {} })
      this.send({ t: 'http.res.end', reqId: msg.reqId })
      return
    }
    let frameReleased = false
    const releaseFrameFlag = () => {
      if (isBrowserFrame && !frameReleased) {
        frameReleased = true
        this.inFlightBrowserFrame = false
      }
    }
    if (isBrowserFrame) {
      this.inFlightBrowserFrame = true
      setTimeout(releaseFrameFlag, 10_000).unref?.()
    }

    const outHeaders: Record<string, string | string[]> = {}
    for (const [k, v] of Object.entries(msg.headers)) {
      const low = k.toLowerCase()
      if (
        low === 'host' ||
        low === 'connection' ||
        low === 'content-length' ||
        low === 'transfer-encoding' ||
        low === 'keep-alive' ||
        low === 'upgrade' ||
        low === 'expect'
      ) {
        continue
      }
      outHeaders[low] = v
    }
    outHeaders['host'] = `${LOOPBACK_HOST}:${config.port}`
    outHeaders['x-telos-via-relay'] = '1'

    const bodyBuf = msg.bodyB64 ? Buffer.from(msg.bodyB64, 'base64') : null
    if (bodyBuf) {
      outHeaders['content-length'] = String(bodyBuf.length)
    }

    const req = httpRequest(
      {
        hostname: LOOPBACK_HOST,
        port: config.port,
        method: msg.method,
        path: msg.url,
        headers: outHeaders,
        agent: false,
      },
      (res: IncomingMessage) => {
        const resHeaders: Record<string, string | string[]> = {}
        for (const [k, v] of Object.entries(res.headers)) {
          if (v === undefined) continue
          const low = k.toLowerCase()
          if (low === 'connection' || low === 'transfer-encoding' || low === 'keep-alive') continue
          resHeaders[low] = v
        }
        this.send({
          t: 'http.res.head',
          reqId: msg.reqId,
          statusCode: res.statusCode ?? 200,
          headers: resHeaders,
        })
        res.on('data', (chunk: Buffer) => {
          this.send({
            t: 'http.res.chunk',
            reqId: msg.reqId,
            chunkB64: Buffer.from(chunk).toString('base64'),
          })
        })
        res.on('end', () => {
          releaseFrameFlag()
          this.activeHttpAbort.delete(msg.reqId)
          this.send({ t: 'http.res.end', reqId: msg.reqId })
        })
        res.on('close', () => {
          releaseFrameFlag()
        })
        res.on('error', () => {
          releaseFrameFlag()
          this.activeHttpAbort.delete(msg.reqId)
          this.send({ t: 'http.res.end', reqId: msg.reqId })
        })
      },
    )

    req.on('error', (err) => {
      releaseFrameFlag()
      this.activeHttpAbort.delete(msg.reqId)
      const errBody = Buffer.from(JSON.stringify({ error: `本机守护进程未响应：${err.message}` }), 'utf8')
      this.send({
        t: 'http.res.head',
        reqId: msg.reqId,
        statusCode: 502,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      })
      this.send({ t: 'http.res.chunk', reqId: msg.reqId, chunkB64: errBody.toString('base64') })
      this.send({ t: 'http.res.end', reqId: msg.reqId })
    })

    this.activeHttpAbort.set(msg.reqId, () => {
      releaseFrameFlag()
      req.destroy()
    })
    if (bodyBuf && bodyBuf.length > 0) req.write(bodyBuf)
    req.end()
  }

  private openLocalWsBridge(msg: Extract<RelayToDaemonMsg, { t: 'ws.open' }>): void {
    const fwdHeaders: Record<string, string> = { 'x-telos-via-relay': '1' }
    for (const key of ['cookie', 'authorization', 'user-agent', 'x-telos-token', 'x-telos-client-id', 'x-forwarded-for', 'x-forwarded-proto']) {
      const raw = msg.headers[key]
      const val = Array.isArray(raw) ? raw[0] : raw
      if (val) fwdHeaders[key] = val
    }

    const targetUrl = `ws://${LOOPBACK_HOST}:${config.port}${msg.url}`
    let localWs: WebSocket
    try {
      // Node 22 原生 WebSocket 支持在第二参数传入 headers 透传 Cookie 与源 IP
      localWs = new WebSocket(targetUrl, { headers: fwdHeaders } as unknown as string[])
    } catch {
      this.send({ t: 'ws.close', wsId: msg.wsId, code: 1011, reason: 'local_ws_open_failed' })
      return
    }

    this.activeLocalWs.set(msg.wsId, localWs)

    localWs.addEventListener('open', () => {
      this.send({ t: 'ws.opened', wsId: msg.wsId })
    })

    localWs.addEventListener('message', (ev) => {
      const isBinary = typeof ev.data !== 'string'
      const buf = typeof ev.data === 'string' ? Buffer.from(ev.data, 'utf8') : Buffer.from(ev.data as ArrayBuffer)
      this.send({
        t: 'ws.msg',
        wsId: msg.wsId,
        dataB64: buf.toString('base64'),
        isBinary,
      })
    })

    localWs.addEventListener('close', (ev) => {
      this.activeLocalWs.delete(msg.wsId)
      this.send({
        t: 'ws.close',
        wsId: msg.wsId,
        code: ev.code || 1000,
        reason: ev.reason || '',
      })
    })

    localWs.addEventListener('error', () => {
      this.activeLocalWs.delete(msg.wsId)
      this.send({ t: 'ws.close', wsId: msg.wsId, code: 1011, reason: 'local_ws_error' })
    })
  }
}

export const relayTunnel = new RelayTunnelManager()
