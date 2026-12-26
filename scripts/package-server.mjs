import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { prepareMoli } from './moli-runtime.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
process.chdir(root)
// The normal artifact works without lifecycle scripts, GitHub or npm access on the server.
// --native is only for smoke testing the same package on the build host.
const native = process.argv.includes('--native')
const os = native ? process.platform : 'linux'
const cpu = native ? [process.arch] : ['x64', 'arm64']
const output = resolve(process.env.TELOS_PACK_DIR || (native ? 'release/server/native' : 'release/server'))
const stage = mkdtempSync(join(tmpdir(), 'telos-pack-'))
const command = (exe, args, cwd) => execFileSync(exe, args, { cwd, stdio: 'inherit' })
try {
  mkdirSync(output, { recursive: true })
  for (const name of ['package.json', 'package-lock.json', 'README.md']) {
    copyFileSync(join('server', name), join(stage, name))
  }
  for (const name of ['LICENSE', 'NOTICE']) copyFileSync(name, join(stage, name))
  command('npm', ['ci', '--ignore-scripts', '--no-fund', '--no-audit', '--prefer-offline'], stage)
  const pkg = JSON.parse(readFileSync(join(stage, 'package.json'), 'utf8'))
  const app = JSON.parse(readFileSync('package.json', 'utf8'))
  for (const [dep, version] of Object.entries(pkg.dependencies)) {
    const installed = JSON.parse(readFileSync(join('node_modules', dep, 'package.json'), 'utf8')).version
    if (version !== installed) throw Error('请同步 server 依赖版本：' + dep + ' ' + installed)
  }
  Object.assign(pkg, { os: [os], cpu, version: app.version })
  if (os === 'linux') pkg.libc = ['glibc']
  delete pkg.private
  writeFileSync(join(stage, 'package.json'), JSON.stringify(pkg, null, 2) + '\n')
  command(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--outDir', join(stage, 'dist/web')], root)
  const shared = { platform: 'node', target: 'node22', bundle: true, format: 'esm', packages: 'external' }
  await build({ ...shared, entryPoints: ['src/daemon/main.ts'], outfile: join(stage, 'dist/daemon.js') })
  await build({ ...shared, entryPoints: ['server/cli.mjs'], outfile: join(stage, 'bin/telos.mjs') })
  chmodSync(join(stage, 'bin/telos.mjs'), 0o755)
  mkdirSync(join(stage, 'runtime'))
  for (const arch of cpu) {
    const target = os + '-' + arch
    const dest = join(stage, 'runtime', target)
    prepareMoli(target, dest, process.env.MOLI_ARCHIVE_DIR)
    chmodSync(join(dest, 'moli'), 0o755)
  }
  command('npm', ['pack', '--ignore-scripts', '--silent', '--pack-destination', output], stage)
} finally {
  rmSync(stage, { recursive: true, force: true })
}
