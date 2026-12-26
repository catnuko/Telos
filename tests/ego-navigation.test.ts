import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { writeFileSync, mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { workerSource } from '../src/daemon/ego/worker.mjs'

test('new installations use Moli, existing choices and explicit opt-out persist', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'telos-navigation-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  process.env.TELOS_HOME = dir
  process.env.TELOS_ENV_FILE = join(dir, '.env')
  process.env.TELOS_WORKSPACE = join(dir, 'workspace')
  const { config } = await import('../src/daemon/config')
  assert.equal(config.home, dir)
  const { preferences, savePreferences, inspectBrowser } = await import('../src/daemon/ego/settings')
  const { browserOpen } = await import('../src/daemon/browser')
  const scope = { sessionId: 'test', runId: 'test' }
  assert.equal(preferences().profile, '@moli')
  savePreferences({ ...preferences(), profile: '' })
  await assert.rejects(browserOpen('https://any.example', scope), /停用/)
  await assert.rejects(browserOpen('file:///test', scope), /http/)
  await assert.rejects(browserOpen('https://name:pass@sample.example/', scope), /用户名/)
  const prefs = { profile: 'personal', autoStart: false, idleMinutes: 7, quality: 70 }
  const file = join(dir, 'ego-browser.json')
  for (const origins of [[], ['https://a.example']]) {
    const legacy = { ...prefs, origins }
    writeFileSync(file, JSON.stringify(legacy))
    assert.deepEqual(preferences(), prefs)
    assert.deepEqual(savePreferences(legacy), prefs)
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), prefs)
  }
  assert.deepEqual(savePreferences(prefs), prefs)
  assert.deepEqual((await inspectBrowser()).prefs, { ...prefs, origins: [] })
  const draft = { ...prefs, profile: '@moli', idleMinutes: 11 }
  assert.equal((await inspectBrowser(false, draft)).engine, 'moli')
  await assert.rejects(inspectBrowser(true, { ...draft, profile: '' }))
  await assert.rejects(inspectBrowser(true, { ...draft, quality: 0 }))
  assert.deepEqual(preferences(), prefs)
  assert.throws(() => savePreferences({ ...prefs, quality: 0 }))
})

function fakeBrowser(available = [{ id: 'personal', isDefault: true }]) {
  let url = 'about:blank'
  let login = false
  let owner = 'agent'
  const page = {
    label: 'p1',
    url: () => url,
    goto: (target: string) => { url = target },
    snapshot: () => '[ref=1] link "Next"',
    evaluate: (fn: Function) => fn.toString().includes('location.origin')
      ? { origin: new URL(url).origin, title: 'Test', stamp: '1', login } : 'Page body',
    click: () => assert.fail('must not click a stale target'),
  }
  const task = {
    spaceId: 1, name: 'test', newPage: () => page, page: () => page,
    tabs: () => [{ label: page.label, openedBy: 'agent', url }],
  }
  const dispatch = runInNewContext(workerSource + '\ndispatch', {
    URL, profiles: () => available,
    listTaskSpaces: () => [{ id: 1, name: task.name, profileId: 'personal', ownership: owner }],
    createTaskSpace: () => task, useTaskSpace: () => task,
  })
  return {
    dispatch,
    navigate: (to: string) => { url = to },
    login: () => { login = true },
    takeover: () => { owner = 'agentDelegatedToUser' },
  }
}

test('the marked default wins over ordering and unavailable overrides never silently switch accounts', async () => {
  const available = [{ id: 'other', isDefault: false }, { id: 'personal', isDefault: true }]
  const start = (profile: string) => fakeBrowser(available).dispatch({ op: 'start', name: 'test', profile })
  assert.equal((await start('@default')).profile, 'personal')
  await assert.rejects(start('deleted'), /PROFILE_UNAVAILABLE/)
  available[1].isDefault = false
  await assert.rejects(start('@default'), /PROFILE_UNAVAILABLE/)
  assert.equal((await start('personal')).profile, 'personal')
})

test('cross-site redirects refresh references, retain login handoff and enforce ownership', async () => {
  const b = fakeBrowser()
  await assert.rejects(b.dispatch({ op: 'start', name: 'test', profile: '' }), /PROFILE_UNAVAILABLE/)
  await b.dispatch({ op: 'start', name: 'test', profile: 'personal' })
  const first = await b.dispatch({ op: 'open', url: 'https://search.example/?q=test' })
  assert.match(first.summary, /@e1/)
  b.navigate('http://docs.example:8080/result')
  await assert.rejects(b.dispatch({ op: 'act', action: 'click', ref: '@e1' }), /STALE_REF/)
  const second = await b.dispatch({ op: 'snapshot' })
  assert.equal(second.url, 'http://docs.example:8080/result')
  assert.match(second.summary, /@e2/)
  b.login()
  assert.match((await b.dispatch({ op: 'snapshot' })).summary, /接管/)
  b.takeover()
  await assert.rejects(b.dispatch({ op: 'snapshot' }), /USER_IN_CONTROL/)
})

test('resuming a task allows new sites while rejecting unsafe URLs before and after navigation', async () => {
  const b = fakeBrowser()
  await b.dispatch({ op: 'resume', name: 'test', id: 1, profile: 'personal', label: 'p1', nextRef: 3 })
  for (const url of ['https://a.example/', 'https://b.example/']) {
    assert.equal((await b.dispatch({ op: 'open', url })).url, url)
  }
  for (const url of ['file:///test', 'javascript:void(0)', 'data:text/plain,test', 'https://user@a.example/']) {
    await assert.rejects(b.dispatch({ op: 'open', url }), /INVALID_PAGE_URL/)
    b.navigate(url)
    await assert.rejects(b.dispatch({ op: 'snapshot' }), /INVALID_PAGE_URL/)
  }
})
