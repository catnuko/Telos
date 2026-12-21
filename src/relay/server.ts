import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import type { ServerResponse } from 'node:http'
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify'
import websocket from '@fastify/websocket'
import {
  verifyRelayChallenge,
  type DaemonToRelayMsg,
  type RelayToDaemonMsg,
} from '../shared/relay-protocol'

export interface RelayServerOptions {
  /** 泛域名后缀，例如 "relay.telos.example" -> 拼出 https://<nodeId>.relay.telos.example */
  baseDomain: string
  /** 可选附加绑定域名列表（如同时兼容 sslip.io 免配域名与自定义品牌域名） */
  extraDomains?: string[]
  /** 外部访问协议，生产环境由 Caddy / 反代终结 TLS 默认为 https */
  publicScheme?: 'https' | 'http'
  /** 可选私有部署鉴权口令：非空时仅允许携带匹配的 authToken 的电脑注册隧道 */
  authToken?: string
}

interface PendingHttpStream {
  raw: ServerResponse
  headersSent: boolean
  timeout: ReturnType<typeof setTimeout>
}

interface BridgedClientWs {
  socket: {
    readyState: number
    send(data: string | Buffer): void
    close(code?: number, reason?: string): void
  }
  queued: Array<{ dataB64: string; isBinary: boolean }>
  opened: boolean
}

interface ActiveTunnel {
  nodeId: string
  publicKeySpkiB64: string
  connectedAt: number
  socket: {
    readyState: number
    send(data: string): void
    close(code?: number, reason?: string): void
  }
  pendingHttp: Map<string, PendingHttpStream>
  bridgedWs: Map<string, BridgedClientWs>
}

