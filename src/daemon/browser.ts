import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type {
  BrowserControlMode,
  BrowserCookieInput,
  BrowserFocusedInput,
  LiveBrowserActionBody,
  LiveBrowserState,
} from '../shared/protocol'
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

/* ── 常驻 CDP 实时浏览器会话（支持 agent-browser 级 @eN 无障碍快照、Muse 画面流、自动输入探测、钥匙串 Cookie 桥接与闲置自动回收） ── */

const DEFAULT_WIDTH = 1280
const DEFAULT_HEIGHT = 800
/** 3 分钟无任何操作且未处于用户接管模式时，自动关闭无头浏览器释放内存并杜绝后台流量消耗 */
const IDLE_AUTO_CLOSE_MS = 3 * 60 * 1000
/** 仅在客户端近期请求过画面（15s 内）时才在页面事件里主动抓取 JPEG，杜绝无人观看时的后台截图开销 */
const ACTIVE_VIEWER_WINDOW_MS = 15_000

const SAME_TAB_NAVIGATION_SCRIPT = `(() => {
  if (window.__telosSameTabHooked) return;
  window.__telosSameTabHooked = true;
  const origOpen = window.open;
  window.open = function(url) {
    if (typeof url === 'string' && url.trim() && !url.trim().startsWith('javascript:')) {
      try { location.href = new URL(url, location.href).toString(); } catch {}
      return window;
    }
    return origOpen ? origOpen.apply(this, arguments) : null;
  };
  document.addEventListener('click', (e) => {
    const target = e.target;
    const anchor = target && target.closest ? target.closest('a[target="_blank"]') : null;
    if (anchor && anchor.href && !anchor.href.startsWith('javascript:')) {
      anchor.removeAttribute('target');
    }
  }, true);
})();`

/**
 * 借鉴 vercel-labs/agent-browser 的紧凑无障碍树快照 + 确定性 @eN 引用生成器：
 * - 自动穿透开放 Shadow DOM；
 * - 过滤不可见、面积过小或 aria-hidden 元素；
 * - 为每个可交互控件分配唯一 data-telos-ref="e1", "e2"...，输出角色、可访问名称、占位提示、当前值（密码自动脱敏）与视口位置。
 */
