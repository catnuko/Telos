import test from 'node:test'
import assert from 'node:assert/strict'
import { getDesktopApi } from '../src/web/desktop'

test('desktop api is absent in a normal browser', () => {
  assert.equal(getDesktopApi(), null)
})

test('desktop api returns the preload bridge when present', () => {
  const api = {
    installOpencode: async () => ({ ok: true, output: 'installed' }),
    chooseOpencode: async () => ({ ok: true, output: 'selected' }),
  }
  Object.defineProperty(globalThis, 'window', { value: { telosDesktop: api }, configurable: true })
  try {
    assert.equal(getDesktopApi(), api)
  } finally {
    Reflect.deleteProperty(globalThis, 'window')
  }
})
