// Opt-in integration test. Uses a disposable Telos home and a public example page.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const dir = mkdtempSync(join(tmpdir(), 'telos-moli-smoke-'))
process.env.TELOS_HOME = dir
process.env.TELOS_ENV_FILE = join(dir, '.env')
process.env.TELOS_WORKSPACE = join(dir, 'workspace')
const b = await import('../src/daemon/browser.ts')
const { inspectBrowser, preferences } = await import('../src/daemon/ego/settings.ts')
try {
  const status = await inspectBrowser(true)
  assert.equal(status.engine, 'moli')
  console.log('Moli', status.version)
  const a = { runId: 'one', sessionId: 'one' },
    other = { runId: 'two', sessionId: 'two' }
  assert.match(await b.browserOpen('https://example.com/', a), /Example Domain/)
  const taskId = b.getLiveBrowserState().taskId
  const frame = await b.getLiveBrowserFrame(taskId)
  assert.equal(frame.data.readUInt16BE(0), 0xffd8)
  console.log('JPEG', frame.data.length)
  await b.performLiveBrowserAction({ action: 'takeover', taskId }, 'phone')
  await assert.rejects(b.browserAct({ action: 'snapshot' }, a))
  await b.performLiveBrowserAction({ action: 'handback', taskId }, 'phone')
  assert.match(await b.browserAct({ action: 'snapshot' }, a), /Example Domain/)
  await b.browserOpen('https://example.com/', other)
  assert.equal(b.getLiveBrowserState().tasks.length, 2)
  assert.throws(() => b.updateBrowserSettings({ ...preferences(), profile: '' }))
  await b.browserClose(other)
  assert.match(await b.browserAct({ action: 'snapshot' }, a), /Example Domain/)
  await b.browserClose(a)
  assert.equal((await inspectBrowser()).running, false)
  for (const profile of ['@default', '', '@moli']) {
    b.updateBrowserSettings({ ...preferences(), profile })
    assert.equal((await inspectBrowser()).engine, profile === '@default' ? 'ego' : profile ? 'moli' : 'off')
  }
  console.log('PASS: takeover, handback, concurrent tasks, shutdown, switching')
} finally {
  await b.shutdownBrowser()
  rmSync(dir, { recursive: true, force: true })
}
