import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { BrowserControlMode, LiveBrowserActionBody, LiveBrowserState } from '../shared/protocol'
import { LOOPBACK_HOST, config } from './config'

export interface BrowserStatus {
  available: boolean
  path: string | null
}

function candidatePaths(): string[] {
  if (process.env.TELOS_BROWSER_BIN?.trim()) {
    return [process.env.TELOS_BROWSER_BIN.trim()]
  }
  if (process.platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    ]
  }
  if (process.platform === 'win32') {
    const pf = process.env['ProgramFiles'] ?? 'C:\\Program Files'
    const pf86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'
    const local = process.env['LOCALAPPDATA'] ?? ''
    return [
      `${pf}\\Google\\Chrome\\Application\\chrome.exe`,
      `${pf86}\\Google\\Chrome\\Application\\chrome.exe`,
      local ? `${local}\\Google\\Chrome\\Application\\chrome.exe` : '',
      `${pf}\\Microsoft\\Edge\\Application\\msedge.exe`,
      `${pf86}\\Microsoft\\Edge\\Application\\msedge.exe`,
    ].filter(Boolean)
  }
  return ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge']
}

let cached: BrowserStatus | null = null

export function detectBrowser(force = false): BrowserStatus {
  if (cached && !force) return cached
  for (const path of candidatePaths()) {
    if (existsSync(path)) {
      cached = { available: true, path }
      return cached
    }
  }
  cached = { available: false, path: null }
  return cached
}

