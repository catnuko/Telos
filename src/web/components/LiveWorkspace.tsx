import { useEffect, useMemo, useRef, useState } from 'react'
import type { LiveBrowserActionBody, LiveBrowserState, ToolCallRecord } from '../../shared/protocol'
import { api, clock } from '../api'
import { useStore } from '../store'
import { IconHand, IconRefresh, IconTerminal, IconX } from './Icons'

const LOCAL_TOOLS = new Set(['bash', 'shell_exec', 'fs_write', 'fs_read', 'fs_list'])

export function LiveWorkspace() {
  const open = useStore((s) => s.liveWorkspaceOpen)
  const tab = useStore((s) => s.liveWorkspaceTab)
  const setTab = useStore((s) => s.setLiveWorkspaceTab)
  const setOpen = useStore((s) => s.setLiveWorkspaceOpen)
  const openAssistantSheet = useStore((s) => s.openAssistantSheet)
  const browser = useStore((s) => s.liveBrowser)
  const setLiveBrowser = useStore((s) => s.setLiveBrowser)
  const sessionId = useStore((s) => s.activeSessionId)
  const tools = useStore((s) => s.tools)
  const notify = useStore((s) => s.notify)

  const [urlInput, setUrlInput] = useState('')
  const [typeInput, setTypeInput] = useState('')
  const [smartFieldInput, setSmartFieldInput] = useState('')
  const [zoom, setZoom] = useState(1)
  const [busy, setBusy] = useState(false)
  const [clickSpot, setClickSpot] = useState<{ x: number; y: number; id: number } | null>(null)
  const [frame, setFrame] = useState<{ id: string; src: string }>()
  const canvasRef = useRef<HTMLDivElement>(null)
  const smartInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (browser?.url && browser.url !== 'about:blank') {
      setUrlInput(browser.url)
    }
  }, [browser?.url])

  // Sync focused remote web input value & auto-focus smart bar just like iOS LiveBrowserSheet
  useEffect(() => {
    const fi = browser?.focusedInput
    if (!fi || browser?.controlMode !== 'user') return
    if (fi.inputType !== 'password' && typeof fi.value === 'string') {
      setSmartFieldInput(fi.value)
    } else {
      setSmartFieldInput('')
    }
    window.requestAnimationFrame(() => smartInputRef.current?.focus())
  }, [browser?.focusedInput, browser?.controlMode])

  useEffect(() => {
    if (!open) {
      setZoom(1)
      return
    }
    void api<LiveBrowserState>('/api/live/browser')
      .then(setLiveBrowser)
      .catch(() => undefined)
  }, [open, setLiveBrowser])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, setOpen])

  useEffect(() => {
    const id = browser?.taskId
    setFrame(undefined)
    setTypeInput('')
    if (!open || tab !== 'browser' || !id || browser?.macControl) return
    let url = '',
      seq = -1,
      lastChange = -Infinity,
      timer = 0
    const abort = new AbortController()
    async function poll() {
      try {
        if (!document.hidden) {
          const res = await fetch('/api/live/browser/frame?taskId=' + id + '&clientSeq=' + seq, {
            signal: abort.signal,
            cache: 'no-store',
          })
          if (res.status === 200) {
            const blob = await res.blob()
            if (abort.signal.aborted) return
            URL.revokeObjectURL(url)
            url = URL.createObjectURL(blob)
            seq = Number(res.headers.get('X-Telos-Frame-Seq'))
            lastChange = performance.now()
            setFrame({ id: id!, src: url })
          }
        }
      } catch {
        // ignore transient poll failures
      } finally {
        const moving = performance.now() - lastChange < 900
        const delay = browser?.controlMode === 'user' ? (moving ? 120 : 280) : moving ? 180 : 520
        if (!abort.signal.aborted) timer = window.setTimeout(poll, delay)
      }
    }
    void poll()
    return () => {
      abort.abort()
      clearTimeout(timer)
      URL.revokeObjectURL(url)
    }
  }, [open, tab, browser?.taskId, browser?.macControl, browser?.controlMode])

  const terminalLogs = useMemo<ToolCallRecord[]>(() => {
    return Object.values(tools)
      .filter((t) => (!sessionId || t.sessionId === sessionId) && LOCAL_TOOLS.has(t.name))
      .sort((a, b) => b.seq - a.seq)
      .slice(0, 30)
  }, [tools, sessionId])

  if (!open) return null

  const isUserControl = browser?.controlMode === 'user' && !browser.macControl
  const isBrowserActive = Boolean(browser?.active)
  const focusedInput = isUserControl ? (browser?.focusedInput ?? null) : null
  const frameSrc =
    frame && frame.id === browser?.taskId && !browser.macControl && !browser.error ? frame.src : undefined

  async function dispatchAction(body: LiveBrowserActionBody) {
    setBusy(true)
    try {
      const next = await api<LiveBrowserState>('/api/live/browser/action', {
        method: 'POST',
        body: JSON.stringify({ ...body, taskId: browser?.taskId }),
      })
      setLiveBrowser(next)
      if (body.action === 'handback') {
        notify('info', '已交还给助手，正在自动继续处理…')
      }
      return next
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '浏览器操作失败')
      return null
    } finally {
      setBusy(false)
    }
  }

  async function handleOpenUrl() {
    const target = urlInput.trim()
    if (!target || !browser?.available || browser.macControl) return
    await dispatchAction({ action: 'open', url: target })
  }

  async function handleCanvasClick(e: React.MouseEvent<HTMLDivElement>) {
    if (!isBrowserActive || busy || !frameSrc) return
    if (!isUserControl) {
      notify('info', '当前为只读观察模式，请点下方「接管操作」')
      return
    }
    const imgEl = canvasRef.current?.querySelector('.live-frame-img') as HTMLElement | null
    const targetEl = imgEl ?? canvasRef.current
    if (!targetEl) return
    const rect = targetEl.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const xRatio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    const yRatio = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height))
    setClickSpot({ x: xRatio * 100, y: yRatio * 100, id: Date.now() })
    await dispatchAction({ action: 'click', xRatio, yRatio })
  }

  async function handleFillFocusedInput(submit: boolean) {
    await dispatchAction({ action: 'fill_active', text: smartFieldInput, submit })
    if (submit) setSmartFieldInput('')
  }

  async function handleSendText(submit: boolean) {
    if (!typeInput && !submit) return
    const text = typeInput
    setTypeInput('')
    await dispatchAction({ action: 'type', text, submit })
  }

  function stepZoom(delta: number) {
    setZoom((prev) => Math.min(4, Math.max(1, Number((prev + delta).toFixed(2)))))
  }

  const focusedHint = focusedInput
    ? focusedInput.label || focusedInput.placeholder || (focusedInput.inputType === 'password' ? '密码' : focusedInput.inputType === 'otp' ? '验证码' : '网页输入框')
    : ''

  return (
    <div className="live-ws-mask" onClick={() => setOpen(false)}>
      <aside
        className="live-workspace live-workspace-modal ios-live-browser-sheet"
        onClick={(e) => e.stopPropagation()}
        aria-label="实时浏览器视窗与终端"
      >
        <div className="sheet-grip mobile-only-grip" aria-hidden="true" />
        <header className="live-ws-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              className="btn-ghost"
              style={{ padding: '5px 11px', borderRadius: 999, fontSize: 12.5 }}
              onClick={() => {
                setOpen(false)
                openAssistantSheet('browser')
              }}
            >
              ← 助手主页
            </button>
            <div className="live-ws-tabs" role="tablist">
              <button
                role="tab"
                aria-selected={tab === 'browser'}
                className={`live-ws-tab${tab === 'browser' ? ' is-on' : ''}`}
                onClick={() => setTab('browser')}
              >
                <span className={`live-ws-dot${isBrowserActive ? (isUserControl ? ' is-user' : ' is-on') : ''}`} />
                <span>{browser?.title && tab === 'browser' ? browser.title.slice(0, 22) : '实时浏览器视窗'}</span>
              </button>
              <button
                role="tab"
                aria-selected={tab === 'terminal'}
                className={`live-ws-tab${tab === 'terminal' ? ' is-on' : ''}`}
                onClick={() => setTab('terminal')}
              >
                <IconTerminal size={13} />
                <span>本机命令</span>
                {terminalLogs.length > 0 && <em>{terminalLogs.length}</em>}
              </button>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {(browser?.tasks?.length ?? 0) > 1 && tab === 'browser' && (
              <select
                className="od-select is-compact"
                value={browser?.taskId}
                onChange={(e) =>
                  void api<LiveBrowserState>('/api/live/browser/select', {
                    method: 'POST',
                    body: JSON.stringify({ id: e.target.value }),
                  })
                    .then(setLiveBrowser)
                    .catch(() => notify('error', '切换任务失败'))
                }
              >
                {browser?.tasks?.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title} · {t.id.slice(0, 6)}
                  </option>
                ))}
              </select>
            )}
            <button
              className="glass-circle-btn is-34"
              onClick={() => setOpen(false)}
              title="收起视窗"
              aria-label="收起视窗"
            >
              <IconX size={16} />
            </button>
          </div>
        </header>

        {tab === 'browser' ? (
          <div className="live-browser-body">
            {browser?.macControl && (
              <div className="live-alert-banner">主机正在操作，请在主机浏览器中交还</div>
            )}
            {browser?.needsVerification && (
              <div className="live-alert-banner is-warn">网站需要登录或验证，请接管当前任务</div>
            )}
            {browser?.error && (
              <div className="live-alert-banner is-error" role="alert">
                {browser.error}
              </div>
            )}

            {/* 地址栏 */}
            <div className="live-nav-bar">
              <div className="live-nav-btns">
                <button
                  type="button"
                  className="live-icon-btn"
                  onClick={() => void dispatchAction({ action: 'back' })}
                  disabled={!isBrowserActive || busy}
                  title="后退"
                >
                  ←
                </button>
                <button
                  type="button"
                  className="live-icon-btn"
                  onClick={() => void dispatchAction({ action: 'forward' })}
                  disabled={!isBrowserActive || busy}
                  title="前进一页"
                >
                  →
                </button>
                <button
                  type="button"
                  className="live-icon-btn"
                  onClick={() => void dispatchAction({ action: 'reload' })}
                  disabled={!isBrowserActive || busy}
                  title="刷新页面"
                >
                  <IconRefresh size={14} />
                </button>
              </div>
              <form
                className="live-url-form"
                onSubmit={(e) => {
                  e.preventDefault()
                  void handleOpenUrl()
                }}
              >
                <input
                  className="mono"
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                  placeholder="输入网址打开页面…"
                />
                <button
                  type="submit"
                  className="btn-ghost"
                  disabled={busy || !browser?.available || !!browser.macControl || !urlInput.trim()}
                >
                  {busy && browser?.loading ? '加载中…' : '前往'}
                </button>
              </form>
              {isBrowserActive && (
                <button
                  type="button"
                  className="live-icon-btn is-danger-hover"
                  onClick={() => void dispatchAction({ action: 'close' })}
                  disabled={busy}
                  title="结束当前浏览器任务"
                >
                  ×
                </button>
              )}
            </div>

            {/* 状态指示条（1:1 对齐 iOS Status Strip） */}
            <div className={`ios-browser-status-strip${isUserControl ? ' is-takeover' : ''}`}>
              <span className={`status-strip-dot ${!isBrowserActive ? 'is-idle' : isUserControl ? 'is-orange' : 'is-green'}`} />
              <span className="status-strip-text">
                {!isBrowserActive
                  ? '浏览器待命'
                  : isUserControl
                    ? '已接管 · 点击网页输入框即可直接填写账号、密码或验证码'
                    : '只读观察中 · 点击下方「接管操作」即可登录或操作页面'}
              </span>
              {browser?.lastAction && <span className="status-strip-action od-truncate">{browser.lastAction}</span>}
            </div>

            {/* 交互画布 + 缩放胶囊 */}
            <div
              ref={canvasRef}
              className={`live-canvas${isUserControl ? ' is-interactive is-takeover-frame' : ''}${browser?.loading ? ' is-loading' : ''}`}
              onClick={(e) => void handleCanvasClick(e)}
              onWheel={(e) => {
                if (!isBrowserActive || !isUserControl || busy) return
                e.preventDefault()
                void dispatchAction({ action: 'scroll', deltaY: e.deltaY })
              }}
            >
              {!browser?.available ? (
                <div className="live-empty">
                  <strong>当前主机的实时浏览器不可用</strong>
                  <p>请在「设置 → 浏览器」中切换内置浏览器或 Ego Lite。</p>
                </div>
              ) : !isBrowserActive ? (
                <div className="live-empty">
                  <strong>实时浏览器待命中</strong>
                  <p>让助手帮你访问网页，或在上方地址栏输入网址立即开启画面。</p>
                  <div className="live-quick-links">
                    {[
                      { label: 'GitHub Trending', url: 'https://github.com/trending' },
                      { label: 'Hacker News', url: 'https://news.ycombinator.com' },
                      { label: 'Example', url: 'https://example.com' },
                    ].map((q) => (
                      <button
                        key={q.url}
                        type="button"
                        className="chip"
                        onClick={(e) => {
                          e.stopPropagation()
                          setUrlInput(q.url)
                          void dispatchAction({ action: 'open', url: q.url })
                        }}
                      >
                        打开 {q.label}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div
                  className="live-zoom-inner"
                  style={{
                    transform: `scale(${zoom})`,
                    transformOrigin: 'center center',
                  }}
                >
                  {frameSrc && (
                    <img
                      src={frameSrc}
                      alt={browser?.title || browser?.url || '实时浏览器画面'}
                      className="live-frame-img"
                      draggable={false}
                    />
                  )}
                  {clickSpot && (
                    <span
                      key={clickSpot.id}
                      className="live-click-ripple"
                      style={{ left: `${clickSpot.x}%`, top: `${clickSpot.y}%` }}
                    />
                  )}
                </div>
              )}

              {browser?.loading && <div className="live-loading-bar" />}

              {isBrowserActive && frameSrc && (
                <div className="browser-zoom-pill" onClick={(e) => e.stopPropagation()}>
                  <button type="button" onClick={() => stepZoom(-0.25)} disabled={zoom <= 1}>
                    −
                  </button>
                  <button type="button" className="mono" onClick={() => setZoom(1)}>
                    {Math.round(zoom * 100)}%
                  </button>
                  <button type="button" onClick={() => stepZoom(0.25)} disabled={zoom >= 4}>
                    +
                  </button>
                </div>
              )}
            </div>

            {/* 智能远程网页输入框（检测到 focusedInput 自动高亮弹出） */}
            {focusedInput && (
              <div className="smart-web-input-bar">
                <span className="smart-input-badge">正在输入：{focusedHint}</span>
                <input
                  ref={smartInputRef}
                  type={focusedInput.inputType === 'password' ? 'password' : 'text'}
                  inputMode={focusedInput.inputType === 'otp' || focusedInput.inputType === 'number' ? 'numeric' : undefined}
                  autoComplete={focusedInput.inputType === 'otp' ? 'one-time-code' : undefined}
                  value={smartFieldInput}
                  onChange={(e) => setSmartFieldInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      void handleFillFocusedInput(true)
                    }
                  }}
                  placeholder={focusedInput.placeholder || `填入${focusedHint}…`}
                  className="od-input"
                />
                <button
                  type="button"
                  className="btn-secondary is-compact"
                  disabled={busy}
                  onClick={() => void handleFillFocusedInput(false)}
                >
                  填入
                </button>
                <button
                  type="button"
                  className="btn-primary is-compact"
                  disabled={busy}
                  onClick={() => void handleFillFocusedInput(true)}
                >
                  提交
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  disabled={busy}
                  onClick={() => void dispatchAction({ action: 'blur_active' })}
                  title="收起输入框"
                >
                  <IconX size={15} />
                </button>
              </div>
            )}

            {/* 底部控制栏（1:1 对齐 iOS Bottom Control Bar：左「接管操作/交还给助手」，右上下滚动与通用键盘输入） */}
            <div className="ios-browser-bottom-bar">
              {isUserControl ? (
                <button
                  type="button"
                  className="btn-primary live-takeover-btn is-handback"
                  onClick={() => void dispatchAction({ action: 'handback' })}
                  disabled={busy}
                >
                  <IconHand size={15} />
                  <span>交还给助手</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="btn-primary live-takeover-btn"
                  onClick={() => void dispatchAction({ action: 'takeover' })}
                  disabled={busy || !browser?.available || !!browser?.macControl}
                >
                  <IconHand size={15} />
                  <span>接管操作</span>
                </button>
              )}

              {isBrowserActive && isUserControl && !focusedInput && (
                <div className="live-inline-keybar">
                  <input
                    value={typeInput}
                    onChange={(e) => setTypeInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        e.preventDefault()
                        void handleSendText(true)
                      }
                    }}
                    placeholder="向网页直接键入文字并回车…"
                  />
                  <button
                    type="button"
                    className="btn-ghost"
                    onClick={() => void handleSendText(false)}
                    disabled={busy || !typeInput}
                  >
                    键入
                  </button>
                  <button
                    type="button"
                    className="btn-ghost"
                    onClick={() => void dispatchAction({ action: 'key', key: 'Enter' })}
                    disabled={busy}
                  >
                    回车
                  </button>
                </div>
              )}

              <span className="composer-spacer" />

              {isBrowserActive && (
                <div className="browser-scroll-cluster">
                  <button
                    type="button"
                    className="glass-circle-btn is-36"
                    disabled={busy || !isUserControl}
                    onClick={() => void dispatchAction({ action: 'scroll', deltaY: -400 })}
                    title="向上滚动"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="glass-circle-btn is-36"
                    disabled={busy || !isUserControl}
                    onClick={() => void dispatchAction({ action: 'scroll', deltaY: 400 })}
                    title="向下滚动"
                  >
                    ↓
                  </button>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="live-terminal-body">
            {terminalLogs.length === 0 ? (
              <div className="live-empty">
                <strong>暂无本机命令与文件操作</strong>
                <p>当助手在工作区内执行终端命令、读写文件时，完整的命令与实时输出会展示在这里。</p>
              </div>
            ) : (
              <div className="live-term-list">
                {terminalLogs.map((item) => {
                  const args = (item.args ?? {}) as Record<string, unknown>
                  const cmd = String(args.command ?? args.path ?? item.name)
                  return (
                    <div key={item.callId} className={`live-term-card status-${item.status}`}>
                      <div className="live-term-head">
                        <span className={`tool-dot tool-dot-${item.status}`} />
                        <code className="mono">$ {cmd}</code>
                        <span className="live-term-time">{clock(item.startedAt)}</span>
                      </div>
                      {(item.result || item.error) && (
                        <pre className="live-term-out">{(item.error ?? item.result ?? '').slice(0, 2400)}</pre>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}
      </aside>
    </div>
  )
}
