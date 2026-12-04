import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'

const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
  scripts?: Record<string, string>
}

test('desktop scripts are registered', () => {
  assert.match(pkg.scripts?.['dev:desktop'] ?? '', /concurrently/)
  assert.match(pkg.scripts?.['dev:desktop'] ?? '', /scripts\/run-electron\.mjs/)
  assert.equal(pkg.scripts?.['build:desktop'], 'pnpm build:web && pnpm build:daemon && node scripts/build-desktop.mjs')
  assert.equal(pkg.scripts?.['package:win'], 'pnpm build:desktop && node scripts/package-win.mjs')
})

test('electron development launcher exists', () => {
  assert.equal(existsSync('scripts/run-electron.mjs'), true)
})

test('windows packaging launcher exists', () => {
  assert.equal(existsSync('scripts/package-win.mjs'), true)
})

test('electron launcher clears node-only mode', () => {
  const source = readFileSync('scripts/run-electron.mjs', 'utf8')
  assert.match(source, /delete env\.ELECTRON_RUN_AS_NODE/)
})

test('windows packaging also creates a portable zip', () => {
  const source = readFileSync('scripts/package-win.mjs', 'utf8')
  assert.match(source, /Compress-Archive/)
  assert.match(source, /Telos-0\.1\.0-win64\.zip/)
})
