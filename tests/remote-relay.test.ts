import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { resetSessionGrantsForTest } from '../src/daemon/auth'
import { resetClientsForTest } from '../src/daemon/clients'
import { config, LOOPBACK_HOST } from '../src/daemon/config'
import { Engine } from '../src/daemon/engine'
import { createServer } from '../src/daemon/server'
import { EventStore } from '../src/daemon/store'
import { relayTunnel } from '../src/daemon/tunnel'
import { createRelayServer } from '../src/relay/server'
import {
  generateNodeIdentity,
  signRelayChallenge,
  verifyRelayChallenge,
} from '../src/shared/relay-protocol'

test('Ed25519 node identity derives deterministic 12-char base32 nodeId and verifies challenge signatures', () => {
  const id = generateNodeIdentity()
  assert.match(id.nodeId, /^[a-z2-7]{12}$/)

  const ts = Date.now()
  const nonce = '9f8e7d6c5b4a3210fedcba9876543210'
  const sig = signRelayChallenge(id.privateKeyPkcs8B64, id.nodeId, ts, nonce)

  const ok = verifyRelayChallenge({
    publicKeySpkiB64: id.publicKeySpkiB64,
    nodeId: id.nodeId,
    timestamp: ts,
    nonce,
    signatureB64: sig,
    now: ts,
  })
  assert.equal(ok.ok, true)

  const wrongNonce = verifyRelayChallenge({
    publicKeySpkiB64: id.publicKeySpkiB64,
    nodeId: id.nodeId,
    timestamp: ts,
    nonce: 'tampered-nonce',
    signatureB64: sig,
    now: ts,
  })
  assert.equal(wrongNonce.ok, false)

  const spoofedNode = verifyRelayChallenge({
    publicKeySpkiB64: id.publicKeySpkiB64,
    nodeId: 'aaaaaaaaaaaa',
    timestamp: ts,
    nonce,
    signatureB64: sig,
    now: ts,
  })
  assert.equal(spoofedNode.ok, false)
})

