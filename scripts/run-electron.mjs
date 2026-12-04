import { spawn, spawnSync } from 'node:child_process'
import { existsSync, watch } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const root = process.cwd()
const desktopDir = join(root, 'dist', 'desktop')
const rendererUrl = 'http://127.0.0.1:5173'
let electron = null
let restartTimer = null
let stopping = false

async function waitFor(url, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline && !stopping) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) })
      if (response.ok) return
    } catch {
      // 服务尚未就绪。
    }
    await delay(250)
  }
  throw new Error(`等待服务超时：${url}`)
}

function stopElectron() {
  if (!electron?.pid) return
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(electron.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
  } else {
    electron.kill('SIGTERM')
  }
  electron = null
}

function startElectron() {
  if (stopping) return
  stopElectron()
  const cli = join(root, 'node_modules', 'electron', 'cli.js')
  if (!existsSync(cli)) throw new Error('找不到 Electron CLI，请先安装依赖')
  const env = {
    ...process.env,
    TELOS_DESKTOP_DEV: '1',
    TELOS_RENDERER_URL: rendererUrl,
  }
  delete env.ELECTRON_RUN_AS_NODE
  electron = spawn(process.execPath, [cli, '.'], {
    cwd: root,
    env,
    stdio: 'inherit',
    windowsHide: true,
  })
  electron.once('exit', (code) => {
    if (!stopping && code) process.exitCode = code
  })
}

async function main() {
  await waitFor('http://127.0.0.1:8787/api/health')
  await waitFor(rendererUrl)
  const required = [join(desktopDir, 'main.cjs'), join(desktopDir, 'preload.cjs')]
  while (!required.every((file) => existsSync(file))) await delay(100)

  startElectron()
  watch(desktopDir, () => {
    if (restartTimer) clearTimeout(restartTimer)
    restartTimer = setTimeout(startElectron, 300)
  })
}

function shutdown() {
  stopping = true
  if (restartTimer) clearTimeout(restartTimer)
  stopElectron()
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
process.on('exit', stopElectron)

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  shutdown()
  process.exitCode = 1
})
