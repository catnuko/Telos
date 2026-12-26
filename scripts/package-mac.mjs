import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'

if (process.platform !== 'darwin') {
  console.error('macOS DMG 只能在 macOS 上打包。')
  process.exit(1)
}

await import('./prepare-moli.mjs')
const root = process.cwd()
const architectures = process.argv.slice(2)
if (architectures.length === 0) architectures.push(process.arch)

const valid = architectures.every((arch) => (arch === 'arm64' || arch === 'x64') && arch === process.arch)
if (!valid) {
  console.error(`用法：node scripts/package-mac.mjs [${process.arch}]（另一架构请在对应 Mac 上构建）`)
  process.exit(1)
}

const env = {
  ...process.env,
  // 本地分发不签名；避免 electron-builder 自动寻找本机证书。
  CSC_IDENTITY_AUTO_DISCOVERY: 'false',
}
const builder = spawnSync(
  process.execPath,
  [join(root, 'node_modules', 'electron-builder', 'cli.js'), '--mac', 'dir', `--${process.arch}`],
  { cwd: root, env, stdio: 'inherit' },
)
if (builder.status !== 0) process.exit(builder.status ?? 1)

const arch = process.arch
const app = join(root, 'release', `mac-${arch}`, 'Telos.app')
if (!existsSync(app)) throw new Error(`找不到构建产物：${app}`)

const staging = join(root, 'release', 'dmg-root')
const artifact = join(root, 'release', `Telos-${version(root)}-${arch}.dmg`)
rmSync(staging, { recursive: true, force: true })
mkdirSync(staging, { recursive: true })
cpSync(app, join(staging, 'Telos.app'), { recursive: true, verbatimSymlinks: true })
symlinkSync('/Applications', join(staging, 'Applications'), 'dir')

const result = spawnSync(
  'hdiutil',
  ['create', '-volname', 'Telos', '-srcfolder', staging, '-ov', '-format', 'UDZO', artifact],
  { cwd: root, stdio: 'inherit' },
)
rmSync(staging, { recursive: true, force: true })
if (result.status !== 0) process.exit(result.status ?? 1)

console.log(`未签名 DMG 已生成：${artifact}`)

function version(root) {
  return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
}
