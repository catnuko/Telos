import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { daemonUrl, restartDelayMs } from './desktop-helpers'

export interface DaemonControllerOptions {
  appRoot: string
  home: string
  envFile: string
  workspace: string
  port: number
  dev: boolean
  onLog?: (line: string) => void
  onFailure?: (error: Error) => void
}

export class DaemonController {
  private child: ChildProcess | null = null
  private restartTimer: NodeJS.Timeout | null = null
  private stopping = false
  private restarts = 0

  constructor(private readonly options: DaemonControllerOptions) {}

  async start(): Promise<void> {
    this.stopping = false
    this.restarts = 0
    if (this.options.dev) {
      await this.waitForHealth(30_000)
      return
    }
    // 若同端口已有健康的 Telos 守护进程在跑，直接复用，避免双击应用时 EADDRINUSE 闪退
    if (await this.isAlreadyHealthy()) return
    await this.spawnDaemon()
  }

  private async isAlreadyHealthy(): Promise<boolean> {
    try {
      const res = await fetch(`${daemonUrl(this.options.port)}/api/health`, {
        signal: AbortSignal.timeout(800),
      })
      if (!res.ok) return false
      const body = (await res.json()) as { ok?: boolean; version?: string }
      return body.ok === true && typeof body.version === 'string'
    } catch {
      return false
    }
  }

  private async spawnDaemon(): Promise<void> {
    const entry = join(this.options.appRoot, 'dist', 'daemon.js')
    if (!existsSync(entry)) throw new Error(`找不到 daemon 入口：${entry}`)

    const child = spawn(process.execPath, [entry], {
      cwd: this.options.appRoot,
      env: {
        ...process.env,
        PATH: augmentMacPath(process.env.PATH),
        ELECTRON_RUN_AS_NODE: '1',
        TELOS_APP_ROOT: this.options.appRoot,
        TELOS_HOME: this.options.home,
        TELOS_ENV_FILE: this.options.envFile,
        TELOS_WORKSPACE: this.options.workspace,
        TELOS_PORT: String(this.options.port),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    this.child = child
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => this.options.onLog?.(chunk))
    child.stderr?.on('data', (chunk: string) => this.options.onLog?.(chunk))
    child.once('error', (error) => this.options.onFailure?.(error))
    child.once('exit', (code) => {
      if (this.child === child) this.child = null
      if (!this.stopping) this.handleExit(code)
    })

    await this.waitForHealth(30_000, child)
  }

  private async waitForHealth(timeoutMs: number, child?: ChildProcess): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (child && (child.exitCode !== null || !child.pid)) {
        throw new Error('daemon 启动后立即退出，请查看日志')
      }
      try {
        const response = await fetch(`${daemonUrl(this.options.port)}/api/health`, {
          signal: AbortSignal.timeout(1000),
        })
        if (response.ok) return
      } catch {
        // 启动期间健康检查失败是正常现象，继续轮询。
      }
      await delay(250)
    }
    throw new Error(`daemon 启动超时（${this.options.port} 端口）`)
  }

  private handleExit(code: number | null): void {
    if (this.restarts >= 3) {
      this.options.onFailure?.(new Error(`daemon 多次退出（code ${code ?? 'unknown'}），已停止自动重启`))
      return
    }
    const attempt = this.restarts++
    this.restartTimer = setTimeout(() => {
      void this.spawnDaemon().catch((error: unknown) => {
        this.options.onFailure?.(error instanceof Error ? error : new Error(String(error)))
      })
    }, restartDelayMs(attempt))
  }

  async stop(): Promise<void> {
    this.stopping = true
    if (this.restartTimer) clearTimeout(this.restartTimer)
    this.restartTimer = null
    const child = this.child
    this.child = null
    if (!child?.pid) return

    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    } else {
      child.kill('SIGTERM')
      const deadline = Date.now() + 2500
      while (child.exitCode === null && Date.now() < deadline) {
        await delay(80)
      }
      if (child.exitCode === null) {
        try {
          child.kill('SIGKILL')
        } catch {
          // ignore already exited
        }
      }
    }
  }
}

function augmentMacPath(current: string | undefined): string {
  if (process.platform !== 'darwin') return current ?? ''
  const extra = ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin']
  const parts = (current ?? '/usr/bin:/bin:/usr/sbin:/sbin').split(':').filter(Boolean)
  for (const dir of extra) {
    if (!parts.includes(dir)) parts.unshift(dir)
  }
  return parts.join(':')
}