test('device-bound SessionGrant keeps single device identity across 5G IP changes and enforces revocation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'telos-roam-'))
  const prevHome = config.home
  const prevWorkspace = config.workspace
  const prevToken = config.accessToken
  const prevPublicUrl = config.publicUrl

  config.home = dir
  config.workspace = dir
  config.accessToken = 'roam-secret-2026'
  config.publicUrl = 'https://telos-home.example.com'
  resetSessionGrantsForTest()
  resetClientsForTest()

  const store = new EventStore(join(dir, 'events.jsonl'), join(dir, 'snapshot.json'))
  const engine = new Engine(store)
  engine.init()
  const app = await createServer(engine)

  try {
    // 1. 生成配对码应优先返回配置的 HTTPS 公网入口
    const pairRes = await app.inject({
      method: 'POST',
      url: '/api/auth/pair-code',
      headers: { authorization: 'Bearer roam-secret-2026' },
    })
    assert.equal(pairRes.statusCode, 200)
    const pairData = pairRes.json() as { code: string; endpoints: Array<{ url: string; pairUrl: string }> }
    assert.equal(pairData.endpoints[0]?.url, 'https://telos-home.example.com')

    // 2. 手机通过 HTTPS 反向隧道扫码配对（基站 IP #1）
    const mobileUa = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1'
    const scan = await app.inject({
      method: 'GET',
      url: `/pair?code=${encodeURIComponent(pairData.code)}`,
      headers: {
        'user-agent': mobileUa,
        'x-forwarded-for': '223.104.10.11',
        'x-forwarded-proto': 'https',
      },
    })
    assert.equal(scan.statusCode, 302)
    const setCookie = String(scan.headers['set-cookie'] ?? '')
    assert.match(setCookie, /telos_session=g1\./)
    assert.match(setCookie, /Secure/)
    const cookiePair = setCookie.split(';')[0]!

    // 3. 手机在户外移动连续切换两个不同 5G 基站公网 IP
    for (const nextIp of ['223.104.88.99', '117.136.42.7']) {
      const r = await app.inject({
        method: 'GET',
        url: '/api/sessions',
        headers: {
          cookie: cookiePair,
          'user-agent': mobileUa,
          'x-forwarded-for': nextIp,
          'x-forwarded-proto': 'https',
        },
      })
      assert.equal(r.statusCode, 200)
    }

    // 4. 设备列表不应因换 IP 分裂成多台手机，且 IP 更新为最新基站 IP
    const devRes = await app.inject({
      method: 'GET',
      url: '/api/devices',
      headers: { authorization: 'Bearer roam-secret-2026', 'user-agent': 'Electron/Telos' },
    })
    const devices = (devRes.json() as { devices: Array<{ id: string; kind: string; ip: string }> }).devices
    const mobileDevices = devices.filter((d) => d.kind === 'mobile')
    assert.equal(mobileDevices.length, 1)
    assert.equal(mobileDevices[0]!.ip, '117.136.42.7')

    // 5. 主控端断开该手机后，即使手机再次切换全新公网 IP 也无法绕过吊销
    const kick = await app.inject({
      method: 'DELETE',
      url: `/api/devices/${mobileDevices[0]!.id}`,
      headers: { authorization: 'Bearer roam-secret-2026' },
    })
    assert.equal(kick.statusCode, 200)

    const afterKickNewIp = await app.inject({
      method: 'GET',
      url: '/api/sessions',
      headers: {
        cookie: cookiePair,
        'user-agent': mobileUa,
        'x-forwarded-for': '39.144.99.201',
        'x-forwarded-proto': 'https',
      },
    })
    assert.equal(afterKickNewIp.statusCode, 401)
  } finally {
    await app.close()
    config.home = prevHome
    config.workspace = prevWorkspace
    config.accessToken = prevToken
    config.publicUrl = prevPublicUrl
    resetSessionGrantsForTest()
    resetClientsForTest()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Telos Relay server and Daemon tunnel multiplex HTTP pairing, REST APIs, and live WebSocket off-LAN', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'telos-relay-e2e-'))
  const prevHome = config.home
  const prevWorkspace = config.workspace
  const prevPort = config.port
  const prevToken = config.accessToken
  const prevPublicUrl = config.publicUrl
  const prevRelayEnabled = config.relayEnabled
  const prevRelayUrl = config.relayServerUrl
  const prevRelayAuth = config.relayAuthToken
  config.publicUrl = ''

  config.home = dir
  config.workspace = dir
  config.accessToken = 'relay-e2e-pass'
  config.relayAuthToken = 'private-relay-key'
  resetSessionGrantsForTest()
  resetClientsForTest()

  const store = new EventStore(join(dir, 'events.jsonl'), join(dir, 'snapshot.json'))
  const engine = new Engine(store)
  engine.init()
  const daemonApp = await createServer(engine)
  await daemonApp.listen({ port: 0, host: LOOPBACK_HOST })
  const daemonPort = (daemonApp.server.address() as AddressInfo).port
  config.port = daemonPort

  const relayApp = await createRelayServer({
    baseDomain: 'relay.telos.test',
    publicScheme: 'https',
    authToken: 'private-relay-key',
  })
  await relayApp.listen({ port: 0, host: LOOPBACK_HOST })
  const relayPort = (relayApp.server.address() as AddressInfo).port

  config.relayServerUrl = `http://${LOOPBACK_HOST}:${relayPort}`
  config.relayEnabled = true
  relayTunnel.syncFromConfig()

  try {
    // 等待出站 Ed25519 挑战握手完成
    const deadline = Date.now() + 5000
    while (!relayTunnel.status().connected && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 40))
    }
    const st = relayTunnel.status()
    assert.equal(st.connected, true)
    assert.ok(st.nodeId)
    assert.equal(st.publicRelayUrl, `https://${st.nodeId}.relay.telos.test`)

    // 1. 未配置公网隧道时，生成手机配对码自动使用远程中继
    const pairCodeRes = await daemonApp.inject({
      method: 'POST',
      url: '/api/auth/pair-code',
      headers: { authorization: 'Bearer relay-e2e-pass' },
    })
    const pairBody = pairCodeRes.json() as { code: string; endpoints: Array<{ url: string }> }
    assert.equal(pairBody.endpoints[0]?.url, `https://${st.nodeId}.relay.telos.test`)

    // 1b. 同时配置公网隧道与远程中继时，互为备份且优先走公网隧道 (public priority 30 < relay priority 40)
    config.publicUrl = 'https://telos-home.bookmark-sync.top'
    const dualRes = await daemonApp.inject({
      method: 'GET',
      url: '/api/network/routes',
      headers: { authorization: 'Bearer relay-e2e-pass' },
    })
    const dualRoutes = (dualRes.json() as { routes: Array<{ kind: string; priority: number; url: string }> }).routes
    const pubIdx = dualRoutes.findIndex((r) => r.kind === 'public')
    const relayIdx = dualRoutes.findIndex((r) => r.kind === 'relay')
    assert.ok(pubIdx >= 0 && relayIdx >= 0)
    assert.ok(pubIdx < relayIdx)
    assert.equal(dualRoutes[pubIdx]?.priority, 30)
    assert.equal(dualRoutes[relayIdx]?.priority, 40)
    config.publicUrl = ''

    // 2. 手机从外网通过 Relay 子域名扫码，获取设备绑定 Cookie
    const relayBase = `http://${LOOPBACK_HOST}:${relayPort}`
    const pairResp = await fetch(`${relayBase}/pair?code=${encodeURIComponent(pairBody.code)}`, {
      redirect: 'manual',
      headers: {
        'x-forwarded-host': `${st.nodeId}.relay.telos.test`,
        'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) TelosMobile/1.0',
        'x-forwarded-for': '120.204.18.66',
      },
    })
    assert.equal(pairResp.status, 302)
    const setCookie = pairResp.headers.get('set-cookie') ?? ''
    assert.match(setCookie, /telos_session=g1\./)
    const cookiePair = setCookie.split(';')[0]!

    // 3. 手机通过 Relay 调用受保护的 REST 接口创建会话
    const createSess = await fetch(`${relayBase}/api/sessions`, {
      method: 'POST',
      headers: {
        'x-forwarded-host': `${st.nodeId}.relay.telos.test`,
        cookie: cookiePair,
        'content-type': 'application/json',
        'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) TelosMobile/1.0',
      },
      body: JSON.stringify({ title: '5G 远程外出会话' }),
    })
    assert.equal(createSess.status, 201)
    const created = (await createSess.json()) as { title: string }
    assert.equal(created.title, '5G 远程外出会话')

    // 4. 手机通过 Relay 建立实时 WebSocket (/ws) 并接收 ready 快照与心跳 pong
    const wsUrl = `ws://${LOOPBACK_HOST}:${relayPort}/ws`
    const receivedTypes: string[] = []
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Relay WebSocket timeout')), 5000)
      const clientWs = new WebSocket(wsUrl, {
        headers: {
          'x-forwarded-host': `${st.nodeId}.relay.telos.test`,
          cookie: cookiePair,
          'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) TelosMobile/1.0',
        },
      } as unknown as string[])

      clientWs.addEventListener('open', () => {
        clientWs.send(JSON.stringify({ t: 'ping' }))
      })
      clientWs.addEventListener('message', (ev) => {
        const parsed = JSON.parse(String(ev.data)) as { t: string }
        receivedTypes.push(parsed.t)
        if (receivedTypes.includes('ready') && receivedTypes.includes('pong')) {
          clearTimeout(timer)
          clientWs.close()
          resolve()
        }
      })
      clientWs.addEventListener('error', (err) => {
        clearTimeout(timer)
        reject(err)
      })
    })
    assert.ok(receivedTypes.includes('ready'))
    assert.ok(receivedTypes.includes('pong'))
  } finally {
    relayTunnel.stop()
    relayApp.server.closeAllConnections?.()
    daemonApp.server.closeAllConnections?.()
    await relayApp.close()
    await daemonApp.close()
    config.home = prevHome
    config.workspace = prevWorkspace
    config.port = prevPort
    config.accessToken = prevToken
    config.publicUrl = prevPublicUrl
    config.relayEnabled = prevRelayEnabled
    config.relayServerUrl = prevRelayUrl
    config.relayAuthToken = prevRelayAuth
    resetSessionGrantsForTest()
    resetClientsForTest()
    rmSync(dir, { recursive: true, force: true })
  }
})