const SNAPSHOT_BUILDER_SCRIPT = `(() => {
  const title = (document.title || '').trim();
  const url = location.href || '';

  const collectRoots = (root, out) => {
    out.push(root);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let cur = walker.currentNode;
    while (cur) {
      if (cur.shadowRoot) collectRoots(cur.shadowRoot, out);
      cur = walker.nextNode();
    }
  };

  const roots = [];
  if (document.documentElement) collectRoots(document, roots);

  for (const r of roots) {
    if (!r.querySelectorAll) continue;
    for (const old of r.querySelectorAll('[data-telos-ref]')) {
      old.removeAttribute('data-telos-ref');
    }
  }

  const INTERACTIVE_SEL = [
    'a[href]',
    'button',
    'input:not([type="hidden"])',
    'textarea',
    'select',
    'summary',
    '[contenteditable="true"]',
    '[contenteditable=""]',
    '[role="button"]',
    '[role="link"]',
    '[role="tab"]',
    '[role="menuitem"]',
    '[role="option"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="switch"]',
    '[role="combobox"]',
    '[role="textbox"]',
    '[role="searchbox"]',
  ].join(',');

  const seen = new Set();
  const rawCandidates = [];
  for (const r of roots) {
    if (!r.querySelectorAll) continue;
    for (const el of r.querySelectorAll(INTERACTIVE_SEL)) {
      if (seen.has(el)) continue;
      seen.add(el);
      rawCandidates.push(el);
    }
  }

  const isVisible = (el) => {
    const rect = el.getBoundingClientRect();
    if (rect.width < 3 || rect.height < 3) return null;
    const st = window.getComputedStyle(el);
    if (!st || st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return null;
    if (el.closest('[aria-hidden="true"]')) return null;
    return rect;
  };

  const getLabel = (el) => {
    const aria = (el.getAttribute('aria-label') || '').trim();
    if (aria) return aria;
    const labelledBy = (el.getAttribute('aria-labelledby') || '').trim();
    if (labelledBy) {
      const parts = labelledBy.split(/\\s+/).map((id) => document.getElementById(id)?.innerText?.trim() || '').filter(Boolean);
      if (parts.length) return parts.join(' ');
    }
    if (el.id) {
      try {
        const lbl = document.querySelector('label[for=' + JSON.stringify(el.id) + ']');
        if (lbl && lbl.innerText) return lbl.innerText.trim();
      } catch {}
    }
    const parentLabel = el.closest && el.closest('label');
    if (parentLabel && parentLabel.innerText) {
      const t = parentLabel.innerText.replace(/\\s+/g, ' ').trim();
      if (t) return t;
    }
    const tag = el.tagName.toLowerCase();
    if (tag === 'input' || tag === 'textarea') {
      return (el.getAttribute('placeholder') || el.getAttribute('name') || el.getAttribute('title') || '').trim();
    }
    return (el.innerText || el.getAttribute('title') || el.getAttribute('placeholder') || el.getAttribute('alt') || el.getAttribute('value') || '').replace(/\\s+/g, ' ').trim();
  };

  const getRole = (el) => {
    const explicit = (el.getAttribute('role') || '').trim().toLowerCase();
    const tag = el.tagName.toLowerCase();
    if (tag === 'input') {
      const tp = (el.getAttribute('type') || 'text').toLowerCase();
      if (tp === 'password') return 'password';
      if (tp === 'search') return 'searchbox';
      if (tp === 'checkbox') return 'checkbox';
      if (tp === 'radio') return 'radio';
      if (tp === 'submit' || tp === 'button' || tp === 'reset') return 'button';
      return explicit || 'textbox';
    }
    if (tag === 'textarea') return 'textbox';
    if (tag === 'select') return 'combobox';
    if (tag === 'a') return explicit || 'link';
    if (tag === 'button' || tag === 'summary') return explicit || 'button';
    if (el.isContentEditable) return 'textbox';
    return explicit || tag;
  };

  const scored = [];
  for (const el of rawCandidates) {
    const rect = isVisible(el);
    if (!rect) continue;
    const inViewport =
      rect.bottom > 0 &&
      rect.top < window.innerHeight &&
      rect.right > 0 &&
      rect.left < window.innerWidth;
    // 排除位于屏幕上方极远处已滚过的无意义节点，保留视口内及下方待滚动元素
    if (rect.bottom < -200) continue;
    scored.push({ el, rect, inViewport });
  }

  // 视口内元素优先，按视觉从上到下、从左到右排序，保证 @e1..@eN 直观稳定
  scored.sort((a, b) => {
    if (a.inViewport !== b.inViewport) return a.inViewport ? -1 : 1;
    if (Math.abs(a.rect.top - b.rect.top) > 10) return a.rect.top - b.rect.top;
    return a.rect.left - b.rect.left;
  });

  const lines = [];
  let idx = 0;
  for (const item of scored.slice(0, 90)) {
    const el = item.el;
    const role = getRole(el);
    const label = getLabel(el).replace(/\\s+/g, ' ').slice(0, 72);
    const tag = el.tagName.toLowerCase();
    const placeholder = (el.getAttribute('placeholder') || '').replace(/\\s+/g, ' ').trim().slice(0, 48);
    if (!label && !placeholder && role !== 'textbox' && role !== 'password' && role !== 'searchbox' && role !== 'combobox' && role !== 'checkbox') {
      continue;
    }
    idx += 1;
    const refId = 'e' + idx;
    el.setAttribute('data-telos-ref', refId);

    const extras = [];
    if (placeholder && placeholder !== label) extras.push('placeholder=' + JSON.stringify(placeholder));
    if (tag === 'input' || tag === 'textarea') {
      const tp = (el.getAttribute('type') || 'text').toLowerCase();
      if (tp === 'checkbox' || tp === 'radio') {
        if (el.checked) extras.push('checked');
      } else if (tp === 'password') {
        if (el.value) extras.push('value="••••"');
      } else if (typeof el.value === 'string' && el.value.trim()) {
        extras.push('value=' + JSON.stringify(el.value.trim().slice(0, 48)));
      }
    } else if (tag === 'select' && el.selectedOptions && el.selectedOptions[0]) {
      const selTxt = (el.selectedOptions[0].textContent || '').trim().slice(0, 40);
      if (selTxt) extras.push('selected=' + JSON.stringify(selTxt));
    }
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') extras.push('disabled');
    if (!item.inViewport) extras.push('需下滚');

    const namePart = label ? ' ' + JSON.stringify(label) : '';
    const extraPart = extras.length ? ' (' + extras.join(', ') + ')' : '';
    lines.push('- [@' + refId + '] ' + role + namePart + extraPart);
  }

  const text = (document.body ? document.body.innerText : '').replace(/\\s+/g, ' ').trim();
  return { title, url, text, lines };
})()`

