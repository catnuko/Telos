import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import jsQR from 'jsqr'
import { config } from '../src/daemon/config'
import { Engine } from '../src/daemon/engine'
import { createServer } from '../src/daemon/server'
import { EventStore } from '../src/daemon/store'
import { encodeQrMatrix } from '../src/web/qr'

function decodeQrMatrixWithJsQr(matrix: boolean[][]): string | null {
  const quiet = 4
  const scale = 4
  const modules = matrix.length + quiet * 2
  const size = modules * scale
  const rgba = new Uint8ClampedArray(size * size * 4)
  for (let y = 0; y < size; y++) {
    const mr = Math.floor(y / scale) - quiet
    for (let x = 0; x < size; x++) {
      const mc = Math.floor(x / scale) - quiet
      const dark = mr >= 0 && mc >= 0 && mr < matrix.length && mc < matrix.length ? matrix[mr]![mc]! : false
      const c = dark ? 0 : 255
      const idx = (y * size + x) * 4
      rgba[idx] = c
      rgba[idx + 1] = c
      rgba[idx + 2] = c
      rgba[idx + 3] = 255
    }
  }
  return jsQR(rgba, size, size)?.data ?? null
}

test('iOS PWA manifest, touch icons, and standalone meta tags are present', () => {
  assert.equal(existsSync('public/manifest.webmanifest'), true)
  assert.equal(existsSync('public/apple-touch-icon.png'), true)
  assert.equal(existsSync('public/icon-192.png'), true)
  assert.equal(existsSync('public/icon-512.png'), true)
  assert.equal(existsSync('public/icon.svg'), true)

  const manifest = JSON.parse(readFileSync('public/manifest.webmanifest', 'utf8')) as {
    name?: string
    display?: string
    icons?: Array<{ src: string }>
  }
  assert.equal(manifest.display, 'standalone')
  assert.ok((manifest.icons?.length ?? 0) >= 2)

  const html = readFileSync('index.html', 'utf8')
  assert.match(html, /apple-mobile-web-app-capable/)
  assert.match(html, /apple-touch-icon\.png/)
  assert.match(html, /manifest\.webmanifest/)
})

test('optional access token guards /api and issues HttpOnly session cookie on login', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'telos-auth-'))
  const prevHome = config.home
  const prevWorkspace = config.workspace
  const prevToken = config.accessToken
  config.home = dir
  config.workspace = dir
  config.accessToken = ''

  const store = new EventStore(join(dir, 'events.jsonl'), join(dir, 'snapshot.json'))
  const engine = new Engine(store)
  const app = await createServer(engine)

  try {
    // 1. 默认无口令时直接放行
    const openStatus = await app.inject({ method: 'GET', url: '/api/auth/status' })
    assert.equal(openStatus.statusCode, 200)
    assert.deepEqual(openStatus.json(), { required: false, authenticated: true })
    const openSessions = await app.inject({ method: 'GET', url: '/api/sessions' })
    assert.equal(openSessions.statusCode, 200)

    // 2. 开启访问口令后拦截未认证 /api，但保留 /api/health
    config.accessToken = 'telos-pass-2026'
    const health = await app.inject({ method: 'GET', url: '/api/health' })
    assert.equal(health.statusCode, 200)
    assert.equal((health.json() as { authRequired?: boolean }).authRequired, true)

    const lockedStatus = await app.inject({ method: 'GET', url: '/api/auth/status' })
    assert.deepEqual(lockedStatus.json(), { required: true, authenticated: false })

    const denied = await app.inject({ method: 'GET', url: '/api/sessions' })
    assert.equal(denied.statusCode, 401)

    // 3. 错误口令被拒
    const badLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { token: 'wrong-pass' },
    })
    assert.equal(badLogin.statusCode, 401)

    // 4. 正确口令登录签发 HttpOnly Cookie 并放行后续请求
    const okLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { token: 'telos-pass-2026' },
    })
    assert.equal(okLogin.statusCode, 200)
    const setCookie = String(okLogin.headers['set-cookie'] ?? '')
    assert.match(setCookie, /telos_session=/)
    assert.match(setCookie, /HttpOnly/)
    const cookiePair = setCookie.split(';')[0]!

    const withCookie = await app.inject({
      method: 'GET',
      url: '/api/sessions',
      headers: { cookie: cookiePair },
    })
    assert.equal(withCookie.statusCode, 200)

    // 5. Bearer Token 请求头同样放行（供 CLI / 脚本使用）
    const withBearer = await app.inject({
      method: 'GET',
      url: '/api/sessions',
      headers: { authorization: 'Bearer telos-pass-2026' },
    })
    assert.equal(withBearer.statusCode, 200)

    // 6. 登出清空 Cookie
    const logout = await app.inject({ method: 'POST', url: '/api/auth/logout' })
    assert.equal(logout.statusCode, 200)
    assert.match(String(logout.headers['set-cookie'] ?? ''), /Max-Age=0/)
  } finally {
    await app.close()
    config.home = prevHome
    config.workspace = prevWorkspace
    config.accessToken = prevToken
    rmSync(dir, { recursive: true, force: true })
  }
})

