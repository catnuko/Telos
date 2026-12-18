import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { config } from '../src/daemon/config'
import { Engine } from '../src/daemon/engine'
import { createServer } from '../src/daemon/server'
import { EventStore } from '../src/daemon/store'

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
