// Exercise the packed artifact without a real profile, existing service, or API key.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

if (!process.argv[2]) throw Error('Usage: node scripts/test-server.mjs ./package.tgz')
const stage = mkdtempSync(join(tmpdir(), 'telos-smoke-'))
const probe = createServer()
probe.listen(0, '127.0.0.1')
await once(probe, 'listening')
const port = String(probe.address().port)
await new Promise((resolve) => probe.close(resolve))
const base = 'http://127.0.0.1:' + port
const cli = join(stage, 'bin/telos')
const home = join(stage, '.telos')
const opts = {
  cwd: stage,
  env: { PATH: process.env.PATH, HOME: stage, TELOS_HOME: home, TELOS_VAULT_BACKEND: 'file' },
  encoding: 'utf8',
  timeout: 90000,
}
const run = (...argv) => execFileSync(cli, argv, opts)
let child
try {
  execFileSync(
    'npm',
    [
      'install',
      '-g',
      '--prefix',
      stage,
      '--offline',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      resolve(process.argv[2]),
    ],
    opts,
  )
  run('init', '--port', port, '--public-url', 'https://test.invalid')
  const file = join(home, 'server.env')
  const original = readFileSync(file, 'utf8')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  run('init')
  assert.ok(original === readFileSync(file, 'utf8'))
  child = spawn(cli, ['run'], { cwd: stage, env: opts.env, stdio: ['ignore', 'ignore', 'inherit'] })
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(base + '/api/health')).ok) break
    } catch {}
    if (child.exitCode !== null || i === 99) throw Error('Telos failed to start')
    await wait(100)
  }
  run('doctor')
  assert.ok(run('pair').includes('https://test.invalid/pair?'))
  const token = original.match(/^TELOS_ACCESS_TOKEN=(.+)$/m)[1]
  const headers = { authorization: 'Bearer ' + token, 'user-agent': 'Telos server self-check' }
  const api = async (path, body) => {
    const response = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: body ? { ...headers, 'content-type': 'application/json' } : headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(25000),
      redirect: 'error',
    })
    if (!response.ok) throw Error(path + ' ' + response.status + ' ' + (await response.json()).error)
    return response
  }
  const { code } = await (await api('/api/auth/pair-code', {})).json()
  const exchange = () =>
    fetch(base + '/api/auth/pair-exchange', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code }),
    })
  const paired = await exchange()
  assert.equal(paired.status, 200)
  const cookie = paired.headers.get('set-cookie').split(';')[0]
  assert.equal((await fetch(base + '/api/settings/browser', { headers: { cookie } })).status, 200)
  assert.equal((await exchange()).status, 400)
  assert.equal(
    (
      await fetch(base + '/api/settings', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: '{"accessToken":""}',
      })
    ).status,
    400,
  )
  console.log('One-time pairing and authentication OK')
  assert.equal((await fetch(base + '/api/live/browser')).status, 401)
  assert.match(await (await fetch(base + '/')).text(), /Telos/i)
  console.log('Web UI and anonymous rejection OK')
  const start = await (await api('/api/live/browser')).json()
  assert.equal(start.active, false)
  let taskId
  const act = async (action, payload = {}) =>
    (await api('/api/live/browser/action', { taskId, action, ...payload })).json()
  try {
    const opened = await act('open', { url: 'https://example.com/' })
    taskId = opened.taskId
    assert.ok(taskId)
    console.log('Opened', opened.title, opened.controlMode)
    assert.match(opened.title, /Example Domain/i)
    const getFrame = async () => {
      for (let i = 0; i < 8; i++) {
        const res = await api('/api/live/browser/frame?taskId=' + taskId + '&clientSeq=-1&quality=70')
        if (res.status === 204) {
          await wait(350)
          continue
        }
        const bytes = Buffer.from(await res.arrayBuffer())
        assert.equal(bytes.readUInt16BE(0), 0xffd8)
        console.log('JPEG', bytes.length, 'frame seq', res.headers.get('x-telos-frame-seq'))
        return bytes
      }
      throw Error('No frames')
    }
    await getFrame()
    assert.equal((await act('handback')).controlMode, 'agent')
    assert.equal((await act('takeover')).controlMode, 'user')
    await act('scroll', { deltaY: 300 })
    await act('click', { xRatio: 0.05, yRatio: 0.1 })
    await getFrame()
    assert.equal((await act('handback')).controlMode, 'agent')
    console.log('Takeover, click, scroll, handback OK')
  } finally {
    if (taskId) await act('close')
  }
  assert.equal((await (await api('/api/live/browser')).json()).active, false)
  console.log('Browser closed OK')
} finally {
  if (child?.exitCode === null && !child.signalCode) {
    const exit = once(child, 'exit')
    child.kill('SIGTERM')
    const force = setTimeout(() => child.kill('SIGKILL'), 7000)
    await exit
    clearTimeout(force)
  }
  rmSync(stage, { recursive: true, force: true })
}