function validateHttpUrl(raw: string): string {
  const trimmed = raw.trim()
  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) ? trimmed : `https://${trimmed}`
  let parsed: URL
  try {
    parsed = new URL(withScheme)
  } catch {
    throw new Error(`非法网页地址：${raw}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`浏览器仅支持 http / https 地址：${parsed.protocol}`)
  }
  return parsed.toString()
}

function runBrowserCli(bin: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error((stderr || stdout || err.message).trim().slice(0, 600)))
        return
      }
      resolvePromise(stdout)
    })
  })
}

export function extractTextFromHtml(html: string): { title: string; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  const title = titleMatch ? titleMatch[1]!.replace(/\s+/g, ' ').trim() : ''
  const plain = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim()
  return { title, text: plain }
}

/* ── 常驻 CDP 实时浏览器会话（支持 Muse 式画面观察 + 用户接管 / 交还） ── */

const DEFAULT_WIDTH = 1280
const DEFAULT_HEIGHT = 800

type StateListener = (state: LiveBrowserState) => void
const listeners = new Set<StateListener>()
const handbackWaiters = new Set<() => void>()

let latestFrameJpeg: Buffer | null = null
let liveState: LiveBrowserState = {
  available: detectBrowser().available,
  active: false,
  controlMode: 'agent',
  url: '',
  title: '',
  loading: false,
  viewportWidth: DEFAULT_WIDTH,
  viewportHeight: DEFAULT_HEIGHT,
  updatedAt: Date.now(),
  frameSeq: 0,
  error: null,
}

function emitBrowserState(patch?: Partial<LiveBrowserState>): LiveBrowserState {
  liveState = {
    ...liveState,
    available: detectBrowser().available,
    ...patch,
    updatedAt: Date.now(),
  }
  for (const fn of listeners) {
    try {
      fn(liveState)
    } catch {
      // ignore listener errors
    }
  }
  return liveState
}

export function getLiveBrowserState(): LiveBrowserState {
  return {
    ...liveState,
    available: detectBrowser().available,
  }
}

export function subscribeBrowserState(fn: StateListener): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

async function waitForAgentControl(timeoutMs = 90_000): Promise<void> {
  if (liveState.controlMode !== 'user') return
  emitBrowserState({ lastAction: '助手正在等待你完成接管并交还控制权…' })
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      handbackWaiters.delete(onHandback)
      reject(new Error('浏览器当前处于「用户接管」状态，请在实时浏览器面板点击「交还给助手」后重试。'))
    }, timeoutMs)
    const onHandback = () => {
      clearTimeout(timer)
      handbackWaiters.delete(onHandback)
      resolve()
    }
    handbackWaiters.add(onHandback)
  })
}

export function setBrowserControlMode(mode: BrowserControlMode): LiveBrowserState {
  const next = emitBrowserState({
    controlMode: mode,
    lastAction: mode === 'user' ? '你已接管浏览器，可直接点击画面或输入文字' : '已将浏览器操作权交还给 Telos',
    error: null,
  })
  if (mode === 'agent') {
    for (const wake of [...handbackWaiters]) wake()
  }
  return next
}

interface PendingCdp {
  resolve: (val: Record<string, unknown>) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

class CdpLiveSession {
  private proc: ChildProcess | null = null
  private ws: WebSocket | null = null
  private seq = 0
  private readonly pending = new Map<number, PendingCdp>()
  private connecting: Promise<void> | null = null
  private snapTimer: ReturnType<typeof setTimeout> | null = null

  get isConnected(): boolean {
    return Boolean(this.proc && !this.proc.killed && this.ws && this.ws.readyState === WebSocket.OPEN)
  }

  async ensureStarted(): Promise<void> {
    if (this.isConnected) return
    if (this.connecting) return this.connecting
    this.connecting = this.startInternal().finally(() => {
      this.connecting = null
    })
    return this.connecting
  }

  private async startInternal(): Promise<void> {
    this.dispose()
    const status = detectBrowser()
    if (!status.available || !status.path) {
      throw new Error('本机未检测到 Chrome / Chromium / Edge 浏览器')
    }

    const profileDir = join(config.home, 'browser-profile')
    mkdirSync(profileDir, { recursive: true })
    const activePortFile = join(profileDir, 'DevToolsActivePort')
    try {
      rmSync(activePortFile, { force: true })
    } catch {
      // ignore
    }
    try {
      rmSync(join(profileDir, 'SingletonLock'), { force: true })
    } catch {
      // ignore
    }

    const proc = spawn(
      status.path,
      [
        '--headless=new',
        '--remote-debugging-port=0',
        `--user-data-dir=${profileDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--hide-scrollbars',
        `--window-size=${DEFAULT_WIDTH},${DEFAULT_HEIGHT}`,
        'about:blank',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true },
    )
    this.proc = proc

    let stderrBuf = ''
    proc.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBuf.length < 2400) stderrBuf += chunk.toString('utf8')
    })
    proc.once('exit', () => {
      if (this.proc === proc) {
        this.dispose()
        emitBrowserState({ active: false, loading: false })
      }
    })

    // 等待 DevToolsActivePort 写出（或从 stderr 解析 DevTools listening on ws://...）
    let port = 0
    const deadline = Date.now() + 8_000
    while (Date.now() < deadline) {
      if (proc.exitCode !== null) {
        throw new Error(`浏览器进程提前退出：${stderrBuf.trim().slice(0, 300) || proc.exitCode}`)
      }
      if (existsSync(activePortFile)) {
        const lines = readFileSync(activePortFile, 'utf8').trim().split(/\r?\n/)
        const parsed = Number(lines[0]?.trim() ?? 0)
        if (parsed > 0) {
          port = parsed
          break
        }
      }
      const match = stderrBuf.match(/DevTools listening on ws:\/\/[^:/]+:(\d+)\//)
      if (match?.[1]) {
        port = Number(match[1])
        break
      }
      await sleep(90)
    }

    if (!port) {
      this.dispose()
      throw new Error('启动实时浏览器调试端口超时')
    }

    // 查询页面 Target 的 WebSocket 地址
    let pageWsUrl = ''
    const targetDeadline = Date.now() + 5_000
    while (Date.now() < targetDeadline) {
      try {
        const listRes = await fetch(`http://${LOOPBACK_HOST}:${port}/json/list`, {
          signal: AbortSignal.timeout(1500),
        })
        if (listRes.ok) {
          const targets = (await listRes.json()) as Array<{ type?: string; webSocketDebuggerUrl?: string }>
          const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
          if (page?.webSocketDebuggerUrl) {
            pageWsUrl = page.webSocketDebuggerUrl
            break
          }
        }
      } catch {
        // retry
      }
      await sleep(100)
    }

    if (!pageWsUrl) {
      const createRes = await fetch(`http://${LOOPBACK_HOST}:${port}/json/new?about:blank`, {
        method: 'PUT',
        signal: AbortSignal.timeout(2000),
      })
      const created = (await createRes.json()) as { webSocketDebuggerUrl?: string }
      if (!created.webSocketDebuggerUrl) {
        this.dispose()
        throw new Error('无法获取浏览器页面调试连接')
      }
      pageWsUrl = created.webSocketDebuggerUrl
    }

    const ws = new WebSocket(pageWsUrl)
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('CDP WebSocket 连接超时')), 5000)
      ws.addEventListener(
        'open',
        () => {
          clearTimeout(t)
          resolve()
        },
        { once: true },
      )
      ws.addEventListener(
        'error',
        () => {
          clearTimeout(t)
          reject(new Error('CDP WebSocket 连接失败'))
        },
        { once: true },
      )
    })

    this.ws = ws
    ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as {
          id?: number
          method?: string
          params?: Record<string, unknown>
          result?: Record<string, unknown>
          error?: { message?: string }
        }
        if (typeof msg.id === 'number') {
          const entry = this.pending.get(msg.id)
          if (!entry) return
          this.pending.delete(msg.id)
          clearTimeout(entry.timer)
          if (msg.error) entry.reject(new Error(msg.error.message || 'CDP 调用失败'))
          else entry.resolve(msg.result ?? {})
          return
        }
        if (msg.method === 'Page.frameStartedLoading') {
          emitBrowserState({ loading: true })
        } else if (msg.method === 'Page.frameStoppedLoading' || msg.method === 'Page.loadEventFired') {
          emitBrowserState({ loading: false })
          this.scheduleSnapshot(140)
        } else if (msg.method === 'Page.frameNavigated') {
          const frame = msg.params?.frame as { parentId?: string; url?: string } | undefined
          if (frame && !frame.parentId && typeof frame.url === 'string') {
            emitBrowserState({ url: frame.url, active: true })
            this.scheduleSnapshot(200)
          }
        }
      } catch {
        // ignore malformed CDP frame
      }
    })

    ws.addEventListener('close', () => {
      for (const [, entry] of this.pending) {
        clearTimeout(entry.timer)
        entry.reject(new Error('CDP 连接已关闭'))
      }
      this.pending.clear()
      if (this.ws === ws) {
        this.ws = null
        emitBrowserState({ active: false, loading: false })
      }
    })

    await this.send('Page.enable', {})
    await this.send('Runtime.enable', {})
    await this.send('Emulation.setDeviceMetricsOverride', {
      width: DEFAULT_WIDTH,
      height: DEFAULT_HEIGHT,
      deviceScaleFactor: 1,
      mobile: false,
    })
    emitBrowserState({
      active: true,
      viewportWidth: DEFAULT_WIDTH,
      viewportHeight: DEFAULT_HEIGHT,
      error: null,
    })
  }

  private scheduleSnapshot(delayMs = 150): void {
    if (this.snapTimer) clearTimeout(this.snapTimer)
    this.snapTimer = setTimeout(() => {
      this.snapTimer = null
      void this.refreshMetaAndFrame().catch(() => undefined)
    }, delayMs)
  }

  send(method: string, params: Record<string, unknown> = {}, timeoutMs = 15_000): Promise<Record<string, unknown>> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('实时浏览器尚未就绪'))
    }
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`CDP ${method} 超时`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.ws!.send(JSON.stringify({ id, method, params }))
    })
  }

  async refreshMetaAndFrame(): Promise<Buffer | null> {
    if (!this.isConnected) return latestFrameJpeg
    try {
      const evalRes = await this.send(
        'Runtime.evaluate',
        {
          expression: '({ title: document.title || "", url: location.href || "" })',
          returnByValue: true,
        },
        4000,
      )
      const val = (evalRes.result as { value?: { title?: string; url?: string } } | undefined)?.value
      const shot = await this.send(
        'Page.captureScreenshot',
        { format: 'jpeg', quality: 72 },
        6000,
      )
      const b64 = typeof shot.data === 'string' ? shot.data : ''
      if (b64) {
        latestFrameJpeg = Buffer.from(b64, 'base64')
        emitBrowserState({
          active: true,
          ...(val?.url ? { url: val.url } : {}),
          ...(val?.title !== undefined ? { title: val.title } : {}),
          frameSeq: liveState.frameSeq + 1,
          error: null,
        })
      }
      return latestFrameJpeg
    } catch {
      return latestFrameJpeg
    }
  }

  async navigateAndSettle(url: string, timeoutMs = 20_000): Promise<void> {
    await this.ensureStarted()
    emitBrowserState({
      active: true,
      loading: true,
      url,
      lastAction: `打开 ${url}`,
      error: null,
    })
    await this.send('Page.navigate', { url }, Math.min(timeoutMs, 15_000))
    // 等待 readyState 完成 + 给 SPA 动态渲染留出缓冲
    const deadline = Date.now() + Math.min(timeoutMs, 8_000)
    while (Date.now() < deadline) {
      await sleep(280)
      try {
        const res = await this.send(
          'Runtime.evaluate',
          { expression: 'document.readyState', returnByValue: true },
          2500,
        )
        const state = (res.result as { value?: string } | undefined)?.value
        if (state === 'complete') break
      } catch {
        // ignore transient navigation context switch
      }
    }
    await sleep(450)
    emitBrowserState({ loading: false })
    await this.refreshMetaAndFrame()
  }

  dispose(): void {
    if (this.snapTimer) {
      clearTimeout(this.snapTimer)
      this.snapTimer = null
    }
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer)
      entry.reject(new Error('浏览器会话已关闭'))
    }
    this.pending.clear()
    if (this.ws) {
      try {
        this.ws.close()
      } catch {
        // ignore
      }
      this.ws = null
    }
    if (this.proc) {
      try {
        this.proc.kill('SIGTERM')
      } catch {
        // ignore
      }
      this.proc = null
    }
  }
}