const INSPECT_FOCUSED_INPUT_SCRIPT = `(() => {
  let el = document.activeElement;
  while (el && el.shadowRoot && el.shadowRoot.activeElement) {
    el = el.shadowRoot.activeElement;
  }
  if (!el || el === document.body || el === document.documentElement) return null;
  const tag = (el.tagName || '').toLowerCase();
  const isEditable =
    el.isContentEditable ||
    tag === 'textarea' ||
    (tag === 'input' && !['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image', 'hidden', 'range', 'color'].includes((el.type || 'text').toLowerCase()));
  if (!isEditable) return null;

  const rawType = (el.getAttribute('type') || 'text').toLowerCase();
  const ac = (el.getAttribute('autocomplete') || '').trim().toLowerCase();
  const inputMode = (el.getAttribute('inputmode') || '').trim().toLowerCase();
  const placeholder = (el.getAttribute('placeholder') || '').trim().slice(0, 64);
  const nameAttr = (el.getAttribute('name') || el.id || '').trim();
  let label = (el.getAttribute('aria-label') || '').trim();
  if (!label && el.id) {
    try {
      const lbl = document.querySelector('label[for=' + JSON.stringify(el.id) + ']');
      if (lbl && lbl.innerText) label = lbl.innerText.trim();
    } catch {}
  }
  if (!label && el.closest) {
    const pLbl = el.closest('label');
    if (pLbl && pLbl.innerText) label = pLbl.innerText.trim();
  }
  label = (label || placeholder || nameAttr).replace(/\\s+/g, ' ').slice(0, 64);

  const hint = [ac, rawType, nameAttr, label, placeholder].join(' ').toLowerCase();
  let inputType = 'text';
  let normAc = ac || undefined;
  if (ac === 'one-time-code' || /otp|totp|2fa|two.?factor|verif.*code|auth.*code|security.?code|验证码|动态码|安全码|校验码|6.?digit/.test(hint)) {
    inputType = 'otp';
    normAc = 'one-time-code';
  } else if (rawType === 'password' || ac.includes('password')) {
    inputType = 'password';
    normAc = ac || 'current-password';
  } else if (rawType === 'email' || ac === 'email') {
    inputType = 'email';
    normAc = 'email';
  } else if (rawType === 'tel' || ac === 'tel') {
    inputType = 'tel';
    normAc = 'tel';
  } else if (rawType === 'number' || inputMode === 'numeric' || inputMode === 'decimal') {
    inputType = 'number';
  } else if (rawType === 'url') {
    inputType = 'url';
  } else if (rawType === 'search') {
    inputType = 'search';
  } else if (ac === 'username' || /user|login|account|账号|用户名|邮箱|手机号/.test(hint)) {
    normAc = 'username';
  }

  let value = '';
  if (inputType !== 'password') {
    if (typeof el.value === 'string') value = el.value.slice(0, 500);
    else if (el.isContentEditable) value = (el.innerText || '').slice(0, 500);
  }

  return {
    tag,
    inputType,
    ...(normAc ? { autocomplete: normAc } : {}),
    ...(label ? { label } : {}),
    ...(placeholder ? { placeholder } : {}),
    value,
    domain: location.hostname || '',
  };
})()`

type StateListener = (state: LiveBrowserState) => void
const listeners = new Set<StateListener>()
const handbackWaiters = new Set<() => void>()

let latestFrameJpeg: Buffer | null = null
let capturedFrameSeq = -1
let lastFrameRequestedAt = 0
let idleCloseTimer: ReturnType<typeof setTimeout> | null = null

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
  focusedInput: null,
  error: null,
}

