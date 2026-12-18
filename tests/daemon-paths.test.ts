import test from 'node:test'
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { resolveAppRoot, resolveHome, resolveWorkspace, resolveEnvFile } from '../src/daemon/paths'

const REPO = resolve('/telos-test/repo')
const APP = resolve('/telos-test/apps/telos')
const DATA = resolve('/telos-test/data/telos')
const WORK = resolve('/telos-test/work/telos')
const ENV = join(DATA, '.env')

test('desktop paths come from environment overrides', () => {
  const env = {
    TELOS_APP_ROOT: APP,
    TELOS_HOME: DATA,
    TELOS_WORKSPACE: WORK,
    TELOS_ENV_FILE: ENV,
  }
  assert.equal(resolveAppRoot(env, REPO), APP)
  assert.equal(resolveHome(env, REPO), DATA)
  assert.equal(resolveWorkspace(env, REPO), WORK)
  assert.equal(resolveEnvFile(DATA, env), ENV)
})

test('cli defaults remain backward compatible', () => {
  assert.equal(resolveAppRoot({}, REPO), REPO)
  assert.equal(resolveWorkspace({}, REPO), REPO)
})

test('relative overrides resolve from the current working directory', () => {
  assert.equal(resolveHome({ TELOS_HOME: 'data/telos' }, REPO), resolve(REPO, 'data/telos'))
  assert.equal(resolveWorkspace({ TELOS_WORKSPACE: 'work/telos' }, REPO), resolve(REPO, 'work/telos'))
})
