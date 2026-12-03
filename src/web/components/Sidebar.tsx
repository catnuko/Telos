import { useState } from 'react'
import type { Session } from '../../shared/protocol'
import { api, timeAgo } from '../api'
import { useStore } from '../store'
import { IconDeer, IconPlus } from './Icons'

export function Sidebar() {
  const sessions = useStore((s) => s.sessions)
  const active = useStore((s) => s.activeSessionId)
  const setActive = useStore((s) => s.setActive)
  const connected = useStore((s) => s.connected)
  const meta = useStore((s) => s.meta)
  const [busy, setBusy] = useState(false)

  async function createSession() {
    if (busy) return
    setBusy(true)
    try {
      const session = await api<Session>('/api/sessions', { method: 'POST', body: JSON.stringify({}) })
      setActive(session.id)
    } finally {
      setBusy(false)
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
          <button
            key={s.id}
            className={`session-item${s.id === active ? ' is-active' : ''}`}
            onClick={() => setActive(s.id)}
          >
            <span className="session-title">{s.title}</span>
            <span className="session-time">{timeAgo(s.updatedAt)}</span>
          </button>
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