const session = new CdpLiveSession()

const cleanupOnExit = () => {
  session.dispose()
}
process.once('exit', cleanupOnExit)

export async function getLiveBrowserFrame(refresh = false): Promise<Buffer | null> {
  if (refresh && session.isConnected) {
    return session.refreshMetaAndFrame()
  }
  return latestFrameJpeg
}

export function closeLiveBrowser(): LiveBrowserState {
  session.dispose()
  latestFrameJpeg = null
  for (const wake of [...handbackWaiters]) wake()
  return emitBrowserState({
    active: false,
    loading: false,
    controlMode: 'agent',
    url: '',
    title: '',
    lastAction: '已关闭实时浏览器会话',
    error: null,
  })
}

const KEY_DEFS: Record<string, { key: string; code: string; vk: number }> = {
  Enter: { key: 'Enter', code: 'Enter', vk: 13 },
  Backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  Tab: { key: 'Tab', code: 'Tab', vk: 9 },
  Escape: { key: 'Escape', code: 'Escape', vk: 27 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  Space: { key: ' ', code: 'Space', vk: 32 },
}

async function dispatchNamedKey(name: string): Promise<void> {
  const def = KEY_DEFS[name] ?? { key: name, code: name, vk: name.charCodeAt(0) || 0 }
  await session.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: def.key,
    code: def.code,
    windowsVirtualKeyCode: def.vk,
    nativeVirtualKeyCode: def.vk,
  })
  await session.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: def.key,
    code: def.code,
    windowsVirtualKeyCode: def.vk,
    nativeVirtualKeyCode: def.vk,
  })
}