export async function createRelayServer(opts: RelayServerOptions): Promise<FastifyInstance> {
  const baseDomain = opts.baseDomain.trim().toLowerCase().replace(/^\.+|\.+$/g, '')
  const allowedDomains = Array.from(
    new Set(
      [baseDomain, ...(opts.extraDomains ?? [])]
        .map((d) => d.trim().toLowerCase().replace(/^\.+|\.+$/g, ''))
        .filter(Boolean),
    ),
  )
  const publicScheme = opts.publicScheme ?? 'https'
  const requiredToken = (opts.authToken ?? '').trim()

  const app = Fastify({ logger: false, bodyLimit: 20 * 1024 * 1024, forceCloseConnections: true })
  // 接收任意 Content-Type 原始字节流以便无损透传 multipart / 二进制与 JSON
  app.removeAllContentTypeParsers()
  app.addContentTypeParser('*', { parseAs: 'buffer' }, async (_req: FastifyRequest, body: Buffer) => body)

  await app.register(websocket, { options: { maxPayload: 20 * 1024 * 1024 } })

  const tunnels = new Map<string, ActiveTunnel>()

  function buildPublicNodeUrl(nodeId: string, requestHost?: string): string {
    const cleanHost = (requestHost ?? '').trim().toLowerCase().split(':')[0] ?? ''
    const matchedDomain = allowedDomains.find((d) => cleanHost === d || cleanHost.endsWith(`.${d}`))
    const domain = matchedDomain ?? baseDomain
    return `${publicScheme}://${nodeId}.${domain}`
  }

  function resolveNodeId(request: FastifyRequest): string | null {
    const headerNode = String(request.headers['x-telos-node'] ?? '').trim().toLowerCase()
    if (/^[a-z2-7]{12}$/.test(headerNode)) return headerNode

    const hostHeader = String(request.headers['x-forwarded-host'] ?? request.headers.host ?? '')
      .split(',')[0]
      ?.trim()
      .toLowerCase()
      .split(':')[0] ?? ''

    if (!hostHeader) return null
    for (const dom of allowedDomains) {
      if (dom && hostHeader.endsWith(`.${dom}`)) {
        const sub = hostHeader.slice(0, -(dom.length + 1))
        if (/^[a-z2-7]{12}$/.test(sub)) return sub
      }
    }
    const firstLabel = hostHeader.split('.')[0] ?? ''
    if (/^[a-z2-7]{12}$/.test(firstLabel) && hostHeader.includes('.')) {
      return firstLabel
    }
    return null
  }

  function sendToDaemon(tunnel: ActiveTunnel, msg: RelayToDaemonMsg): boolean {
    if (tunnel.socket.readyState !== 1) return false
    tunnel.socket.send(JSON.stringify(msg))
    return true
  }

  function clientIpOf(request: FastifyRequest): string {
    const fwd = String(request.headers['x-forwarded-for'] ?? '').split(',')[0]?.trim()
    return fwd || request.ip || ''
  }

  app.get('/_relay/health', async () => ({
    ok: true,
    service: 'telos-relay',
    baseDomain,
    activeTunnels: tunnels.size,
  }))

  // 供 Caddy `on_demand_tls { ask ... }` 调用：仅允许主域名与当前已通过 Ed25519 认证在线的 12 位节点子域名签发证书
  app.get('/_relay/tls-check', async (request, reply) => {
    const q = (request.query ?? {}) as { domain?: string }
    const domain = String(q.domain ?? '').trim().toLowerCase().replace(/\.+$/, '')
    if (!domain || allowedDomains.length === 0) return reply.code(403).send({ ok: false })
    if (allowedDomains.includes(domain)) return { ok: true, kind: 'root' }
    for (const dom of allowedDomains) {
      if (domain.endsWith(`.${dom}`)) {
        const sub = domain.slice(0, -(dom.length + 1))
        if (/^[a-z2-7]{12}$/.test(sub) && tunnels.has(sub)) {
          return { ok: true, kind: 'node', nodeId: sub }
        }
      }
    }
    return reply.code(403).send({ ok: false })
  })

  /* ── 1. 电脑端 Daemon 出站注册长连接入口 ─────────────────── */
  app.get('/_tunnel/connect', { websocket: true }, (socket, request) => {
    const connectHost = String(request.headers['x-forwarded-host'] ?? request.headers.host ?? '')
    const nonce = randomBytes(24).toString('hex')
    let registeredNodeId: string | null = null

    const sendRaw = (msg: RelayToDaemonMsg) => {
      if (socket.readyState === 1) socket.send(JSON.stringify(msg))
    }

    sendRaw({ t: 'hello', nonce, serverTime: Date.now() })

    const regTimeout = setTimeout(() => {
      if (!registeredNodeId) {
        try {
          socket.close(4008, 'register_timeout')
        } catch {
          // ignore
        }
      }
    }, 15_000)

    socket.on('message', (rawBuf: Buffer) => {
      let msg: DaemonToRelayMsg
      try {
        msg = JSON.parse(rawBuf.toString('utf8')) as DaemonToRelayMsg
      } catch {
        return
      }

      if (!registeredNodeId) {
        if (msg.t !== 'register') {
          sendRaw({ t: 'error', message: '请先完成 register 挑战签名认证' })
          socket.close(4001, 'unregistered')
          return
        }
        if (requiredToken) {
          const a = createHash('sha256').update((msg.authToken ?? '').trim(), 'utf8').digest()
          const b = createHash('sha256').update(requiredToken, 'utf8').digest()
          if (!timingSafeEqual(a, b)) {
            sendRaw({ t: 'error', message: '中继服务鉴权口令（relayAuthToken）不匹配' })
            socket.close(4003, 'invalid_relay_token')
            return
          }
        }
        const check = verifyRelayChallenge({
          publicKeySpkiB64: msg.publicKeySpkiB64,
          nodeId: msg.nodeId,
          timestamp: msg.timestamp,
          nonce,
          signatureB64: msg.signatureB64,
        })
        if (!check.ok) {
          sendRaw({ t: 'error', message: check.error ?? '挑战校验失败' })
          socket.close(4003, 'challenge_failed')
          return
        }

        clearTimeout(regTimeout)
        registeredNodeId = msg.nodeId

        // 若同一台电脑旧连接未及时挥手关闭，平滑替换旧隧道
        const prev = tunnels.get(registeredNodeId)
        if (prev && prev.socket !== socket) {
          cleanupTunnel(prev)
          try {
            prev.socket.close(4000, 'replaced_by_newer_connection')
          } catch {
            // ignore
          }
        }

        const tunnel: ActiveTunnel = {
          nodeId: registeredNodeId,
          publicKeySpkiB64: msg.publicKeySpkiB64,
          connectedAt: Date.now(),
          socket,
          pendingHttp: new Map(),
          bridgedWs: new Map(),
        }
        tunnels.set(registeredNodeId, tunnel)
        sendRaw({
          t: 'registered',
          nodeId: registeredNodeId,
          publicUrl: buildPublicNodeUrl(registeredNodeId, connectHost),
        })
        return
      }

      const tunnel = tunnels.get(registeredNodeId)
      if (!tunnel) return

      if (msg.t === 'ping') {
        sendRaw({ t: 'pong', ts: msg.ts })
        return
      }

      if (msg.t === 'http.res.head') {
        const pending = tunnel.pendingHttp.get(msg.reqId)
        if (!pending || pending.headersSent) return
        pending.headersSent = true
        try {
          for (const [k, v] of Object.entries(msg.headers)) {
            if (v !== undefined) pending.raw.setHeader(k, v)
          }
          pending.raw.statusCode = msg.statusCode
          pending.raw.flushHeaders()
        } catch {
          // 忽略非法响应头或客户端已提前关闭连接
        }
        return
      }

      if (msg.t === 'http.res.chunk') {
        const pending = tunnel.pendingHttp.get(msg.reqId)
        if (!pending || pending.raw.writableEnded) return
        pending.raw.write(Buffer.from(msg.chunkB64, 'base64'))
        return
      }

      if (msg.t === 'http.res.end') {
        const pending = tunnel.pendingHttp.get(msg.reqId)
        if (!pending) return
        clearTimeout(pending.timeout)
        tunnel.pendingHttp.delete(msg.reqId)
        if (!pending.raw.writableEnded) pending.raw.end()
        return
      }

      if (msg.t === 'ws.opened') {
        const bridged = tunnel.bridgedWs.get(msg.wsId)
        if (!bridged) return
        bridged.opened = true
        for (const item of bridged.queued) {
          sendToDaemon(tunnel, {
            t: 'ws.msg',
            wsId: msg.wsId,
            dataB64: item.dataB64,
            isBinary: item.isBinary,
          })
        }
        bridged.queued = []
        return
      }

      if (msg.t === 'ws.msg') {
        const bridged = tunnel.bridgedWs.get(msg.wsId)
        if (!bridged || bridged.socket.readyState !== 1) return
        const buf = Buffer.from(msg.dataB64, 'base64')
        bridged.socket.send(msg.isBinary ? buf : buf.toString('utf8'))
        return
      }

      if (msg.t === 'ws.close') {
        const bridged = tunnel.bridgedWs.get(msg.wsId)
        if (!bridged) return
        tunnel.bridgedWs.delete(msg.wsId)
        try {
          bridged.socket.close(msg.code ?? 1000, msg.reason ?? '')
        } catch {
          // ignore
        }
      }
    })

    const onDisconnect = () => {
      clearTimeout(regTimeout)
      if (!registeredNodeId) return
      const cur = tunnels.get(registeredNodeId)
      if (cur && cur.socket === socket) {
        tunnels.delete(registeredNodeId)
        cleanupTunnel(cur)
      }
    }

    socket.on('close', onDisconnect)
    socket.on('error', onDisconnect)
  })

  function cleanupTunnel(tunnel: ActiveTunnel): void {
    for (const [, pending] of tunnel.pendingHttp) {
      clearTimeout(pending.timeout)
      if (!pending.raw.writableEnded) {
        if (!pending.headersSent) {
          pending.raw.statusCode = 502
          pending.raw.setHeader('content-type', 'application/json; charset=utf-8')
          pending.raw.end(JSON.stringify({ error: '电脑端隧道连接已断开' }))
        } else {
          pending.raw.end()
        }
      }
    }
    tunnel.pendingHttp.clear()
    for (const [, bridged] of tunnel.bridgedWs) {
      try {
        bridged.socket.close(1012, 'tunnel_disconnected')
      } catch {
        // ignore
      }
    }
    tunnel.bridgedWs.clear()
  }

  /* ── 2. 手机端 / 浏览器实时 WebSocket (/ws) 透明桥接 ────── */
  app.get('/ws', { websocket: true }, (clientSocket, request) => {
    const nodeId = resolveNodeId(request)
    const tunnel = nodeId ? tunnels.get(nodeId) : null
    if (!tunnel) {
      clientSocket.close(4004, 'target_device_offline')
      return
    }

    const wsId = randomUUID()
    const bridged: BridgedClientWs = {
      socket: clientSocket,
      queued: [],
      opened: false,
    }
    tunnel.bridgedWs.set(wsId, bridged)

    const headers: Record<string, string | string[]> = {}
    for (const [k, v] of Object.entries(request.headers)) {
      if (v !== undefined) headers[k.toLowerCase()] = v
    }
    headers['x-forwarded-for'] = clientIpOf(request)
    headers['x-forwarded-proto'] = publicScheme

    sendToDaemon(tunnel, {
      t: 'ws.open',
      wsId,
      url: request.raw.url ?? '/ws',
      headers,
    })

    clientSocket.on('message', (data: Buffer, isBinary: boolean) => {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data)
      if (!bridged.opened) {
        if (bridged.queued.length < 64) {
          bridged.queued.push({ dataB64: buf.toString('base64'), isBinary: Boolean(isBinary) })
        }
        return
      }
      sendToDaemon(tunnel, {
        t: 'ws.msg',
        wsId,
        dataB64: buf.toString('base64'),
        isBinary: Boolean(isBinary),
      })
    })

    const closeBridge = () => {
      if (tunnel.bridgedWs.delete(wsId)) {
        sendToDaemon(tunnel, { t: 'ws.close', wsId, code: 1000 })
      }
    }
    clientSocket.on('close', closeBridge)
    clientSocket.on('error', closeBridge)
  })

  /* ── 3. 全路径 HTTP / REST / SSE / 静态资源透明流式转发 ── */
  app.all('/*', async (request, reply) => {
    const nodeId = resolveNodeId(request)
    if (!nodeId) {
      return reply.code(200).type('application/json; charset=utf-8').send({
        ok: true,
        service: 'Telos Relay Server',
        hint: `请在电脑端 Telos「设置 → 移动端」开启远程中继，将服务器地址设为 ${publicScheme}://${baseDomain}`,
      })
    }

    const tunnel = tunnels.get(nodeId)
    if (!tunnel) {
      return reply
        .code(503)
        .type('text/html; charset=utf-8')
        .send(
          '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
            '<body style="background:#0f151e;color:#e6eef8;font-family:system-ui;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px;text-align:center">' +
            '<div><h2>电脑端 Telos 当前离线或休眠中</h2><p style="color:#93a6be">请确认电脑端 Telos 正在运行且网络连接正常，唤醒后刷新此页面即可自动恢复连接。</p></div></body>',
        )
    }

    reply.hijack()
    const raw = reply.raw
    const reqId = randomUUID()
    const isSse = (request.raw.url ?? '').startsWith('/api/stream')

    const timeout = setTimeout(
      () => {
        tunnel.pendingHttp.delete(reqId)
        sendToDaemon(tunnel, { t: 'http.abort', reqId })
        if (!raw.writableEnded) {
          if (!raw.headersSent) {
            raw.statusCode = 504
            raw.setHeader('content-type', 'application/json; charset=utf-8')
            raw.end(JSON.stringify({ error: '等待电脑端响应超时' }))
          } else {
            raw.end()
          }
        }
      },
      isSse ? 24 * 60 * 60 * 1000 : 90_000,
    )

    tunnel.pendingHttp.set(reqId, { raw, headersSent: false, timeout })

    request.raw.on('close', () => {
      if (tunnel.pendingHttp.delete(reqId)) {
        clearTimeout(timeout)
        sendToDaemon(tunnel, { t: 'http.abort', reqId })
      }
    })

    const headers: Record<string, string | string[]> = {}
    for (const [k, v] of Object.entries(request.headers)) {
      if (v !== undefined) headers[k.toLowerCase()] = v
    }
    headers['x-forwarded-for'] = clientIpOf(request)
    headers['x-forwarded-proto'] = publicScheme

    const bodyBuf = Buffer.isBuffer(request.body) ? request.body : null
    const sent = sendToDaemon(tunnel, {
      t: 'http.req',
      reqId,
      method: request.method,
      url: request.raw.url ?? '/',
      headers,
      ...(bodyBuf && bodyBuf.length > 0 ? { bodyB64: bodyBuf.toString('base64') } : {}),
    })

    if (!sent) {
      clearTimeout(timeout)
      tunnel.pendingHttp.delete(reqId)
      raw.statusCode = 502
      raw.setHeader('content-type', 'application/json; charset=utf-8')
      raw.end(JSON.stringify({ error: '中继隧道发送失败' }))
    }
  })

  return app
}
