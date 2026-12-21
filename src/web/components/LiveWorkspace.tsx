import { useEffect, useMemo, useRef, useState } from 'react'
import type { LiveBrowserActionBody, LiveBrowserState, ToolCallRecord } from '../../shared/protocol'
import { api, clock } from '../api'
import { useStore } from '../store'
import { IconTerminal, IconX } from './Icons'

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
  const runs = useStore((s) => s.runs)
  const notify = useStore((s) => s.notify)

  const [urlInput, setUrlInput] = useState('')
  const [typeInput, setTypeInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [clickSpot, setClickSpot] = useState<{ x: number; y: number; id: number } | null>(null)
  const [pollTick, setPollTick] = useState(0)
  const canvasRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (browser?.url && browser.url !== 'about:blank') {
      setUrlInput(browser.url)
    }
  }, [browser?.url])

  useEffect(() => {
    if (!open) return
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

  const hasActiveRun = useMemo(
    () => Object.values(runs).some((r) => r.sessionId === sessionId && r.status === 'running'),
    [runs, sessionId],
  )

  useEffect(() => {
    if (!open || tab !== 'browser' || !browser?.active) return
    if (!browser.loading && browser.controlMode !== 'user' && !hasActiveRun) return
    const timer = window.setInterval(() => {
      setPollTick((n) => n + 1)
    }, 1500)
    return () => window.clearInterval(timer)
  }, [open, tab, browser?.active, browser?.loading, browser?.controlMode, hasActiveRun])

  const terminalLogs = useMemo<ToolCallRecord[]>(() => {
    return Object.values(tools)
      .filter((t) => (!sessionId || t.sessionId === sessionId) && LOCAL_TOOLS.has(t.name))
      .sort((a, b) => b.seq - a.seq)
      .slice(0, 30)
  }, [tools, sessionId])

  if (!open) return null

  const isUserControl = browser?.controlMode === 'user'
  const isBrowserActive = Boolean(browser?.active)
  const frameSrc = isBrowserActive
    ? `/api/live/browser/frame?seq=${browser?.frameSeq ?? 0}&t=${pollTick}${pollTick > 0 ? '&refresh=1' : ''}`
    : ''

  async function dispatchAction(body: LiveBrowserActionBody) {
    setBusy(true)
    try {
      const next = await api<LiveBrowserState>('/api/live/browser/action', {
        method: 'POST',
        body: JSON.stringify(body),
      })
      setLiveBrowser(next)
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
    if (!target) return
    await dispatchAction({ action: 'open', url: target })
  }

  async function handleCanvasClick(e: React.MouseEvent<HTMLDivElement>) {
    if (!isBrowserActive || busy) return
    if (!isUserControl) {
      notify('info', '请先点击右上角「接管操作」，即可直接点击与输入网页')
      return
    }
    const el = canvasRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const xRatio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    const yRatio = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height))
    setClickSpot({ x: xRatio * 100, y: yRatio * 100, id: Date.now() })
    await dispatchAction({ action: 'click', xRatio, yRatio })
  }

  async function handleSendText(submit: boolean) {
    if (!typeInput && !submit) return
    const text = typeInput
    setTypeInput('')
    await dispatchAction({ action: 'type', text, submit })
  }

  return (
    <div className="live-ws-mask" onClick={() => setOpen(false)}>
      <aside
        className="live-workspace live-workspace-modal"
        onClick={(e) => e.stopPropagation()}
        aria-label="本机实时浏览器与终端"
      >
        <div className="sheet-grip mobile-only-grip" aria-hidden="true" />
        <header className="live-ws-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              className="btn-ghost"
              style={{ padding: '4px 10px', borderRadius: 999, fontSize: 12 }}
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
                <span>实时浏览器</span>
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
          <button className="muse-circle-btn is-sm" onClick={() => setOpen(false)} title="关闭视窗" aria-label="关闭视窗">
            <IconX size={15} />
          </button>
        </header>

        {tab === 'browser' ? (
          <div className="live-browser-body">
            <div className={`live-control-bar${isUserControl ? ' is-user' : ''}`}>
              <div className="live-control-status">
                <strong>{isUserControl ? '🖐 你已接管浏览器' : '🤖 助手自动操作模式'}</strong>
                <span>
                  {isUserControl
                    ? '助手已暂停等待，你可直接点击下方网页、登录账号或过验证码，完成后点「交还给助手」'
                    : browser?.lastAction || '当助手调用浏览器时，操作画面会在这里实时同步，你可随时接管'}
                </span>
              </div>
              {isUserControl ? (
                <button
                  type="button"
                  className="btn-primary live-takeover-btn is-handback"
                  onClick={() => void dispatchAction({ action: 'handback' })}
                  disabled={busy}
                >
                  交还给助手
                </button>
              ) : (
                <button
                  type="button"
                  className="btn-ghost live-takeover-btn"
                  onClick={() => void dispatchAction({ action: 'takeover' })}
                  disabled={busy || !browser?.available}
                >
                  接管操作
                </button>
              )}
            </div>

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
                  title="前进"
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
                  ↻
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
                  placeholder="输入网址打开实时浏览器，例如 https://news.ycombinator.com"
                />
                <button type="submit" className="btn-ghost" disabled={busy || !urlInput.trim()}>
                  {busy && browser?.loading ? '加载中…' : '前往'}
                </button>
              </form>
              {isBrowserActive && (
                <button
                  type="button"
                  className="live-icon-btn"
                  onClick={() => void dispatchAction({ action: 'close' })}
                  disabled={busy}
                  title="关闭浏览器会话"
                >
                  ×
                </button>
              )}
            </div>

            <div
              ref={canvasRef}
              className={`live-canvas${isUserControl ? ' is-interactive' : ''}${browser?.loading ? ' is-loading' : ''}`}
              onClick={(e) => void handleCanvasClick(e)}
              onWheel={(e) => {
                if (!isBrowserActive || !isUserControl || busy) return
                e.preventDefault()
                void dispatchAction({ action: 'scroll', deltaY: e.deltaY })
              }}
            >
              {!browser?.available ? (
                <div className="live-empty">
                  <strong>未检测到 Chrome / Edge 浏览器</strong>
                  <p>在运行 Telos 的电脑上安装 Google Chrome 或 Microsoft Edge 后，即可开启可视化实时浏览与人工接管。</p>
                </div>
              ) : !isBrowserActive ? (
                <div className="live-empty">
                  <strong>实时浏览器待命中</strong>
                  <p>让助手帮你浏览动态网页，或在上方地址栏输入任意网址立即开启实时画面。</p>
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
                <>
                  <img
                    src={frameSrc}
                    alt={browser?.title || browser?.url || '实时浏览器画面'}
                    className="live-frame-img"
                    draggable={false}
                  />
                  {clickSpot && (
                    <span
                      key={clickSpot.id}
                      className="live-click-ripple"
                      style={{ left: `${clickSpot.x}%`, top: `${clickSpot.y}%` }}
                    />
                  )}
                  {browser?.loading && <div className="live-loading-bar" />}
                </>
              )}
            </div>

            {isBrowserActive && (
              <div className="live-foot-controls">
                <div className="live-page-meta">
                  <strong title={browser?.title || browser?.url}>{browser?.title || '无标题页面'}</strong>
                  <span className="mono">{browser?.url}</span>
                </div>
                {isUserControl && (
                  <div className="live-input-bar">
                    <input
                      value={typeInput}
                      onChange={(e) => setTypeInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                          e.preventDefault()
                          void handleSendText(true)
                        }
                      }}
                      placeholder="先点击网页输入框，再在此输入文字并回车…"
                    />
                    <button type="button" className="btn-ghost" onClick={() => void handleSendText(false)} disabled={busy || !typeInput}>
                      输入
                    </button>
                    <button type="button" className="btn-ghost" onClick={() => void dispatchAction({ action: 'key', key: 'Enter' })} disabled={busy}>
                      回车
                    </button>
                    <button type="button" className="btn-ghost" onClick={() => void dispatchAction({ action: 'key', key: 'Backspace' })} disabled={busy}>
                      退格
                    </button>
                    <button type="button" className="btn-ghost" onClick={() => void dispatchAction({ action: 'scroll', deltaY: -380 })} disabled={busy}>
                      ↑上滚
                    </button>
                    <button type="button" className="btn-ghost" onClick={() => void dispatchAction({ action: 'scroll', deltaY: 380 })} disabled={busy}>
                      ↓下滚
                    </button>
                  </div>
                )}
              </div>
            )}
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
