import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto'

/**
 * Telos Relay 反向隧道多路复用协议（Daemon <-> Relay Server）。
 *
 * 设计目标：
 * 1. Outbound-Only：电脑端 Daemon 主动向外建立单条 WSS 长连接，穿透一切家庭/企业 NAT；
 * 2. 零数据库固定子域名：由本机 Ed25519 公钥 SPKI SHA-256 前 60-bit Base32 派生 12 位不可伪造 nodeId；
 * 3. 单连接复用 HTTP 流（含 SSE 与 16MB 附件）与 WebSocket（/ws 实时状态同步）。
 */

const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567'

export function encodeBase32Lower(buf: Buffer, length = 12): string {
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of buf) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5 && out.length < length) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
    if (out.length >= length) break
  }
  return out
}

export function deriveNodeIdFromPublicKeySpki(spkiDerBase64: string): string {
  const der = Buffer.from(spkiDerBase64, 'base64')
  const digest = createHash('sha256').update('telos-node-id-v1:').update(der).digest()
  return encodeBase32Lower(digest, 12)
}

export interface Ed25519NodeIdentity {
  nodeId: string
  publicKeySpkiB64: string
  privateKeyPkcs8B64: string
  createdAt: number
}

export function generateNodeIdentity(): Ed25519NodeIdentity {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const pubDer = publicKey.export({ type: 'spki', format: 'der' })
  const privDer = privateKey.export({ type: 'pkcs8', format: 'der' })
  const publicKeySpkiB64 = Buffer.from(pubDer).toString('base64')
  const privateKeyPkcs8B64 = Buffer.from(privDer).toString('base64')
  return {
    nodeId: deriveNodeIdFromPublicKeySpki(publicKeySpkiB64),
    publicKeySpkiB64,
    privateKeyPkcs8B64,
    createdAt: Date.now(),
  }
}

export function buildChallengePayload(nodeId: string, timestamp: number, nonce: string): Buffer {
  return Buffer.from(`telos-relay-v1|${nodeId}|${timestamp}|${nonce}`, 'utf8')
}

export function signRelayChallenge(
  privateKeyPkcs8B64: string,
  nodeId: string,
  timestamp: number,
  nonce: string,
): string {
  const key = createPrivateKey({
    key: Buffer.from(privateKeyPkcs8B64, 'base64'),
    format: 'der',
    type: 'pkcs8',
  })
  const sig = sign(null, buildChallengePayload(nodeId, timestamp, nonce), key)
  return sig.toString('base64')
}

export function verifyRelayChallenge(opts: {
  publicKeySpkiB64: string
  nodeId: string
  timestamp: number
  nonce: string
  signatureB64: string
  now?: number
}): { ok: boolean; error?: string } {
  const now = opts.now ?? Date.now()
  if (!/^[a-z2-7]{12}$/.test(opts.nodeId)) {
    return { ok: false, error: '非法 nodeId 格式' }
  }
  if (Math.abs(now - opts.timestamp) > 5 * 60_000) {
    return { ok: false, error: '握手时间戳偏差过大，请检查系统时钟' }
  }
  try {
    const expectedNodeId = deriveNodeIdFromPublicKeySpki(opts.publicKeySpkiB64)
    if (expectedNodeId !== opts.nodeId) {
      return { ok: false, error: 'nodeId 与 Ed25519 公钥指纹不匹配' }
    }
    const pubKey = createPublicKey({
      key: Buffer.from(opts.publicKeySpkiB64, 'base64'),
      format: 'der',
      type: 'spki',
    })
    const valid = verify(
      null,
      buildChallengePayload(opts.nodeId, opts.timestamp, opts.nonce),
      pubKey,
      Buffer.from(opts.signatureB64, 'base64'),
    )
    return valid ? { ok: true } : { ok: false, error: 'Ed25519 挑战签名校验失败' }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '公钥解析失败' }
  }
}

/* ── 隧道多路复用帧类型 ─────────────────────────────────── */

export type RelayToDaemonMsg =
  | { t: 'hello'; nonce: string; serverTime: number }
  | { t: 'registered'; nodeId: string; publicUrl: string }
  | { t: 'error'; message: string }
  | {
      t: 'http.req'
      reqId: string
      method: string
      url: string
      headers: Record<string, string | string[]>
      bodyB64?: string
    }
  | { t: 'http.abort'; reqId: string }
  | {
      t: 'ws.open'
      wsId: string
      url: string
      headers: Record<string, string | string[]>
    }
  | { t: 'ws.msg'; wsId: string; dataB64: string; isBinary: boolean }
  | { t: 'ws.close'; wsId: string; code?: number; reason?: string }
  | { t: 'pong'; ts: number }

export type DaemonToRelayMsg =
  | {
      t: 'register'
      nodeId: string
      publicKeySpkiB64: string
      timestamp: number
      signatureB64: string
      authToken?: string
    }
  | {
      t: 'http.res.head'
      reqId: string
      statusCode: number
      headers: Record<string, string | string[]>
    }
  | { t: 'http.res.chunk'; reqId: string; chunkB64: string }
  | { t: 'http.res.end'; reqId: string }
  | { t: 'ws.opened'; wsId: string }
  | { t: 'ws.msg'; wsId: string; dataB64: string; isBinary: boolean }
  | { t: 'ws.close'; wsId: string; code?: number; reason?: string }
  | { t: 'ping'; ts: number }
