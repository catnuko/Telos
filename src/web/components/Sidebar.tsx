import { useEffect, useRef, useState } from 'react'
import type { Session } from '../../shared/protocol'
import { api, timeAgo } from '../api'
import { useStore } from '../store'
import { applyTheme, getTheme, type Theme } from '../theme'
import { IconDeer, IconMoon, IconPlus, IconSun, IconTrash } from './Icons'

export function Sidebar() {
  const sessions = useStore((s) => s.sessions)
  const active = useStore((s) => s.activeSessionId)
  const setActive = useStore((s) => s.setActive)
  const connected = useStore((s) => s.connected)
  const meta = useStore((s) => s.meta)
  const notify = useStore((s) => s.notify)
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState<string | null>(null)
  const confirmRef = useRef<string | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const [theme, setTheme] = useState<Theme>(() => getTheme())

  // 确认态靠两条退出路径兜住：点到别处、按 Esc。删除按钮自己的 mousedown 不算“别处”
  useEffect(() => {
    if (!confirming) return
    function clear() {
      confirmRef.current = null
      setConfirming(null)
    }
    function onDown(e: MouseEvent) {
      const target = e.target as HTMLElement | null
      if (target?.closest?.('.session-del')) return
      clear()
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') clear()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [confirming])

  async function createSession() {
    if (busy) return
    setBusy(true)
    try {
      const session = await api<Session>('/api/sessions', { method: 'POST', body: JSON.stringify({}) })
      setActive(session.id)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '创建会话失败')
    } finally {
      setBusy(false)
    }
  }

  function toggleTheme() {
    const next: Theme = theme === 'dark' ? 'light' : 'dark'
    applyTheme(next)
    setTheme(next)
  }

  async function removeSession(id: string) {
    if (removing) return
    setRemoving(id)
    try {
      await api(`/api/sessions/${id}`, { method: 'DELETE' })
      setConfirming(null)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '删除失败')
    } finally {
      setRemoving(null)
    }
  }

  return (
    <aside className="sidebar">
      <div className="brand">
        <span className="brand-mark">
          <IconDeer size={20} />
        </span>
        <span className="brand-text">
          <strong>Telos</strong>
          <em>agent harness</em>
        </span>
        <button
          className="theme-toggle"
          onClick={toggleTheme}
          title={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
          aria-label={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
        >
          {theme === 'dark' ? <IconSun size={15} /> : <IconMoon size={15} />}
        </button>
      </div>

      <button className="new-session" onClick={createSession} disabled={busy}>
        <IconPlus size={15} />
        新建会话
      </button>

      <div className="side-label">
        <span>会话</span>
        <span className="side-count">{sessions.length}</span>
      </div>

      <div className="session-list">
        {sessions.length === 0 && <p className="side-empty">还没有会话。新建一个，说清楚你要做什么。</p>}
        {sessions.map((s) => (
          <div
            key={s.id}
            role="button"
            tabIndex={0}
            className={`session-item${s.id === active ? ' is-active' : ''}`}
            onClick={() => setActive(s.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                setActive(s.id)
              }
            }}
          >
            <span className="session-title">{s.title}</span>
            <span className="session-time">{timeAgo(s.updatedAt)}</span>
            <button
              className={`session-del${confirming === s.id ? ' is-confirming' : ''}`}
              disabled={removing === s.id}
              title={confirming === s.id ? '再点一次确认删除' : '删除会话'}
              aria-label={confirming === s.id ? '再点一次确认删除' : '删除会话'}
              onClick={(e) => {
                e.stopPropagation()
                // 用 ref 判一次，避免快速连点两下时读到同一次渲染的旧 state
                if (confirmRef.current === s.id) {
                  confirmRef.current = null
                  setConfirming(null)
                  void removeSession(s.id)
                } else {
                  confirmRef.current = s.id
                  setConfirming(s.id)
                }
              }}
            >
              {confirming === s.id ? <span className="session-del-text">确认</span> : <IconTrash size={13} />}
            </button>
          </div>
        ))}
      </div>

      <div className="daemon-card">
        <span className={`dot ${connected ? 'dot-on' : 'dot-off'}`} />
        <div className="daemon-meta">
          <strong>{connected ? 'daemon 在线' : 'daemon 断开'}</strong>
          <span>{meta ? `${meta.provider} · ${meta.model}` : '连接中…'}</span>
        </div>
      </div>
    </aside>
  )
}
