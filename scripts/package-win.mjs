import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const temp = join(root, 'release', 'tmp')
mkdirSync(temp, { recursive: true })

const result = spawnSync(
  process.execPath,
  [join(root, 'node_modules', 'electron-builder', 'cli.js'), '--win', 'nsis', '--x64'],
  {
    cwd: root,
    env: { ...process.env, TEMP: temp, TMP: temp },
    stdio: 'inherit',
  },
)

if (result.status !== 0) process.exit(result.status ?? 1)

const zip = join(root, 'release', 'Telos-0.1.0-win64.zip')
const compressed = spawnSync(
  'powershell',
  [
    '-NoProfile',
    '-Command',
    `Compress-Archive -Path '${join(root, 'release', 'win-unpacked', '*')}' -DestinationPath '${zip}' -Force`,
  ],
  { cwd: root, stdio: 'inherit' },
)

if (compressed.status !== 0) {
  console.error('便携版 ZIP 生成失败')
  process.exit(compressed.status ?? 1)
}

console.log(`便携版已生成：${zip}`)