test('pair-code and pair-exchange issue cross-route SessionGrant and ordered LAN > Tailscale > Relay/Public routes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'telos-pair-routes-'))
  const prevHome = config.home
  const prevWorkspace = config.workspace
  const prevToken = config.accessToken
  const prevLan = config.lanEnabled
  const prevPub = config.publicUrl
  config.home = dir
  config.workspace = dir
  config.accessToken = 'pair-secret-2026'
  config.lanEnabled = true
  config.publicUrl = 'https://telos-home.example.com'

  const store = new EventStore(join(dir, 'events.jsonl'), join(dir, 'snapshot.json'))
  const engine = new Engine(store)
  const app = await createServer(engine)

  try {
    const pairRes = await app.inject({
      method: 'POST',
      url: '/api/auth/pair-code',
      headers: { authorization: 'Bearer pair-secret-2026' },
    })
    assert.equal(pairRes.statusCode, 200)
    const pairBody = pairRes.json() as {
      code: string
      nodeId: string
      universalPairUrl: string
      routes: Array<{ kind: string; priority: number; url: string }>
    }
    assert.ok(pairBody.code.length >= 20)
    assert.ok(pairBody.nodeId.length >= 8)
    assert.match(pairBody.universalPairUrl, /\/pair\?code=/)
    assert.ok(pairBody.routes.length >= 2)

    // Verify Desktop Mobile Settings QR renders & decodes cleanly without exceeding QR byte limits
    const liveMatrix = encodeQrMatrix(pairBody.universalPairUrl)
    assert.equal(decodeQrMatrixWithJsQr(liveMatrix), pairBody.universalPairUrl)

    // Also verify >213-byte multi-route URLs (QR Versions 11..20) encode & decode cleanly
    const longPairUrl =
      'https://telos-home.example.com/pair?code=0123456789abcdef01234567&n=ndcg5mlqm3la&r=' +
      Buffer.from(
        JSON.stringify([
          'http://192.168.1.12:8787',
          'http://100.88.42.19:8787',
          'https://ndcg5mlqm3la.relay.telos-cloud.example.com',
          'https://backup-tunnel-long-domain.example.com',
        ]),
        'utf8',
      ).toString('base64url')
    assert.ok(Buffer.byteLength(longPairUrl, 'utf8') > 250)
    const longMatrix = encodeQrMatrix(longPairUrl)
    assert.equal(decodeQrMatrixWithJsQr(longMatrix), longPairUrl)
    // Verify strict priority ordering (LAN priority 10..15 < Public priority 40)
    for (let i = 1; i < pairBody.routes.length; i++) {
      assert.ok(pairBody.routes[i]!.priority >= pairBody.routes[i - 1]!.priority)
    }

    // Exchange one-time code without prior auth (simulating mobile app scan)
    const exRes = await app.inject({
      method: 'POST',
      url: '/api/auth/pair-exchange',
      payload: { code: pairBody.code },
    })
    assert.equal(exRes.statusCode, 200)
    const exBody = exRes.json() as {
      ok: boolean
      nodeId: string
      sessionCookieName: string
      sessionCookieValue: string
      routes: Array<{ kind: string }>
    }
    assert.equal(exBody.ok, true)
    assert.equal(exBody.nodeId, pairBody.nodeId)
    assert.match(exBody.sessionCookieValue, /^g1\./)

    // Reusing consumed code must fail
    const replay = await app.inject({
      method: 'POST',
      url: '/api/auth/pair-exchange',
      payload: { code: pairBody.code },
    })
    assert.equal(replay.statusCode, 400)

    // Returned SessionGrant works across routes (/api/network/routes)
    const routesRes = await app.inject({
      method: 'GET',
      url: '/api/network/routes',
      headers: { cookie: `telos_session=${encodeURIComponent(exBody.sessionCookieValue)}` },
    })
    assert.equal(routesRes.statusCode, 200)
  } finally {
    await app.close()
    config.home = prevHome
    config.workspace = prevWorkspace
    config.accessToken = prevToken
    config.lanEnabled = prevLan
    config.publicUrl = prevPub
    rmSync(dir, { recursive: true, force: true })
  }
})