export async function performLiveBrowserAction(
  body: LiveBrowserActionBody,
  actor: 'user' | 'agent' = 'user',
): Promise<LiveBrowserState> {
  if (body.action === 'takeover') return setBrowserControlMode('user')
  if (body.action === 'handback') return setBrowserControlMode('agent')
  if (body.action === 'close') return closeLiveBrowser()

  if (actor === 'agent') {
    await waitForAgentControl()
  }

  try {
    await session.ensureStarted()
    switch (body.action) {
      case 'open': {
        const safeUrl = validateHttpUrl(body.url)
        await session.navigateAndSettle(safeUrl)
        break
      }
      case 'click': {
        const x = Math.round(Math.max(0, Math.min(1, Number(body.xRatio) || 0)) * DEFAULT_WIDTH)
        const y = Math.round(Math.max(0, Math.min(1, Number(body.yRatio) || 0)) * DEFAULT_HEIGHT)
        emitBrowserState({ lastAction: `${actor === 'user' ? '手动' : '助手'}点击 (${x}, ${y})` })
        await session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
        await session.send('Input.dispatchMouseEvent', {
          type: 'mousePressed',
          x,
          y,
          button: 'left',
          clickCount: 1,
        })
        await session.send('Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          x,
          y,
          button: 'left',
          clickCount: 1,
        })
        await sleep(360)
        await session.refreshMetaAndFrame()
        break
      }
      case 'type': {
        const text = String(body.text ?? '')
        if (text) {
          emitBrowserState({ lastAction: `${actor === 'user' ? '手动' : '助手'}输入文本` })
          await session.send('Input.insertText', { text })
        }
        if (body.submit) {
          await dispatchNamedKey('Enter')
        }
        await sleep(320)
        await session.refreshMetaAndFrame()
        break
      }
      case 'key': {
        emitBrowserState({ lastAction: `按键 ${body.key}` })
        await dispatchNamedKey(body.key)
        await sleep(260)
        await session.refreshMetaAndFrame()
        break
      }
      case 'scroll': {
        const deltaY = Math.max(-1400, Math.min(1400, Math.round(Number(body.deltaY) || 360)))
        emitBrowserState({ lastAction: deltaY > 0 ? '向下滚动页面' : '向上滚动页面' })
        await session.send('Input.dispatchMouseEvent', {
          type: 'mouseWheel',
          x: Math.round(DEFAULT_WIDTH / 2),
          y: Math.round(DEFAULT_HEIGHT / 2),
          deltaX: 0,
          deltaY,
        })
        await sleep(260)
        await session.refreshMetaAndFrame()
        break
      }
      case 'back': {
        await session.send('Runtime.evaluate', { expression: 'history.back()' })
        await sleep(420)
        await session.refreshMetaAndFrame()
        break
      }
      case 'forward': {
        await session.send('Runtime.evaluate', { expression: 'history.forward()' })
        await sleep(420)
        await session.refreshMetaAndFrame()
        break
      }
      case 'reload': {
        await session.send('Page.reload', {})
        await sleep(550)
        await session.refreshMetaAndFrame()
        break
      }
    }
    return getLiveBrowserState()
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    emitBrowserState({ error: message, loading: false })
    throw err
  }
}

