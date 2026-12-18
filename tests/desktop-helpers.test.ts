import test from 'node:test'
import assert from 'node:assert/strict'
import { daemonUrl, restartDelayMs } from '../desktop/desktop-helpers'

test('daemon URL uses IPv4 loopback', () => {
  assert.equal(daemonUrl(8788), 'http://127.0.0.1:8788')
})

test('restart backoff is bounded', () => {
  assert.equal(restartDelayMs(0), 500)
  assert.equal(restartDelayMs(10), 8000)
})