test('direct local loopback desktop requests auto-bypass accessToken while Cloudflare, Relay, and LAN remain guarded', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'telos-local-owner-'))
  const prevHome = config.home
  const prevWorkspace = config.workspace
  const prevToken = config.accessToken
  const prevFlag = process.env.TELOS_TEST_LOCAL_BYPASS
  config.home = dir
  config.workspace = dir
  config.accessToken = 'secret-tunnel-pass'
  process.env.TELOS_TEST_LOCAL_BYPASS = '1'

  const store = new EventStore(join(dir, 'events.jsonl'), join(dir, 'snapshot.json'))
  const engine = new Engine(store)
  const app = await createServer(engine)

  try {
    // 1. Genuine local desktop loopback -> auto-authenticated without passcode
    const localStatus = await app.inject({
      method: 'GET',
      url: '/api/auth/status',
      headers: { host: 'localhost:8787' },
    })
    assert.deepEqual(localStatus.json(), { required: false, authenticated: true })

    const localSessions = await app.inject({
      method: 'GET',
      url: '/api/sessions',
      headers: { host: 'localhost:8787' },
    })
    assert.equal(localSessions.statusCode, 200)

    // 2. Cloudflare Tunnel request arriving over loopback -> MUST require auth
    const cfTunnel = await app.inject({
      method: 'GET',
      url: '/api/sessions',
      headers: {
        host: 'telos-home.example.com',
        'cf-connecting-ip': '203.0.113.8',
      },
    })
    assert.equal(cfTunnel.statusCode, 401)

    // 3. Spoofed localhost Host header through reverse proxy / Cloudflare -> MUST require auth
    const spoofedProxy = await app.inject({
      method: 'GET',
      url: '/api/sessions',
      headers: {
        host: 'localhost:8787',
        'x-forwarded-for': '203.0.113.9',
      },
    })
    assert.equal(spoofedProxy.statusCode, 401)

    // 4. Telos Relay tunnel request -> MUST require auth
    const relayReq = await app.inject({
      method: 'GET',
      url: '/api/sessions',
      headers: {
        host: 'localhost:8787',
        'x-telos-via-relay': '1',
      },
    })
    assert.equal(relayReq.statusCode, 401)

    // 5. LAN request from another device -> MUST require auth
    const lanReq = await app.inject({
      method: 'GET',
      url: '/api/sessions',
      remoteAddress: '192.168.1.58',
      headers: { host: '192.168.1.10:8787' },
    })
    assert.equal(lanReq.statusCode, 401)
  } finally {
    await app.close()
    if (prevFlag === undefined) delete process.env.TELOS_TEST_LOCAL_BYPASS
    else process.env.TELOS_TEST_LOCAL_BYPASS = prevFlag
    config.home = prevHome
    config.workspace = prevWorkspace
    config.accessToken = prevToken
    rmSync(dir, { recursive: true, force: true })
  }
})

test('route probes do not register devices, distinct clients behind one IP survive', async () => {
  const home = mkdtempSync(join(tmpdir(), 'telos-probes-'))
  const saved = { ...config }
  Object.assign(config, { home, workspace: home, accessToken: '' })
  const app = await createServer(new Engine(new EventStore()))
  try {
    const remoteAddress = '192.0.2.75'
    const headers = { 'user-agent': 'TelosMobile/2.0 (iPhone; iOS; Native SwiftUI)' }
    for (const url of ['/api/health', '/api/auth/status']) {
      assert.equal((await app.inject({ url, headers, remoteAddress })).statusCode, 200)
    }
    for (const id of ['one', 'two']) {
      await app.inject({ url: '/api/sessions', remoteAddress, headers: { ...headers, 'x-telos-client-id': id } })
    }
    const result = await app.inject({ url: '/api/devices' })
    assert.equal(result.json().devices.filter((d: { ip: string }) => d.ip === remoteAddress).length, 2)
  } finally {
    await app.close()
    Object.assign(config, saved)
    rmSync(home, { recursive: true, force: true })
  }
})
