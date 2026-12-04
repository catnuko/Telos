import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { resolveAppRoot, resolveHome, resolveWorkspace, resolveEnvFile } from '../src/daemon/paths'

test('desktop paths come from environment overrides', () => {
  const env = {
    TELOS_APP_ROOT: 'D:/apps/telos',
    TELOS_HOME: 'D:/data/telos',
    TELOS_WORKSPACE: 'D:/work/telos',
    TELOS_ENV_FILE: 'D:/data/telos/.env',
  }
  assert.equal(resolveAppRoot(env, 'D:/repo'), resolve('D:/apps/telos'))
  assert.equal(resolveHome(env, 'D:/repo'), resolve('D:/data/telos'))
  assert.equal(resolveWorkspace(env, 'D:/repo'), resolve('D:/work/telos'))
  assert.equal(resolveEnvFile('D:/data/telos', env), resolve('D:/data/telos/.env'))
})

test('cli defaults remain backward compatible', () => {
  assert.equal(resolveAppRoot({}, 'D:/repo'), resolve('D:/repo'))
  assert.equal(resolveWorkspace({}, 'D:/repo'), resolve('D:/repo'))
})

test('relative overrides resolve from the current working directory', () => {
  assert.equal(resolveHome({ TELOS_HOME: 'data/telos' }, 'D:/repo'), resolve('D:/repo/data/telos'))
  assert.equal(resolveWorkspace({ TELOS_WORKSPACE: 'work/telos' }, 'D:/repo'), resolve('D:/repo/work/telos'))
})