function resetIdleCloseTimer(): void {
  if (idleCloseTimer) {
    clearTimeout(idleCloseTimer)
    idleCloseTimer = null
  }
  if (!liveState.active || liveState.controlMode === 'user') return
  idleCloseTimer = setTimeout(() => {
    idleCloseTimer = null
    if (liveState.active && liveState.controlMode === 'agent' && handbackWaiters.size === 0) {
      closeLiveBrowser('浏览器闲置已自动休眠关闭以节省流量')
    }
  }, IDLE_AUTO_CLOSE_MS)
  idleCloseTimer.unref?.()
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

export function hasPendingHandbackWaiters(): boolean {
  return handbackWaiters.size > 0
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
    timer.unref?.()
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
    ...(mode === 'agent' ? { focusedInput: null } : {}),
    lastAction: mode === 'user' ? '你已接管浏览器，点击网页输入框可直接弹出键盘输入' : '已将浏览器操作权交还给助手',
    error: null,
  })
  if (mode === 'agent') {
    for (const wake of [...handbackWaiters]) wake()
    resetIdleCloseTimer()
  } else if (idleCloseTimer) {
    clearTimeout(idleCloseTimer)
    idleCloseTimer = null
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
  private frameInFlight: Promise<Buffer | null> | null = null

  get isConnected(): boolean {
    return Boolean(this.proc && !this.proc.killed && this.ws && this.ws.readyState === WebSocket.OPEN)
  }

  async ensureStarted(): Promise<void> {
    if (this.isConnected) {
      resetIdleCloseTimer()
      return
    }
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
        emitBrowserState({ active: false, loading: false, focusedInput: null })
      }
    })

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
          this.scheduleSnapshot(160)
        } else if (msg.method === 'Page.frameNavigated') {
          const frame = msg.params?.frame as { parentId?: string; url?: string } | undefined
          if (frame && !frame.parentId && typeof frame.url === 'string') {
            emitBrowserState({ url: frame.url, active: true, focusedInput: null })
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
        emitBrowserState({ active: false, loading: false, focusedInput: null })
      }
    })

    await this.send('Page.enable', {})
    await this.send('Runtime.enable', {})
    await this.send('Network.enable', {})
    await this.send('Page.addScriptToEvaluateOnNewDocument', { source: SAME_TAB_NAVIGATION_SCRIPT })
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
    resetIdleCloseTimer()
  }

  private scheduleSnapshot(delayMs = 160): void {
    if (this.snapTimer) clearTimeout(this.snapTimer)
    this.snapTimer = setTimeout(() => {
      this.snapTimer = null
      const viewerActive = Date.now() - lastFrameRequestedAt < ACTIVE_VIEWER_WINDOW_MS
      if (viewerActive) {
        void this.refreshMetaAndFrame().catch(() => undefined)
      } else {
        void this.refreshMetaOnly().catch(() => undefined)
      }
    }, delayMs)
    this.snapTimer.unref?.()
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

  /** 无人打开实时画面时仅同步轻量 URL/标题并递增 frameSeq，不产生后台 JPEG 截图开销 */
  async refreshMetaOnly(): Promise<void> {
    if (!this.isConnected) return
    try {
      const evalRes = await this.send(
        'Runtime.evaluate',
        {
          expression: '({ title: document.title || "", url: location.href || "" })',
          returnByValue: true,
        },
        3000,
      )
      const val = (evalRes.result as { value?: { title?: string; url?: string } } | undefined)?.value
      emitBrowserState({
        active: true,
        ...(val?.url ? { url: val.url } : {}),
        ...(val?.title !== undefined ? { title: val.title } : {}),
        frameSeq: liveState.frameSeq + 1,
        error: null,
      })
    } catch {
      // ignore transient navigation eval error
    }
  }

  async inspectFocusedInput(): Promise<BrowserFocusedInput | null> {
    if (!this.isConnected) return null
    try {
      const res = await this.send(
        'Runtime.evaluate',
        { expression: INSPECT_FOCUSED_INPUT_SCRIPT, returnByValue: true },
        2500,
      )
      const val = (res.result as { value?: BrowserFocusedInput | null } | undefined)?.value ?? null
      return val
    } catch {
      return null
    }
  }

  async refreshMetaAndFrame(includeFocusedInput = false): Promise<Buffer | null> {
    if (!this.isConnected) return latestFrameJpeg
    if (this.frameInFlight) return this.frameInFlight
    this.frameInFlight = (async () => {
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
        const focused = includeFocusedInput ? await this.inspectFocusedInput() : liveState.focusedInput
        const shot = await this.send(
          'Page.captureScreenshot',
          { format: 'jpeg', quality: 80 },
          6000,
        )
        const b64 = typeof shot.data === 'string' ? shot.data : ''
        if (b64) {
          latestFrameJpeg = Buffer.from(b64, 'base64')
          const nextSeq = liveState.frameSeq + 1
          capturedFrameSeq = nextSeq
          emitBrowserState({
            active: true,
            ...(val?.url ? { url: val.url } : {}),
            ...(val?.title !== undefined ? { title: val.title } : {}),
            ...(includeFocusedInput ? { focusedInput: focused } : {}),
            frameSeq: nextSeq,
            error: null,
          })
        }
        return latestFrameJpeg
      } catch {
        return latestFrameJpeg
      } finally {
        this.frameInFlight = null
      }
    })()
    return this.frameInFlight
  }

  async navigateAndSettle(url: string, timeoutMs = 20_000): Promise<void> {
    await this.ensureStarted()
    resetIdleCloseTimer()
    emitBrowserState({
      active: true,
      loading: true,
      url,
      focusedInput: null,
      lastAction: `打开 ${url}`,
      error: null,
    })
    await this.send('Page.navigate', { url }, Math.min(timeoutMs, 15_000))
    const deadline = Date.now() + Math.min(timeoutMs, 8_000)
    while (Date.now() < deadline) {
      await sleep(260)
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
    await sleep(420)
    emitBrowserState({ loading: false })
    if (Date.now() - lastFrameRequestedAt < ACTIVE_VIEWER_WINDOW_MS) {
      await this.refreshMetaAndFrame(false)
    } else {
      await this.refreshMetaOnly()
    }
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
  if (idleCloseTimer) {
    clearTimeout(idleCloseTimer)
    idleCloseTimer = null
  }
  session.dispose()
}
process.once('exit', cleanupOnExit)

export async function getLiveBrowserFrame(refresh = false): Promise<Buffer | null> {
  lastFrameRequestedAt = Date.now()
  if (session.isConnected && (refresh || !latestFrameJpeg || capturedFrameSeq !== liveState.frameSeq)) {
    return session.refreshMetaAndFrame(false)
  }
  return latestFrameJpeg
}

export function closeLiveBrowser(reason = '已关闭实时浏览器会话'): LiveBrowserState {
  if (idleCloseTimer) {
    clearTimeout(idleCloseTimer)
    idleCloseTimer = null
  }
  session.dispose()
  latestFrameJpeg = null
  capturedFrameSeq = -1
  for (const wake of [...handbackWaiters]) wake()
  return emitBrowserState({
    active: false,
    loading: false,
    controlMode: 'agent',
    url: '',
    title: '',
    focusedInput: null,
    lastAction: reason,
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

/** 对当前焦点输入框使用原生 value setter 覆盖写入并触发 React/Vue 事件链（支持富文本 contenteditable 回退） */
async function fillActiveElementValue(text: string): Promise<boolean> {
  const evalRes = await session.send(
    'Runtime.evaluate',
    {
      expression: `((val) => {
        let el = document.activeElement;
        while (el && el.shadowRoot && el.shadowRoot.activeElement) {
          el = el.shadowRoot.activeElement;
        }
        if (!el || el === document.body) return { ok: false, mode: 'none' };
        const tag = (el.tagName || '').toLowerCase();
        if (tag === 'input' || tag === 'textarea') {
          const proto = tag === 'textarea' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
          const desc = Object.getOwnPropertyDescriptor(proto, 'value');
          if (desc && desc.set) desc.set.call(el, val);
          else el.value = val;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return { ok: true, mode: 'native' };
        }
        if (el.isContentEditable) {
          el.focus();
          try {
            const sel = window.getSelection();
            const range = document.createRange();
            range.selectNodeContents(el);
            sel.removeAllRanges();
            sel.addRange(range);
            document.execCommand('insertText', false, val);
          } catch {
            el.textContent = val;
            el.dispatchEvent(new InputEvent('input', { bubbles: true, data: val }));
          }
          return { ok: true, mode: 'editable' };
        }
        return { ok: false, mode: 'unsupported' };
      })(${JSON.stringify(text)})`,
      returnByValue: true,
    },
    4000,
  )
  const val = (evalRes.result as { value?: { ok?: boolean } } | undefined)?.value
  return Boolean(val?.ok)
}

function buildCdpCookieParam(c: BrowserCookieInput, fallbackOriginUrl: string): Record<string, unknown> | null {
  const name = (c.name ?? '').trim()
  if (!name) return null
  let fallbackHost = ''
  let fallbackSecure = true
  try {
    const parsed = new URL(fallbackOriginUrl)
    fallbackHost = parsed.hostname
    fallbackSecure = parsed.protocol === 'https:'
  } catch {
    // ignore
  }
  const rawDomain = (c.domain ?? '').trim()
  const cleanHost = rawDomain.replace(/^\.+/, '') || fallbackHost
  if (!cleanHost) return null
  const isHostPrefix = name.startsWith('__Host-')
  const isSecure = isHostPrefix ? true : Boolean(c.secure || fallbackSecure || name.startsWith('__Secure-'))
  const path = isHostPrefix ? '/' : (c.path?.trim() || '/')
  const cookieUrl = `${isSecure ? 'https' : 'http'}://${cleanHost}${path.startsWith('/') ? path : `/${path}`}`

  const param: Record<string, unknown> = {
    name,
    value: c.value ?? '',
    url: cookieUrl,
    path,
    secure: isSecure,
    httpOnly: Boolean(c.httpOnly),
  }
  // RFC 6265bis: __Host- 前缀 Cookie 严禁携带 domain 属性，仅绑定精确 host url
  if (!isHostPrefix && rawDomain.startsWith('.')) {
    param.domain = rawDomain
  }
  if (c.sameSite === 'Strict' || c.sameSite === 'Lax' || c.sameSite === 'None') {
    param.sameSite = c.sameSite
  }
  if (typeof c.expires === 'number' && Number.isFinite(c.expires) && c.expires > 0) {
    param.expires = c.expires
  }
  return param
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
  if (actor === 'user') {
    lastFrameRequestedAt = Date.now()
  }

  try {
    await session.ensureStarted()
    resetIdleCloseTimer()

    switch (body.action) {
      case 'open': {
        const safeUrl = validateHttpUrl(body.url)
        await session.navigateAndSettle(safeUrl)
        if (actor === 'user') {
          await session.refreshMetaAndFrame(false)
        }
        break
      }
      case 'click': {
        const x = Math.round(Math.max(0, Math.min(1, Number(body.xRatio) || 0)) * DEFAULT_WIDTH)
        const y = Math.round(Math.max(0, Math.min(1, Number(body.yRatio) || 0)) * DEFAULT_HEIGHT)
        emitBrowserState({ lastAction: `${actor === 'user' ? '手动' : '助手'}点击 (${x}, ${y})` })
        await session.send('Runtime.evaluate', { expression: SAME_TAB_NAVIGATION_SCRIPT }, 2000).catch(() => undefined)
        await session.send('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x,
          y,
          pointerType: 'mouse',
        })
        await session.send('Input.dispatchMouseEvent', {
          type: 'mousePressed',
          x,
          y,
          button: 'left',
          buttons: 1,
          clickCount: 1,
          pointerType: 'mouse',
        })
        await session.send('Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          x,
          y,
          button: 'left',
          buttons: 0,
          clickCount: 1,
          pointerType: 'mouse',
        })
        await sleep(340)
        await session.refreshMetaAndFrame(actor === 'user')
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
        await session.refreshMetaAndFrame(actor === 'user')
        break
      }
      case 'fill_active': {
        const text = String(body.text ?? '')
        emitBrowserState({ lastAction: '填入网页输入框' })
        const replaced = await fillActiveElementValue(text)
        if (!replaced && text) {
          await session.send('Input.insertText', { text })
        }
        if (body.submit) {
          await sleep(80)
          await dispatchNamedKey('Enter')
          await sleep(420)
        } else {
          await sleep(220)
        }
        await session.refreshMetaAndFrame(true)
        break
      }
      case 'blur_active': {
        await session
          .send('Runtime.evaluate', {
            expression: '(() => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); })()',
          })
          .catch(() => undefined)
        emitBrowserState({ focusedInput: null })
        break
      }
      case 'sync_cookies': {
        const safeUrl = validateHttpUrl(body.url)
        const cdpCookies = (body.cookies ?? [])
          .map((c) => buildCdpCookieParam(c, safeUrl))
          .filter((c): c is Record<string, unknown> => c !== null)
        if (cdpCookies.length > 0) {
          await session.send('Network.setCookies', { cookies: cdpCookies }, 8000)
        }
        emitBrowserState({
          lastAction: `已从手机钥匙串同步 ${cdpCookies.length} 项登录凭证`,
          focusedInput: null,
        })
        await session.navigateAndSettle(safeUrl)
        await session.refreshMetaAndFrame(false)
        if (body.autoHandback !== false) {
          setBrowserControlMode('agent')
        }
        break
      }
      case 'key': {
        emitBrowserState({ lastAction: `按键 ${body.key}` })
        await dispatchNamedKey(body.key)
        await sleep(260)
        await session.refreshMetaAndFrame(actor === 'user')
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
        await session.refreshMetaAndFrame(false)
        break
      }
      case 'back': {
        await session.send('Runtime.evaluate', { expression: 'history.back()' })
        await sleep(420)
        await session.refreshMetaAndFrame(false)
        break
      }
      case 'forward': {
        await session.send('Runtime.evaluate', { expression: 'history.forward()' })
        await sleep(420)
        await session.refreshMetaAndFrame(false)
        break
      }
      case 'reload': {
        await session.send('Page.reload', {})
        await sleep(550)
        await session.refreshMetaAndFrame(false)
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
      expression: SNAPSHOT_BUILDER_SCRIPT,
      returnByValue: true,
    },
    6000,
  )
  const val = (res.result as {
    value?: { title?: string; url?: string; text?: string; lines?: string[] }
  } | undefined)?.value
  const title = val?.title ?? ''
  const url = val?.url ?? liveState.url
  const text = val?.text ?? ''
  const lines = val?.lines ?? []
  const header = title ? `标题：${title}\n地址：${url}\n\n` : `地址：${url}\n\n`
  const controls =
    lines.length > 0
      ? `\n\n可交互无障碍快照（直接用 ref 如 "@e1" 调用 browser_act 的 click / fill / select）：\n${lines.join('\n')}`
      : '\n\n（当前视口未检测到可交互控件）'
  return `${header}${(text || '(页面渲染后无可见文本)').slice(0, 12_000)}${controls}`
}

/** 供用户点击「交还给助手」后生成精炼交接快照，驱动主聊助手自动继续 */
export async function getLiveBrowserHandoffSummary(): Promise<string> {
  if (!session.isConnected || !liveState.active) {
    return liveState.url ? `当前浏览器地址：${liveState.url}` : '当前浏览器未处于活动页面。'
  }
  try {
    return await extractLivePageSummary()
  } catch {
    return `当前浏览器地址：${liveState.url}（标题：${liveState.title || '未知'}）`
  }
}

function normalizeRefId(raw?: string): string {
  if (!raw) return ''
  const clean = raw.trim().replace(/^@/, '')
  return /^e\d+$/i.test(clean) ? clean.toLowerCase() : ''
}

async function resolveTargetElementCenter(opts: {
  ref?: string
  selector?: string
  text?: string
}): Promise<{
  ok: boolean
  xRatio?: number
  yRatio?: number
  tag?: string
  blockedBy?: string
  reason?: string
}> {
  const refId = normalizeRefId(opts.ref)
  const selector = (opts.selector ?? '').trim()
  const targetText = (opts.text ?? '').trim()

  const res = await session.send(
    'Runtime.evaluate',
    {
      expression: `((params) => {
        const findInRoots = (predicate) => {
          const stack = [document];
          while (stack.length) {
            const root = stack.shift();
            if (!root || !root.querySelectorAll) continue;
            for (const el of root.querySelectorAll('*')) {
              if (predicate(el)) return el;
              if (el.shadowRoot) stack.push(el.shadowRoot);
            }
          }
          return null;
        };

        let el = null;
        if (params.refId) {
          el = findInRoots((node) => node.getAttribute && node.getAttribute('data-telos-ref') === params.refId);
          if (!el) {
            return { ok: false, reason: '引用 @' + params.refId + ' 已失效（页面可能发生了跳转或重绘），请先执行 snapshot 获取最新 @eN 引用。' };
          }
        } else if (params.selector) {
          try {
            el = findInRoots((node) => node.matches && node.matches(params.selector));
          } catch (e) {
            return { ok: false, reason: '无效 CSS 选择器：' + params.selector };
          }
          if (!el) return { ok: false, reason: '未找到匹配选择器：' + params.selector };
        } else if (params.targetText) {
          const needle = params.targetText.toLowerCase();
          el = findInRoots((node) => {
            const tag = (node.tagName || '').toLowerCase();
            if (!['a', 'button', 'input', 'textarea', 'select', 'label', 'summary', 'span', 'div', 'li'].includes(tag)) return false;
            const r = node.getBoundingClientRect();
            if (r.width < 4 || r.height < 4) return false;
            const t = (node.innerText || node.getAttribute('aria-label') || node.getAttribute('placeholder') || node.getAttribute('value') || '').replace(/\\s+/g, ' ').trim().toLowerCase();
            return Boolean(t && (t === needle || t.includes(needle)));
          });
          if (!el) return { ok: false, reason: '页面上未找到包含「' + params.targetText + '」的可操作元素' };
        } else {
          return { ok: false, reason: '请提供 ref（如 "@e1"）、selector 或 text' };
        }

        if (el.disabled || el.getAttribute('aria-disabled') === 'true') {
          return { ok: false, reason: '目标元素当前处于禁用（disabled）状态' };
        }

        el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        const rect = el.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) {
          return { ok: false, reason: '目标元素不可见或尺寸为 0' };
        }
        const cx = Math.max(2, Math.min(window.innerWidth - 2, rect.left + rect.width / 2));
        const cy = Math.max(2, Math.min(window.innerHeight - 2, rect.top + rect.height / 2));

        // 遮挡自检（与 agent-browser 对齐：若被弹窗/横幅挡住则明确报错，绝不假装点中）
        const hit = document.elementFromPoint(cx, cy);
        if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) {
          const hitLabel = hit.closest && hit.closest('label');
          const isAssociatedLabel = hitLabel && (hitLabel.htmlFor === el.id || hitLabel.contains(el));
          if (!isAssociatedLabel) {
            const blockerDesc = '<' + hit.tagName.toLowerCase() + (hit.id ? '#' + hit.id : '') + (hit.className && typeof hit.className === 'string' ? '.' + hit.className.trim().split(/\\s+/).slice(0, 2).join('.') : '') + '>';
            return {
              ok: false,
              blockedBy: blockerDesc,
              reason: '目标元素被浮层 ' + blockerDesc + ' 遮挡，请先关闭弹窗/横幅或重新 snapshot 查看当前浮层按钮。',
            };
          }
        }

        return {
          ok: true,
          tag: (el.tagName || '').toLowerCase(),
          xRatio: cx / window.innerWidth,
          yRatio: cy / window.innerHeight,
        };
      })(${JSON.stringify({ refId, selector, targetText })})`,
      returnByValue: true,
    },
    5000,
  )

  return (
    (res.result as {
      value?: { ok: boolean; xRatio?: number; yRatio?: number; tag?: string; blockedBy?: string; reason?: string }
    } | undefined)?.value ?? { ok: false, reason: '无法定位页面元素' }
  )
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

export type BrowserActAction =
  | 'snapshot'
  | 'click'
  | 'fill'
  | 'select'
  | 'wait'
  | 'click_selector'
  | 'click_text'
  | 'click_xy'
  | 'type'
  | 'key'
  | 'scroll'
  | 'read'

/** 在当前常驻浏览器页面中通过 @eN 引用、选择器或坐标执行精准交互并返回最新无障碍快照。 */
export async function browserAct(input: {
  action: BrowserActAction
  ref?: string
  selector?: string
  text?: string
  xRatio?: number
  yRatio?: number
  key?: string
  deltaY?: number
  waitMs?: number
  submit?: boolean
}): Promise<string> {
  await waitForAgentControl()
  await session.ensureStarted()
  resetIdleCloseTimer()

  switch (input.action) {
    case 'snapshot':
    case 'read': {
      if (Date.now() - lastFrameRequestedAt < ACTIVE_VIEWER_WINDOW_MS) {
        await session.refreshMetaAndFrame(false)
      } else {
        await session.refreshMetaOnly()
      }
      break
    }
    case 'click':
    case 'click_selector':
    case 'click_text': {
      const target = await resolveTargetElementCenter({
        ref: input.ref,
        selector: input.action === 'click_selector' ? (input.selector ?? input.ref) : input.selector,
        text: input.action === 'click_text' ? input.text : (!input.ref && !input.selector ? input.text : undefined),
      })
      if (!target.ok) {
        throw new Error(target.reason || '未找到目标可点击元素')
      }
      await performLiveBrowserAction(
        { action: 'click', xRatio: target.xRatio ?? 0.5, yRatio: target.yRatio ?? 0.5 },
        'agent',
      )
      break
    }
    case 'fill': {
      if (input.ref || input.selector) {
        const target = await resolveTargetElementCenter({ ref: input.ref, selector: input.selector })
        if (!target.ok) {
          throw new Error(target.reason || '未找到目标输入框')
        }
        await performLiveBrowserAction(
          { action: 'click', xRatio: target.xRatio ?? 0.5, yRatio: target.yRatio ?? 0.5 },
          'agent',
        )
      }
      const valText = input.text ?? ''
      emitBrowserState({ lastAction: `助手填写表单内容` })
      const ok = await fillActiveElementValue(valText)
      if (!ok && valText) {
        await session.send('Input.insertText', { text: valText })
      }
      if (input.submit) {
        await sleep(80)
        await dispatchNamedKey('Enter')
        await sleep(450)
      } else {
        await sleep(240)
      }
      if (Date.now() - lastFrameRequestedAt < ACTIVE_VIEWER_WINDOW_MS) {
        await session.refreshMetaAndFrame(false)
      } else {
        await session.refreshMetaOnly()
      }
      break
    }
    case 'select': {
      const refId = normalizeRefId(input.ref)
      const selector = (input.selector ?? '').trim()
      const optionNeedle = (input.text ?? '').trim()
      if (!optionNeedle) throw new Error('select 操作需要提供 text（选项值或可见文字）')
      const selRes = await session.send(
        'Runtime.evaluate',
        {
          expression: `((params) => {
            const el = params.refId
              ? document.querySelector('[data-telos-ref=' + JSON.stringify(params.refId) + ']')
              : (params.selector ? document.querySelector(params.selector) : null);
            if (!el || el.tagName.toLowerCase() !== 'select') {
              return { ok: false, reason: '未找到目标 <select> 下拉框' };
            }
            const needle = params.optionNeedle.toLowerCase();
            const opt = Array.from(el.options).find(
              (o) => o.value.toLowerCase() === needle || (o.textContent || '').trim().toLowerCase().includes(needle)
            );
            if (!opt) return { ok: false, reason: '下拉框中未找到选项：' + params.optionNeedle };
            el.value = opt.value;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            return { ok: true, selected: (opt.textContent || opt.value).trim() };
          })(${JSON.stringify({ refId, selector, optionNeedle })})`,
          returnByValue: true,
        },
        4000,
      )
      const selVal = (selRes.result as { value?: { ok?: boolean; reason?: string } } | undefined)?.value
      if (!selVal?.ok) throw new Error(selVal?.reason || '下拉框选择失败')
      await sleep(250)
      break
    }
    case 'wait': {
      const maxWait = Math.max(200, Math.min(6000, Math.round(Number(input.waitMs) || 1500)))
      const waitText = (input.text ?? '').trim().toLowerCase()
      if (!waitText) {
        await sleep(maxWait)
      } else {
        const deadline = Date.now() + maxWait
        while (Date.now() < deadline) {
          const check = await session.send(
            'Runtime.evaluate',
            {
              expression: `(document.body ? document.body.innerText : '').toLowerCase().includes(${JSON.stringify(waitText)})`,
              returnByValue: true,
            },
            2000,
          )
          if ((check.result as { value?: boolean } | undefined)?.value === true) break
          await sleep(250)
        }
      }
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
      await performLiveBrowserAction({ action: 'scroll', deltaY: input.deltaY ?? 480 }, 'agent')
      break
  }

  return extractLivePageSummary()
}

/** 任务完成后主动关闭无头浏览器，释放进程内存并停止任何后台网络活动。 */
export async function browserClose(): Promise<string> {
  closeLiveBrowser('助手已完成任务并关闭浏览器')
  return '已关闭实时浏览器并释放后台连接。'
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
