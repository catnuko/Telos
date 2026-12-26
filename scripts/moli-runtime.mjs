import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const version = '1.1.36'
const builds = {
  'darwin-arm64': [
    'aarch64-apple-darwin.tar.gz',
    '8343ecb09b557a61b0280a32c82bb94d11d218d2d4a7f17277a5e882ce6dc881',
  ],
  'darwin-x64': ['x86_64-apple-darwin.tar.gz', '7a7835b10ec7273a62c0675861b2d93bcd06982c5e143615517d8db8844bb937'],
  'win32-x64': ['x86_64-pc-windows-msvc.zip', 'f0f9032cc0ad5eb3fb898164193140c853bb908629440ce3475a6ab36ffc55af'],
  'linux-x64': [
    'x86_64-unknown-linux-gnu.tar.gz',
    '3bdd6a56f6f2a3c26c96efc4e3abfa2603ea8b48e51f732f20cd4ae564045efa',
  ],
  'linux-arm64': [
    'aarch64-unknown-linux-gnu.tar.gz',
    'dc82058bb7915ad835a3871e6c99a792047f708f1373414e64d0fcb48b25c58b',
  ],
}
export function prepareMoli(target, out, archiveDir) {
  const windows = target.startsWith('win32-')
  const [file, digest] = builds[target] ?? []
  if (!file) throw Error('Moli 暂不支持此架构')
  const tmp = mkdtempSync(join(tmpdir(), 'telos-runtime-'))
  try {
    const archive = archiveDir
      ? join(archiveDir, 'moli-' + file)
      : process.env.MOLI_ARCHIVE || join(tmp, 'moli-' + file)
    if (!archiveDir && !process.env.MOLI_ARCHIVE)
      execFileSync(
        process.platform === 'win32' ? 'curl.exe' : 'curl',
        [
          '-fsSL',
          '--retry',
          '3',
          '--max-time',
          '300',
          '-o',
          archive,
          'https://github.com/lexmount/moli/releases/download/v' + version + '/moli-' + file,
        ],
        { stdio: 'inherit' },
      )
    if (createHash('sha256').update(readFileSync(archive)).digest('hex') !== digest) throw Error('Moli 校验失败')
    execFileSync('tar', ['-xf', archive, '-C', tmp])
    const bin = windows ? 'moli.exe' : 'moli'
    const source = [tmp, ...readdirSync(tmp).map((f) => join(tmp, f))].find((d) => existsSync(join(d, bin)))
    if (!source) throw Error('Moli 安装包缺少执行文件')
    const stage = mkdtempSync(out + '-')
    try {
      for (const item of readdirSync(source)) {
        if (item === bin || /^(LICENSE|VERSION|license|NOTICE)|\.dll$/i.test(item))
          cpSync(join(source, item), join(stage, item), { recursive: true })
      }
      rmSync(out, { recursive: true, force: true })
      renameSync(stage, out)
    } finally {
      rmSync(stage, { recursive: true, force: true })
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}
