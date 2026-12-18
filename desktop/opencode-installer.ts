import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, copyFile, mkdir, open, readFile, readdir, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { app, dialog } from 'electron'
import extractZip from 'extract-zip'
import { pickMacOpencodeAsset, pickWindowsOpencodeAsset, type ReleaseAsset } from './desktop-helpers'

export interface InstallResult {
  ok: boolean
  output: string
}

type Progress = (message: string, percent?: number) => void

interface Release {
  tag_name: string
  assets: ReleaseAsset[]
}

export function opencodeTarget(): string {
  return join(app.getPath('userData'), 'bin', process.platform === 'win32' ? 'opencode.exe' : 'opencode')
}

export function opencodeExecutableName(): string {
  return process.platform === 'win32' ? 'opencode.exe' : 'opencode'
}

async function download(url: string, destination: string, progress: Progress): Promise<void> {
  const response = await fetch(url, { headers: { 'user-agent': 'telos-desktop' } })
  if (!response.ok || !response.body) throw new Error(`下载失败：HTTP ${response.status}`)
  const total = Number(response.headers.get('content-length') ?? 0)
  const file = await open(destination, 'w')
  let received = 0
  try {
    for await (const chunk of Readable.fromWeb(response.body as never)) {
      const buffer = Buffer.from(chunk as Uint8Array)
      await file.write(buffer)
      received += buffer.length
      if (total > 0) progress('正在下载 opencode…', Math.round((received / total) * 100))
    }
  } finally {
    await file.close()
  }
}

async function sha256(file: string): Promise<string> {
  const hash = createHash('sha256')
  hash.update(await readFile(file))
  return hash.digest('hex')
}

function expectedHash(sums: string, filename: string): string {
  for (const line of sums.split(/\r?\n/)) {
    const match = line.trim().match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/)
    if (match?.[2] === filename) return match[1].toLowerCase()
  }
  throw new Error(`SHA256SUMS 中没有 ${filename}`)
}

async function findOpencode(dir: string): Promise<string | null> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isFile() && entry.name.toLowerCase() === opencodeExecutableName()) return path
    if (entry.isDirectory()) {
      const found = await findOpencode(path)
      if (found) return found
    }
  }
  return null
}

function verifyOpencode(file: string): string {
  const probe = spawnSync(file, ['--version'], { encoding: 'utf8', timeout: 10_000, windowsHide: true })
  if (probe.status !== 0) throw new Error((probe.stderr || probe.stdout || 'opencode 无法执行').trim())
  return (probe.stdout || '').trim().split(/\r?\n/)[0] || 'unknown'
}

async function replaceOpencode(source: string): Promise<string> {
  const target = opencodeTarget()
  const staging = `${target}.new`
  const backup = `${target}.bak`
  await mkdir(dirname(target), { recursive: true })
  await copyFile(source, staging)
  await chmod(staging, 0o755)
  const version = verifyOpencode(staging)
  await rm(backup, { force: true })
  if (existsSync(target)) await rename(target, backup)
  try {
    await rename(staging, target)
  } catch (error) {
    if (existsSync(backup)) await rename(backup, target)
    throw error
  }
  await rm(backup, { force: true })
  return version
}

async function latestRelease(): Promise<Release> {
  const response = await fetch('https://api.github.com/repos/anomalyco/opencode/releases/latest', {
    headers: { 'user-agent': 'telos-desktop' },
  })
  if (!response.ok) throw new Error(`获取 opencode 版本失败：HTTP ${response.status}`)
  return (await response.json()) as Release
}

export async function installOpencode(progress: Progress = () => undefined): Promise<InstallResult> {
  const temp = join(app.getPath('userData'), 'tmp', `opencode-${process.pid}-${Date.now()}`)
  try {
    progress('正在获取 opencode 版本…')
    const release = await latestRelease()
    const mac = process.platform === 'darwin'
    const asset = mac ? pickMacOpencodeAsset(release.assets) : pickWindowsOpencodeAsset(release.assets)
    const sums = release.assets.find((item) => item.name === 'SHA256SUMS')
    if (!asset || !sums) {
      throw new Error(`最新 release 缺少 ${mac ? `macOS ${process.arch}` : 'Windows x64'} 安装包或 SHA256SUMS`)
    }

    await mkdir(temp, { recursive: true })
    const archive = join(temp, asset.name)
    const sumsFile = join(temp, sums.name)
    await download(asset.browser_download_url, archive, progress)
    await download(sums.browser_download_url, sumsFile, () => undefined)
    const actual = await sha256(archive)
    const expected = expectedHash(await readFile(sumsFile, 'utf8'), asset.name)
    if (actual !== expected) throw new Error('opencode 安装包 SHA256 校验失败')

    progress('正在解压 opencode…', 100)
    const extracted = join(temp, 'extracted')
    await mkdir(extracted, { recursive: true })
    await extractZip(archive, { dir: extracted })
    const executable = await findOpencode(extracted)
    if (!executable) throw new Error(`安装包中没有找到 ${opencodeExecutableName()}`)
    const version = await replaceOpencode(executable)
    return { ok: true, output: `已安装 opencode ${version}` }
  } catch (error) {
    return { ok: false, output: error instanceof Error ? error.message : String(error) }
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined)
  }
}

export async function chooseOpencode(): Promise<InstallResult> {
  const result = await dialog.showOpenDialog({
    title: '选择 opencode',
    properties: ['openFile'],
    filters: process.platform === 'win32'
      ? [{ name: 'opencode', extensions: ['exe'] }]
      : [{ name: 'opencode', extensions: ['*'] }],
  })
  if (result.canceled || !result.filePaths[0]) return { ok: false, output: '已取消选择' }
  try {
    const version = await replaceOpencode(result.filePaths[0])
    return { ok: true, output: `已选择 opencode ${version}` }
  } catch (error) {
    return { ok: false, output: error instanceof Error ? error.message : String(error) }
  }
}