async function extractLivePageSummary(): Promise<string> {
  const res = await session.send(
    'Runtime.evaluate',
    {
      expression: `(() => {
        const title = (document.title || '').trim();
        const url = location.href || '';
        const text = (document.body ? document.body.innerText : '').replace(/\\s+/g, ' ').trim();
        const items = Array.from(document.querySelectorAll('a[href], button, input, textarea, [role="button"]'))
          .slice(0, 28)
          .map((el) => {
            const rect = el.getBoundingClientRect();
            if (rect.width < 4 || rect.height < 4) return '';
            const tag = el.tagName.toLowerCase();
            const label = (el.innerText || el.getAttribute('placeholder') || el.getAttribute('aria-label') || el.getAttribute('value') || '').replace(/\\s+/g, ' ').trim().slice(0, 48);
            if (!label && tag !== 'input' && tag !== 'textarea') return '';
            const xr = Math.round(((rect.left + rect.width / 2) / window.innerWidth) * 1000) / 1000;
            const yr = Math.round(((rect.top + rect.height / 2) / window.innerHeight) * 1000) / 1000;
            if (xr < 0 || xr > 1 || yr < 0 || yr > 1) return '';
            return \`[\${tag}] \${label || '(输入框)'} @(xRatio=\${xr}, yRatio=\${yr})\`;
          })
          .filter(Boolean);
        return { title, url, text, items };
      })()`,
      returnByValue: true,
    },
    6000,
  )
  const val = (res.result as {
    value?: { title?: string; url?: string; text?: string; items?: string[] }
  } | undefined)?.value
  const title = val?.title ?? ''
  const url = val?.url ?? liveState.url
  const text = val?.text ?? ''
  const items = val?.items ?? []
  const header = title ? `标题：${title}\n地址：${url}\n\n` : `地址：${url}\n\n`
  const controls = items.length > 0 ? `\n\n可交互元素（可用 browser_act 点击/输入）：\n${items.join('\n')}` : ''
  return `${header}${(text || '(页面渲染后无可见文本)').slice(0, 14_000)}${controls}`
}

