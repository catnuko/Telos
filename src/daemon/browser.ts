import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { LiveBrowserActionBody, LiveBrowserState } from '../shared/protocol'
import { SpaceControl } from './ego/control.mjs'
import { Frames } from './ego/frames.mjs'
import { connect, detectBrowser, preferences, running, savePreferences, type BrowserPrefs } from './ego/settings'
import type { Connection } from './ego/transport.mjs'
export { detectBrowser }

function validateHttpUrl(raw: string): string {
  const trimmed = raw.trim()
  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) ? trimmed : `https://${trimmed}`
  let parsed: URL
  try {
    parsed = new URL(withScheme)
  } catch {
    throw new Error('非法网页地址')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`浏览器仅支持 http / https 地址：${parsed.protocol}`)
  }
  if (parsed.username || parsed.password) throw Error('网页地址不能包含用户名或密码')
  return parsed.toString()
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

type Scope = { sessionId: string; runId: string; isBackground?: boolean }
type Meta = { label: string; nextRef?: number } & Pick<
  LiveBrowserState,
  'url' | 'title' | 'focusedInput' | 'viewportWidth' | 'viewportHeight'
> & { stamp: string; summary?: string; login: boolean }
type Action = {
  action: string
  ref?: string
  selector?: string
  text?: string
  key?: string
  xRatio?: number
  yRatio?: number
  deltaY?: number
  waitMs?: number
  submit?: boolean
  file?: string
}
export type BrowserActAction = Action['action']
const tasks = new Map<string, Task>()
const listeners = new Set<(s: LiveBrowserState) => void>()
let selected: Task | undefined
let emptyMode: LiveBrowserState['controlMode'] = 'agent'
function blank(): LiveBrowserState {
  return {
    available: detectBrowser().available && !!preferences().profile,
    active: false,
    controlMode: emptyMode,
    url: '',
    title: '',
    loading: false,
    viewportWidth: 1280,
    viewportHeight: 800,
    updatedAt: Date.now(),
    frameSeq: 0,
    focusedInput: null,
    error: null,
  }
}
function emit() {
  for (const fn of listeners) fn(getLiveBrowserState())
}
export function subscribeBrowserState(fn: (s: LiveBrowserState) => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
function select(t: Task) {
  selected = t
  emit()
}
function keyFor(scope: Scope) {
  return scope.isBackground ? 'run:' + scope.runId : 'session:' + scope.sessionId
}
export function getLiveBrowserState(): LiveBrowserState {
  return {
    ...(selected?.state ?? blank()),
    tasks: [...tasks.values()].map((t) => ({ id: t.id, title: t.state.title || 'Telos', sessionId: t.sessionId })),
  }
}
export function chooseTask(id: string) {
  const t = [...tasks.values()].find((t) => t.id === id)
  if (!t) throw Error('任务已结束')
  select(t)
  return getLiveBrowserState()
}
export function updateBrowserSettings(p: BrowserPrefs) {
  if (tasks.size) throw Error('请先结束正在使用的 Telos 任务，再更改浏览器设置')
  const saved = savePreferences(p)
  emit()
  return saved
}
const messages: Record<string, string> = {
  MOLI_HANDOFF: '请直接在 Telos 实时浏览器中接管，Moli 没有独立窗口',
  MOLI_TIMEOUT: 'Moli 操作超时，任务已关闭，请检查结果后再试',
  STALE_REF: '元素引用已过期，请重新 snapshot',
  CONTROL_CHANGED: '控制权已切换，请等待交还后读取新快照',
  EGO_TASK_SPACE_USER_IN_CONTROL: '主机已接管，请在主机浏览器中交还',
  INVALID_PAGE_URL: '仅支持不含用户名和密码的 HTTP 或 HTTPS 网页',
  PAGE_CHANGED: '页面正在跳转，请刷新快照后继续',
  EGO_TASK_SPACE_INACTIVE: 'Ego Lite 任务已结束，请重新打开',
  PROFILE_UNAVAILABLE: '找不到所选的 Ego Lite Profile，请在设置 → 浏览器中检查配置',
  PAGE_CLOSED: '任务标签已关闭，请重新打开',
  EGO_CDP_REQUEST_TIMEOUT: 'Ego Lite 未及时生成画面',
}
class Task {
  id = randomUUID()
  prefs = preferences()
  control = new SpaceControl()
  frames = new Frames(true)
  state: LiveBrowserState = { ...blank(), active: true, controlMode: 'agent', taskId: this.id }
  runs = new Set<string>()
  last = Date.now()
  viewing = 0
  streaming = false
  device = ''
  busy = 0
  ready: Promise<unknown>
  rpc: Connection
  spaceId?: number
  pageLabel = 'p1'
  nextRef = 1
  recovering = false
  constructor(
    public key: string,
    public sessionId: string,
    public background: boolean,
  ) {
    if (tasks.size >= 8) throw Error('请先结束部分闲置的浏览器任务')
    if (!this.prefs.profile) throw Error('浏览器已停用，可在设置 → 浏览器中选择 Profile')
    this.rpc = connect(this.prefs)
    this.ready = this.rpc
      .call<{
        id: number
        profile: string
      }>({ op: 'start', name: 'Telos-' + this.id, profile: this.prefs.profile })
      .then((r) => {
        // Reconnect to the original profile even if the browser default changes.
        this.prefs.profile = r.profile
        this.spaceId = r.id
      })
    this.ready.catch(() => this.drop())
    tasks.set(key, this)
    if (!selected || (selected.control.owner === 'agent' && selected.viewing < Date.now() - 4000 && !background))
      select(this)
  }
  patch(p: Partial<LiveBrowserState>) {
    this.state = { ...this.state, ...p, updatedAt: Date.now() }
    if (selected === this) emit()
  }
  drop() {
    this.control.stop(true)
    this.frames.clear()
    this.rpc.close()
    if (tasks.get(this.key) === this) tasks.delete(this.key)
    if (selected === this) {
      selected = tasks.values().next().value
      emptyMode = 'agent'
    }
    emit()
  }
  apply(m: Meta, action?: string) {
    this.pageLabel = m.label
    this.nextRef = m.nextRef ?? this.nextRef
    const { title, url, viewportWidth, viewportHeight, focusedInput } = m
    const lastAction = m.login ? '需要你接管并完成登录或验证' : (action ?? this.state.lastAction)
    if (m.login && !this.state.needsVerification && this.sessionId) verification?.(this.sessionId)
    this.patch({
      title,
      url,
      viewportWidth,
      viewportHeight,
      focusedInput: this.control.owner === 'mobile' ? focusedInput : null,
      lastAction,
      error: null,
      loading: false,
      needsVerification: m.login,
    })
    return m.summary || ''
  }
  async send<T>(msg: Record<string, unknown>): Promise<T> {
    this.busy++
    try {
      await this.ready
      return await this.rpc.call<T>(msg)
    } catch (err) {
      const code = (err as Error).message
      const message = messages[code] ?? code
      if (code === 'EGO_TASK_SPACE_USER_IN_CONTROL') {
        if (this.control.owner === 'mac') throw Error(message)
        this.control.stop()
        this.frames.clear()
        this.patch({
          controlMode: 'user',
          macControl: true,
          focusedInput: null,
          lastAction: message,
          loading: false,
        })
      } else if (!this.rpc.connected && this.spaceId && this.prefs.profile !== '@moli' && !this.recovering && running()) {
        // Reattach only to our exact managed space. Don't replay the failed
        // command, which may already have had an external effect.
        this.recovering = true
        this.frames.clear()
        try {
          this.rpc = connect({ ...this.prefs, autoStart: false })
          this.ready = this.rpc.call({
            op: 'resume',
            id: this.spaceId,
            name: 'Telos-' + this.id,
            profile: this.prefs.profile,
            label: this.pageLabel,
            nextRef: this.nextRef,
          })
          await this.ready
          this.patch({ error: '已重新连接，请检查页面后继续', loading: false })
        } catch {
          this.drop()
        } finally {
          this.recovering = false
        }
      } else if (
        !this.rpc.connected ||
        ['EGO_TASK_SPACE_INACTIVE', 'EGO_TASK_SPACE_NOT_FOUND', 'EGO_BROWSER_UNAVAILABLE'].includes(code)
      ) {
        this.drop()
      } else if (code === 'INVALID_PAGE_URL' || code === 'PAGE_CHANGED') {
        this.frames.clear()
        this.patch({ url: '', title: '', focusedInput: null, loading: false, error: message })
      } else this.patch({ error: message, loading: false })
      throw Error(message)
    } finally {
      this.busy--
    }
  }
  async action(actor: 'agent' | 'mobile', a: Action) {
    return this.control.run(actor, async () => {
      this.last = Date.now()
      const remote = actor === 'mobile'
      this.frames.interact()
      if (a.action === 'tabs') return '任务标签：' + (await this.send<string[]>({ op: 'tabs' })).join(', ')
      const op =
        a.action === 'open' || a.action === 'new_tab'
          ? 'open'
          : a.action === 'switch_tab'
            ? 'switch'
            : a.action === 'close_tab'
              ? 'closeTab'
              : ['snapshot', 'read'].includes(a.action)
                ? 'snapshot'
                : 'act'
      if (['switch', 'closeTab'].includes(op)) this.frames.clear()
      if (op === 'open') {
        a.text = validateHttpUrl(a.text || '')
        this.frames.clear()
        this.patch({ loading: true, focusedInput: null })
      }
      const m = await this.send<Meta>({
        ...a,
        op,
        remote,
        newTab: a.action === 'new_tab',
        label: a.text,
        url: a.text,
      })
      this.last = Date.now()
      return this.apply(m, a.action)
    })
  }
  async close(actor: 'agent' | 'mobile') {
    await this.control.run(actor, async () => {
      await this.send({ op: 'finish' })
    })
    this.drop()
  }
  async frame(seq?: number, quality?: number) {
    this.viewing = Date.now()
    this.streaming = true
    const q = Math.min(this.prefs.quality, Math.max(30, Number(quality) || 90))
    return this.control.run('viewer', () =>
      this.frames.read(
        async () => {
          const m = await this.send<Meta>({ op: 'meta' })
          if (
            this.state.error ||
            m.url !== this.state.url ||
            m.title !== this.state.title ||
            m.login !== this.state.needsVerification
          )
            this.apply(m)
          return m.stamp
        },
        async (changed) => {
          const jpeg = await this.send<string | null>({
            op: 'frame',
            quality: q,
            width: q < 50 ? 900 : q < 75 ? 1280 : 1800,
            changed,
          })
          return jpeg ? Buffer.from(jpeg, 'base64') : null
        },
        seq,
      ),
    )
  }
}

function forAgent(scope: Scope, open = false) {
  const key = keyFor(scope)
  const t = tasks.get(key) ?? (open ? new Task(key, scope.sessionId, !!scope.isBackground) : undefined)
  if (!t) throw Error('当前任务没有浏览器页面，请先 browser_open')
  t.runs.add(scope.runId)
  return t
}
// Bind pending approvals to this task and ownership period. A user's
// intervening takeover must never release a previously queued write.
export function guardBrowserAction(scope: Scope) {
  const key = keyFor(scope)
  const before = tasks.get(key)
  if (!before || before.control.owner !== 'agent') throw Error('没有可操作的任务页面，或用户正在接管')
  const epoch = before.control.epoch
  return () => {
    if (tasks.get(key) !== before || before.control.epoch !== epoch || before.control.owner !== 'agent')
      throw Error('审批期间控制权已改变，请先重新读取页面')
  }
}
export function browserRunEnded(runId: string) {
  for (const t of tasks.values()) if (t.runs.delete(runId)) t.last = Date.now()
}
export async function browserOpen(url: string, scope: Scope) {
  validateHttpUrl(url)
  return forAgent(scope, true).action('agent', { action: 'open', text: url })
}
export async function browserAct(a: Action, scope: Scope) {
  return forAgent(scope).action('agent', a)
}
export async function browserClose(scope: Scope) {
  const t = tasks.get(keyFor(scope))
  if (t) await t.close('agent')
  return '已释放 Telos 任务页面'
}
export async function browserScreenshot(
  url: string,
  path: string,
  width: number | undefined,
  _height: number | undefined,
  scope: Scope,
) {
  validateHttpUrl(url)
  const t = forAgent(scope, true)
  if (t.state.url !== url) await t.action('agent', { action: 'open', text: url })
  const png = await t.control.run('agent', () =>
    t.send<string>({ op: 'png', width: Math.min(2400, Math.max(320, width || 1440)) }),
  )
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, Buffer.from(png, 'base64'))
  return path
}
export async function getLiveBrowserFrame(id?: string, seq?: number, q?: number) {
  const t = selected
  if (!t || id !== t.id || t.control.owner === 'mac') return null
  const result = await t.frame(seq, q)
  if (selected !== t) return null
  if (result.seq !== t.state.frameSeq) t.patch({ frameSeq: result.seq })
  return result
}
let verification: ((session: string) => void) | undefined
export function onBrowserVerification(fn: (session: string) => void) {
  verification = fn
}
type Resume = (summary: string, session: string) => void
let resume: Resume | undefined
export function onBrowserReturn(fn: Resume) {
  resume = fn
}
async function handback(t: Task, from: 'mobile' | 'mac') {
  const m = await t.control.transfer(from, 'agent', () => t.send<Meta>({ op: 'snapshot', reset: true }))
  t.last = Date.now()
  t.frames.clear()
  t.device = ''
  t.patch({ controlMode: 'agent', macControl: false })
  const summary = t.apply(m, '已交还助手')
  if (!t.background && t.sessionId && !m.login) resume?.(summary, t.sessionId)
}
export async function performLiveBrowserAction(
  body: LiveBrowserActionBody & { taskId?: string },
  device = 'local',
) {
  const { action } = body
  let t = selected
  if (t && t.id !== body.taskId) throw Error('任务已切换，请刷新浏览器')
  if (!t) {
    if (body.taskId) throw Error('该任务已结束')
    if (action === 'takeover' || action === 'handback' || action === 'close') {
      emptyMode = action === 'takeover' ? 'user' : 'agent'
      emit()
      return getLiveBrowserState()
    }
    if (body.action !== 'open') throw Error('没有活动任务')
    validateHttpUrl(body.url)
    t = new Task('manual', '', false)
    await t.control.transfer('agent', 'mobile', () => t!.ready)
    t.device = device
    t.patch({ controlMode: 'user' })
  }
  if (t.control.owner === 'mobile' && t.device !== device) throw Error('当前由另一台设备接管，请先交还')
  t.last = Date.now()
  if (action === 'takeover') {
    await t.control.transfer('agent', 'mobile', () => t!.send({ op: 'status' }))
    t.device = device
    t.patch({ controlMode: 'user', lastAction: '手机或桌面已接管' })
  } else if (action === 'handback') await handback(t, 'mobile')
  else if (action === 'close') await t.close(t.control.owner === 'mobile' ? 'mobile' : 'agent')
  else if (action === 'mac_handoff') {
    await t.control.run(t.control.owner === 'mobile' ? 'mobile' : 'agent', () => t!.send({ op: 'handoff' }))
    t.control.stop()
    t.frames.clear()
    t.patch({ controlMode: 'user', macControl: true, lastAction: '请在主机上操作并交还' })
  } else {
    if (
      ![
        'open',
        'click',
        'type',
        'fill_active',
        'blur_active',
        'key',
        'scroll',
        'back',
        'forward',
        'reload',
      ].includes(action)
    )
      throw Error('不支持该操作')
    const a = body as Action & { url?: string }
    await t.action('mobile', {
      action: action === 'click' ? 'click_xy' : action,
      text: action === 'open' ? a.url : a.text,
      xRatio: a.xRatio,
      yRatio: a.yRatio,
      deltaY: a.deltaY,
      submit: a.submit,
      key: a.key,
    })
  }
  return getLiveBrowserState()
}
export async function reapBrowserTasks(now = Date.now()) {
  await Promise.allSettled(
    [...tasks.values()].map(async (t) => {
      if (t.busy) return
      if (t.streaming && now - t.viewing > 2200 && t.control.owner !== 'mac') {
        t.streaming = false
        await t.control.run('viewer', () => t.send({ op: 'stopCast' }))
      }
      if (t.control.owner === 'mac') {
        // Ownership can only return through the browser UI. Never claim a user Space.
        await t.send({ op: 'status' })
        await handback(t, 'mac')
      } else if (
        t.control.owner === 'agent' &&
        !t.runs.size &&
        now - Math.max(t.last, t.viewing) >= t.prefs.idleMinutes * 60000
      )
        await t.close('agent')
      else if (now - t.viewing > 2500) await t.send({ op: 'status' })
    }),
  )
}
const timer = setInterval(() => {
  void reapBrowserTasks()
}, 4000)
timer.unref()
export async function shutdownBrowser() {
  clearInterval(timer)
  await Promise.allSettled(
    [...tasks.values()].map(async (t) => {
      try {
        if (t.control.owner === 'agent') await t.close('agent')
      } finally {
        t.drop()
      }
    }),
  )
}
