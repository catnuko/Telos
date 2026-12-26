import { connectMoli, moliPath, moliRunning, testMoli } from '../moli.mjs'
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { config } from '../config'
import { connectEgo, serve } from './transport.mjs'
import { workerSource } from './worker.mjs'

export interface BrowserPrefs {
  profile: string
  autoStart: boolean
  idleMinutes: number
  quality: number
}
// Preserve the original clients' profile field: @moli is isolated, @default
// follows Ego, an empty string disables access, and other IDs pin an Ego profile.
const defaults: BrowserPrefs = { profile: '@moli', autoStart: true, idleMinutes: 3, quality: 65 }
const path = join(config.home, 'ego-browser.json')
function parse(x: BrowserPrefs): BrowserPrefs {
  if (
    !x ||
    typeof x.profile !== 'string' ||
    typeof x.autoStart !== 'boolean' ||
    !Number.isInteger(x.idleMinutes) ||
    x.idleMinutes < 1 ||
    x.idleMinutes > 120 ||
    !Number.isInteger(x.quality) ||
    x.quality < 30 ||
    x.quality > 90
  )
    throw Error('浏览器设置无效')
  // Ignore the retired per-site list in saved settings and older client requests.
  return { profile: x.profile, autoStart: x.autoStart, idleMinutes: x.idleMinutes, quality: x.quality }
}
export function preferences(): BrowserPrefs {
  try {
    return parse(JSON.parse(readFileSync(path, 'utf8')))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { ...defaults }
    return { ...defaults, profile: '' }
  }
}
export function savePreferences(input: BrowserPrefs) {
  const next = parse(input)
  writeFileSync(path + '.tmp', JSON.stringify(next), { mode: 0o600 })
  renameSync(path + '.tmp', path)
  return next
}
export function detectBrowser(_force = false) {
  return detectProfile(preferences().profile)
}
function detectProfile(profile: string) {
  if (!profile) return { supported: true, available: false, path: null, engine: 'off' }
  if (profile === '@moli') {
    const path = moliPath()
    return { supported: true, available: !!path, path: path ?? null, engine: 'moli' }
  }
  return { ...detectEgo(), engine: 'ego' }
}
function detectEgo() {
  const supported = process.platform === 'darwin'
  const path = supported
    ? [
        join(homedir(), '.local/bin/ego-browser'),
        '/opt/homebrew/bin/ego-browser',
        '/usr/local/bin/ego-browser',
      ].find(existsSync)
    : undefined
  return { supported, available: !!path, path: path ?? null }
}
export function running() {
  return (
    process.platform === 'darwin' &&
    spawnSync('/usr/bin/pgrep', ['-i', '-x', '-u', String(process.getuid?.()), 'ego lite'], { timeout: 1200 })
      .status === 0
  )
}
export function connect(prefs: BrowserPrefs) {
  if (!prefs.profile) throw Error('浏览器已停用')
  if (prefs.profile === '@moli') {
    if (!moliPath()) throw Error(process.env.TELOS_SERVER_MODE === '1'
      ? '未找到内置 Moli，请在服务器上运行 telos doctor'
      : '未找到内置 Moli，请安装完整桌面版或运行 pnpm prepare:moli')
    return connectMoli(config.home)
  }
  const { supported, path: bin } = detectEgo()
  if (!supported) throw Error('当前主机暂不支持实时浏览器')
  if (!bin) throw Error('请在主机上安装 Ego Lite 并完成初始设置')
  if (!running()) {
    if (!prefs.autoStart) throw Error('请先打开 Ego Lite')
    // Ask Launch Services for the installed app in the background. Never pass
    // a URL, a debugging port, or a custom profile directory to the browser.
    const opened = spawnSync('/usr/bin/open', ['-g', '-a', 'ego lite'], { timeout: 4000 })
    if (opened.status !== 0) throw Error('无法在后台打开 Ego Lite，请在主机上手动启动')
  }
  return connectEgo(bin, workerSource + serve)
}
// A connection check may target an unsaved draft. Never apply it to live tasks.
export async function inspectBrowser(test = false, draft?: BrowserPrefs) {
  const prefs = draft === undefined ? preferences() : parse(draft)
  const { supported, available, path, engine } = detectProfile(prefs.profile)
  if (engine !== 'ego') {
    if (test && !available) throw Error('浏览器未安装或已停用')
    if (test) await testMoli(config.home)
    const probe = path ? spawnSync(path, ['--version'], { encoding: 'utf8', timeout: 3000 }) : null
    const version = probe?.status === 0 ? probe.stdout.trim().replace(/^moli /, '') : ''
    return {
      supported,
      available: available && probe?.status === 0,
      engine,
      version,
      running: engine === 'moli' && moliRunning(),
      profiles: [],
      supportsDraftTest: true,
      prefs: { ...prefs, origins: [] },
    }
  }
  let version = ''
  if (path) {
    const result = spawnSync(path, ['--version'], { encoding: 'utf8', timeout: 2000 })
    version = (String(result.stdout) + String(result.stderr)).match(/ego-browser ([\d.]+)/)?.[1] ?? ''
  }
  let profiles: Array<{ id: string; name: string; isDefault: boolean }> = []
  if (test) {
    const rpc = connect(prefs)
    try {
      profiles = await rpc.call({ op: 'profiles' })
    } finally {
      rpc.close()
    }
  }
  // Older iOS/Web clients still require an array when decoding the status.
  return {
    supported,
    available,
    engine,
    version,
    supportsDraftTest: true,
    running: available && running(),
    profiles,
    prefs: { ...prefs, origins: [] },
  }
}