/** 用真实常驻浏览器渲染页面（实时同步画面到聊天侧栏视窗，支持用户随时接管与交还）。 */
export async function browserOpen(url: string, timeoutMs = 25_000): Promise<string> {
  const safeUrl = validateHttpUrl(url)
  const status = detectBrowser()
  if (!status.available || !status.path) {
    throw new Error('本机未检测到 Chrome / Chromium / Edge 浏览器，无法使用动态网页浏览资源。')
  }

  await waitForAgentControl()

  try {
    await session.navigateAndSettle(safeUrl, timeoutMs)
    return await extractLivePageSummary()
  } catch (cdpErr) {
    // 若自定义环境不支持 CDP，则平滑回退到单次 --dump-dom
    const html = await runBrowserCli(
      status.path,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        '--virtual-time-budget=8000',
        '--dump-dom',
        safeUrl,
      ],
      timeoutMs,
    )
    if (!html) throw cdpErr
    const { title, text } = extractTextFromHtml(html)
    const header = title ? `标题：${title}\n地址：${safeUrl}\n\n` : `地址：${safeUrl}\n\n`
    return `${header}${text.slice(0, 15_000) || '(页面渲染后无可见文本)'}`
  }
}

/** 在当前常驻浏览器页面中执行点击、输入、滚动或读取当前状态（供助手与用户协同操作网页）。 */
export async function browserAct(input: {
  action: 'click_selector' | 'click_text' | 'click_xy' | 'type' | 'key' | 'scroll' | 'read'
  selector?: string
  text?: string
  xRatio?: number
  yRatio?: number
  key?: string
  deltaY?: number
  submit?: boolean
}): Promise<string> {
  await waitForAgentControl()
  await session.ensureStarted()

  switch (input.action) {
    case 'click_selector': {
      const sel = (input.selector ?? '').trim()
      if (!sel) throw new Error('click_selector 需要提供 selector')
      emitBrowserState({ lastAction: `助手点击元素 ${sel}` })
      const res = await session.send('Runtime.evaluate', {
        expression: `(() => {
          const el = document.querySelector(${JSON.stringify(sel)});
          if (!el) return { ok: false };
          el.scrollIntoView({ block: 'center' });
          const r = el.getBoundingClientRect();
          return { ok: true, xRatio: (r.left + r.width / 2) / window.innerWidth, yRatio: (r.top + r.height / 2) / window.innerHeight };
        })()`,
        returnByValue: true,
      })
      const val = (res.result as { value?: { ok?: boolean; xRatio?: number; yRatio?: number } } | undefined)?.value
      if (!val?.ok) throw new Error(`未找到匹配选择器：${sel}`)
      await performLiveBrowserAction(
        { action: 'click', xRatio: val.xRatio ?? 0.5, yRatio: val.yRatio ?? 0.5 },
        'agent',
      )
      break
    }
    case 'click_text': {
      const targetText = (input.text ?? '').trim()
      if (!targetText) throw new Error('click_text 需要提供 text')
      emitBrowserState({ lastAction: `助手点击「${targetText}」` })
      const res = await session.send('Runtime.evaluate', {
        expression: `(() => {
          const needle = ${JSON.stringify(targetText)}.toLowerCase();
          const candidates = Array.from(document.querySelectorAll('a, button, [role="button"], input[type="submit"], label, span, div'));
          const hit = candidates.find((el) => {
            const t = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('value') || '').trim().toLowerCase();
            const r = el.getBoundingClientRect();
            return r.width > 4 && r.height > 4 && t && (t === needle || t.includes(needle));
          });
          if (!hit) return { ok: false };
          hit.scrollIntoView({ block: 'center' });
          const r = hit.getBoundingClientRect();
          return { ok: true, xRatio: (r.left + r.width / 2) / window.innerWidth, yRatio: (r.top + r.height / 2) / window.innerHeight };
        })()`,
        returnByValue: true,
      })
      const val = (res.result as { value?: { ok?: boolean; xRatio?: number; yRatio?: number } } | undefined)?.value
      if (!val?.ok) throw new Error(`页面上未找到包含「${targetText}」的可点击元素`)
      await performLiveBrowserAction(
        { action: 'click', xRatio: val.xRatio ?? 0.5, yRatio: val.yRatio ?? 0.5 },
        'agent',
      )
      break
    }
    case 'click_xy':
      await performLiveBrowserAction(
        { action: 'click', xRatio: input.xRatio ?? 0.5, yRatio: input.yRatio ?? 0.5 },
        'agent',
      )
      break
    case 'type':
      await performLiveBrowserAction(
        { action: 'type', text: input.text ?? '', submit: input.submit },
        'agent',
      )
      break
    case 'key':
      await performLiveBrowserAction({ action: 'key', key: input.key ?? 'Enter' }, 'agent')
      break
    case 'scroll':
      await performLiveBrowserAction({ action: 'scroll', deltaY: input.deltaY ?? 420 }, 'agent')
      break
    case 'read':
      await session.refreshMetaAndFrame()
      break
  }

  return extractLivePageSummary()
}

