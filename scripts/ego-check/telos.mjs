import assert from 'node:assert/strict'
import http from 'node:http'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
if (process.argv[3] !== '--authorized-default' || !process.argv[2])
  throw Error('Expected simulator id and explicit --authorized-default')
const isolated = mkdtempSync(join(tmpdir(), 'telos-ego-check-'))
process.env.TELOS_HOME = isolated
process.env.TELOS_WORKSPACE = join(isolated, 'ws')
process.env.TELOS_ENV_FILE = join(isolated, '.env')
const { Engine } = await import('../../src/daemon/engine.ts')
const { createServer } = await import('../../src/daemon/server.ts')
const { config } = await import('../../src/daemon/config.ts')
const b = await import('../../src/daemon/browser.ts')
const { inspectBrowser } = await import('../../src/daemon/ego/settings.ts')
assert.equal(config.home, isolated)
config.accessToken = ''
const site = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html;charset=utf-8')
  if (req.url === '/expired') return res.end('<input type=password>')
  res.end(
    '<title>Telos</title><body style="height:400vh"><h1 id="shared">Telos test account</h1><input style="position:absolute;left:10vw;top:15vh;width:60vw;height:20vh;font-size:32px"><script>document.onkeydown=e=>{if(e.key==="Enter"){document.title="Telos SPA";document.body.style.background="lightblue"}}</script></body>',
  )
})
await new Promise((r) => site.listen(0, '127.0.0.1', r))
const url = 'http://127.0.0.1:' + site.address().port
const a = { sessionId: 's1', runId: 'a' }
const schedule = { sessionId: 's1', runId: 'schedule01', isBackground: true }
const app = await createServer(new Engine())
const base = await app.listen({ port: 0, host: '127.0.0.1' })
const post = async (path, data) => {
  const r = await fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  })
  if (!r.ok) throw Error(await r.text())
  return r.json()
}
try {
  const { profiles } = await inspectBrowser(true)
  assert.equal(
    profiles.length,
    1,
    'This integration check only runs with a single, explicitly authorized default Profile',
  )
  await post('/api/settings/browser', {
    profile: profiles[0].id,
    autoStart: false,
    idleMinutes: 3,
    quality: 65,
  })
  await assert.rejects(b.browserOpen('file:///test', a), /http/)
  const opened = await b.browserOpen(url, a)
  assert.match(opened, /@e1/)
  const id = b.getLiveBrowserState().taskId
  console.log('profile-only open OK')
  const action = (d) => post('/api/live/browser/action', { taskId: id, ...d })
  await assert.rejects(action({ action: 'type', text: 'denied' }))
  await assert.rejects(action({ action: 'takeover', taskId: 'wrong' }))
  const sim = process.argv[2]
  const { stdout } = await promisify(execFile)(
    'xcrun',
    ['simctl', 'launch', '--console', sim, 'ai.telos.check.ego'],
    {
      env: { ...process.env, SIMCTL_CHILD_PROBE_BASE: base + '/api/live/browser', SIMCTL_CHILD_PROBE_TASK: id },
      timeout: 45000,
    },
  )
  console.log(stdout)
  assert.match(stdout, /PROBE PASS/)
  const resumed = await b.browserAct({ action: 'snapshot' }, a)
  assert.match(resumed, /Telos SPA/)
  assert.match(resumed, /远程输入测试/)
  await assert.rejects(b.browserAct({ action: 'click', ref: '@e1' }, a))
  console.log('resume + stale refs OK')
  await b.browserOpen(url + '/expired', schedule)
  assert.equal(b.getLiveBrowserState().tasks.length, 2)
  const side = b.getLiveBrowserState().tasks.find((t) => t.id !== id)
  assert.equal(b.chooseTask(side.id).needsVerification, true)
  assert.equal(b.chooseTask(id).title, 'Telos SPA')
  await b.reapBrowserTasks(Date.now() + 190000)
  assert.equal(b.getLiveBrowserState().tasks.length, 2)
  b.browserRunEnded(schedule.runId)
  await b.reapBrowserTasks(Date.now() + 190000)
  assert.equal(b.getLiveBrowserState().tasks.length, 1)
  console.log('scheduled scope, login and idle test OK')
  await action({ action: 'takeover' })
  b.browserRunEnded(a.runId)
  await b.reapBrowserTasks(Date.now() + 190000)
  assert.equal(b.getLiveBrowserState().active, true)
  await assert.rejects(b.browserAct({ action: 'reload' }, a))
  await action({ action: 'handback' })
  await b.browserClose(a)
  assert.equal(b.getLiveBrowserState().active, false)
  console.log('PASS real Telos, simulator and Ego Lite')
} finally {
  await b.shutdownBrowser()
  await app.close()
  site.close()
  site.closeAllConnections()
  rmSync(isolated, { recursive: true, force: true })
}
