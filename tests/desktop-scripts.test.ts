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
  assert.equal(pkg.scripts?.['package:mac'], 'pnpm build:desktop && node scripts/package-mac.mjs')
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

test('macOS packaging launcher exists and disables automatic signing', () => {
  assert.equal(existsSync('scripts/package-mac.mjs'), true)
  const source = readFileSync('scripts/package-mac.mjs', 'utf8')
  assert.match(source, /--mac', 'dir/)
  assert.match(source, /CSC_IDENTITY_AUTO_DISCOVERY: 'false'/)
  assert.match(source, /hdiutil/)
})

test('windows packaging also creates a portable zip', () => {
  const source = readFileSync('scripts/package-win.mjs', 'utf8')
  assert.match(source, /Compress-Archive/)
  assert.match(source, /Telos-\$\{version\}-win64\.zip/)
})

test('desktop main process sets real dolphin icon on macOS Dock and BrowserWindow in dev & prod', () => {
  assert.equal(existsSync('assets/icon-dock.png'), true)
  const mainSrc = readFileSync('desktop/main.ts', 'utf8')
  assert.match(mainSrc, /app\.dock\.setIcon/)
  assert.match(mainSrc, /icon-dock\.png/)
  assert.match(mainSrc, /windowIcon \? \{ icon: windowIcon \}/)
})
