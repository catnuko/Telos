import http from 'node:http'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { connectEgo, serve } from '../../src/daemon/ego/transport.mjs'
import { Frames } from '../../src/daemon/ego/frames.mjs'
import { SpaceControl } from '../../src/daemon/ego/control.mjs'
import { probeDispatch } from './worker.mjs'

const exec = promisify(execFile)
const [sim, mode, profile] = process.argv.slice(2)
if (!sim || !['--fixture', '--authorized-profile'].includes(mode) || !profile)
  throw Error('Expected simulator ID and --fixture DIR or --authorized-profile PROFILE_ID')
const live = mode === '--authorized-profile'
const suffix = randomUUID().slice(0, 12)
const mobile = '/' + randomUUID()
const sitePath = '/site-' + suffix
const frames = new Frames()
const control = new SpaceControl()
const events = []
const rpc = live
  ? connectEgo('ego-browser', probeDispatch.toString() + '\nconst dispatch=probeDispatch\n' + serve)
  : null
let completed = false
async function call(op, args = {}) {
  if (rpc) return rpc.call({ ...args, op })
  if (op === 'frame')
    return readFileSync(profile + '/' + (events.includes('scroll') ? 'after' : 'before') + '.jpg', 'base64')
  return { fixture: true }
}

const server = http.createServer(async (req, res) => {
  const path = req.url
  res.setHeader('Cache-Control', 'no-store')
  if (live && (path === sitePath + '/fixture' || path === sitePath + '/task')) {
    res.setHeader('Content-Type', 'text/html;charset=utf-8')
    if (path.endsWith('/fixture')) {
      // Only a disposable test-site flag. No account credentials or cookie API.
      res.setHeader(
        'Set-Cookie',
        'probe' + suffix + '=yes; HttpOnly; SameSite=Strict; Max-Age=60; Path=' + sitePath,
      )
      return res.end('<title>Telos mock account</title>Test user')
    }
    if (!req.headers.cookie?.split(/;\s*/).includes('probe' + suffix + '=yes')) return res.end('Not signed in')
    return res.end(
      '<title>Telos</title><body style="height:400vh"><h1 id="shared">Telos test account</h1><input style="position:absolute;left:10vw;top:15vh;width:60vw;height:20vh;font-size:32px"><script>document.onkeydown=e=>{if(e.key==="Enter"){document.title="Telos SPA";document.body.style.background="lightblue"}}</script></body>',
    )
  }
  try {
    if (path === mobile + '/frame' && req.method === 'GET') {
      const start = performance.now()
      const frame = await control.run('viewer', () =>
        frames.read(
          () => events.length,
          async () => Buffer.from(await call('frame'), 'base64'),
        ),
      )
      console.log('frame request ms', Math.round(performance.now() - start), 'bytes', frame.data.length)
      res.setHeader('Content-Type', 'image/jpeg')
      return res.end(frame.data)
    }
    if (path !== mobile + '/action' || req.method !== 'POST') return res.writeHead(404).end()
    let s = ''
    for await (const chunk of req) {
      s += chunk
      if (s.length > 1024) throw Error('TOO_LARGE')
    }
    const data = JSON.parse(s)
    const { action } = data
    if (action === 'takeover') {
      await control.transfer('agent', 'mobile', () => true)
      await assert.rejects(
        control.run('agent', () => assert.fail()),
        /CONTROL_CHANGED/,
      )
    } else if (action === 'handback') {
      const status = await control.transfer('mobile', 'agent', () => call('verify'))
      if (live) assert.ok(status.resumed && status.refs)
      await control.run('agent', () => call('snapshot'))
      completed = true
    } else {
      assert.ok(['click', 'type', 'scroll', 'key'].includes(action))
      if (action === 'click') assert.ok(data.xRatio === 0.25 && data.yRatio === 0.25)
      if (action === 'type') assert.equal(data.text, '远程输入测试')
      if (action === 'key') assert.equal(data.key, 'Enter')
      if (action === 'scroll' && !completed) assert.equal(data.deltaY, 360)
      await control.run('mobile', () => call(action, data))
      frames.interact()
    }
    events.push(action)
    return res.end('{}')
  } catch (err) {
    if (err.message !== 'CONTROL_CHANGED') console.error('check failed', err.message)
    return res.writeHead(err.message === 'CONTROL_CHANGED' ? 409 : 500).end()
  }
})
try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  if (live) {
    const start = performance.now()
    const status = await call('open', { site: base + sitePath, profile, suffix })
    assert.ok(status.shared && status.separate)
    console.log('Two spaces, shared mock login, elapsed ms', Math.round(performance.now() - start))
    const snap = await call('snapshot')
    assert.ok(snap.refs && snap.ready)
  }
  const { stdout } = await exec('xcrun', ['simctl', 'launch', '--console', sim, 'ai.telos.check.ego'], {
    env: { ...process.env, SIMCTL_CHILD_PROBE_BASE: base + mobile },
    timeout: 55000,
  })
  console.log(stdout)
  assert.ok(completed && stdout.includes('PROBE PASS'))
  assert.deepEqual(events, ['takeover', 'click', 'type', 'key', 'scroll', 'handback'])
  console.log(live ? 'PASS Ego Lite + simulator' : 'PASS simulator fixture only')
} finally {
  try {
    if (rpc) await call('finish')
  } finally {
    rpc?.close()
    server.close()
    server.closeAllConnections()
  }
}