/** 用真实浏览器打开网页并截取 PNG 保存到工作区指定路径（同时刷新实时视窗）。 */
export async function browserScreenshot(
  url: string,
  outputPath: string,
  width = 1440,
  height = 900,
  timeoutMs = 25_000,
): Promise<string> {
  const safeUrl = validateHttpUrl(url)
  const status = detectBrowser()
  if (!status.available || !status.path) {
    throw new Error('本机未检测到 Chrome / Chromium / Edge 浏览器，无法使用网页截图资源。')
  }

  await waitForAgentControl()
  mkdirSync(dirname(outputPath), { recursive: true })

  try {
    await session.navigateAndSettle(safeUrl, timeoutMs)
    const shot = await session.send('Page.captureScreenshot', { format: 'png' }, 10_000)
    if (typeof shot.data === 'string' && shot.data.length > 0) {
      writeFileSync(outputPath, Buffer.from(shot.data, 'base64'))
      emitBrowserState({ lastAction: `已保存网页截图` })
      return outputPath
    }
  } catch {
    // 回退到 CLI 截图
  }

  const w = Math.max(360, Math.min(2560, Math.round(width)))
  const h = Math.max(480, Math.min(2560, Math.round(height)))

  await runBrowserCli(
    status.path,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--hide-scrollbars',
      `--window-size=${w},${h}`,
      '--virtual-time-budget=8000',
      `--screenshot=${outputPath}`,
      safeUrl,
    ],
    timeoutMs,
  )

  if (!existsSync(outputPath)) {
    throw new Error('浏览器未生成截图文件')
  }
  return outputPath
}
