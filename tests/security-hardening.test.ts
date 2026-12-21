import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resetSessionGrantsForTest } from '../src/daemon/auth'
import { resetClientsForTest } from '../src/daemon/clients'
import { config } from '../src/daemon/config'
import { Engine } from '../src/daemon/engine'
import { createServer } from '../src/daemon/server'
import { EventStore } from '../src/daemon/store'

test('attachments force download & sandbox CSP for HTML/SVG, block malformed cookies, revoke logout grants, and block cross-origin /ws', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'telos-sec-'))
  const prevHome = config.home
  const prevWorkspace = config.workspace
  const prevToken = config.accessToken
  config.home = dir
  config.workspace = dir
  config.accessToken = 'sec-pass-2026'
  resetSessionGrantsForTest()
  resetClientsForTest()

  const store = new EventStore(join(dir, 'events.jsonl'), join(dir, 'snapshot.json'))
  const engine = new Engine(store)
  const app = await createServer(engine)

  try {
    const auth = { authorization: 'Bearer sec-pass-2026' }

    // 1. HTML / SVG attachments must NOT render inline (XSS prevention)
    const upHtml = await app.inject({
      method: 'POST',
      url: '/api/attachments',
      headers: auth,
      payload: {
        name: 'xss.html',
        mimeType: 'text/html',
        dataBase64: Buffer.from('<script>alert(1)</script>').toString('base64'),
      },
    })
    assert.equal(upHtml.statusCode, 201)
    const htmlAtt = upHtml.json() as { id: string }

    const getHtml = await app.inject({
      method: 'GET',
      url: `/api/attachments/${htmlAtt.id}`,
      headers: auth,
    })
    assert.equal(getHtml.statusCode, 200)
    assert.match(String(getHtml.headers['content-disposition']), /^attachment;/)
    assert.match(String(getHtml.headers['content-security-policy']), /sandbox/)
    assert.equal(getHtml.headers['x-content-type-options'], 'nosniff')

    // 2. Malformed percent-encoded cookie returns 401 cleanly instead of 500 URIError
    const badCookie = await app.inject({
      method: 'GET',
      url: '/api/sessions',
      headers: { cookie: 'telos_session=%E0%A4%A' },
    })
    assert.equal(badCookie.statusCode, 401)

    // 3. Logout revokes server-side SessionGrant immediately
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { token: 'sec-pass-2026' },
    })
    assert.equal(login.statusCode, 200)
    const cookiePair = String(login.headers['set-cookie']).split(';')[0]!

    const beforeLogout = await app.inject({
      method: 'GET',
      url: '/api/sessions',
      headers: { cookie: cookiePair },
    })
    assert.equal(beforeLogout.statusCode, 200)

    await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: cookiePair },
    })

    const replayAfterLogout = await app.inject({
      method: 'GET',
      url: '/api/sessions',
      headers: { cookie: cookiePair },
    })
    assert.equal(replayAfterLogout.statusCode, 401)

    // 4. Cross-site WebSocket Origin is rejected with 403
    const evilWs = await app.inject({
      method: 'GET',
      url: '/ws',
      headers: {
        host: 'localhost:8787',
        origin: 'https://evil-attacker.example.com',
      },
    })
    assert.equal(evilWs.statusCode, 403)
  } finally {
    await app.close()
    config.home = prevHome
    config.workspace = prevWorkspace
    config.accessToken = prevToken
    resetSessionGrantsForTest()
    resetClientsForTest()
    rmSync(dir, { recursive: true, force: true })
  }
})
