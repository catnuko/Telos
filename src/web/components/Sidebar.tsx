import { useEffect, useRef, useState } from 'react'
import type { BudgetPreset, Session } from '../../shared/protocol'
import { api, timeAgo } from '../api'
import { useStore } from '../store'
import { applyTheme, getTheme, type Theme } from '../theme'
import { IconDeer, IconMoon, IconPlus, IconSun, IconTrash, IconX } from './Icons'

const PRESET_LABEL: Record<BudgetPreset, string> = {
  saver: '省钱档',
  balanced: '均衡档',
  max: '全力档',
}

export function Sidebar() {
  const sessions = useStore((s) => s.sessions)
  const active = useStore((s) => s.activeSessionId)
  const setActive = useStore((s) => s.setActive)
  const connected = useStore((s) => s.connected)
  const meta = useStore((s) => s.meta)
  const settings = useStore((s) => s.settings)
  const viewMode = useStore((s) => s.viewMode)
  const openSettings = useStore((s) => s.openSettings)
  const setMobileDrawer = useStore((s) => s.setMobileDrawer)
  const notify = useStore((s) => s.notify)

  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState<string | null>(null)
  const confirmRef = useRef<string | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const [theme, setTheme] = useState<Theme>(() => getTheme())

  const isDev = viewMode === 'developer'
  const enabledModels = settings ? settings.models.filter((m) => m.enabled).length : 0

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
      notify('error', err instanceof Error ? err.message : '创建对话失败')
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

  const cardSubtitle = (() => {
    if (!meta) return '连接中…'
    if (isDev) return `${meta.provider} · ${meta.model}`
    if (!meta.ready) return '待连接模型 · 点击去设置'
    const preset = PRESET_LABEL[meta.budgetPreset ?? 'balanced']
    return enabledModels > 0 ? `${preset} · ${enabledModels} 个模型在线` : `${preset} · ${meta.model}`
  })()

  return (
    <aside className="sidebar">
      <div className="brand">
        <span className="brand-mark">
          <IconDeer size={20} />
        </span>
        <span className="brand-text">
          <strong>Telos</strong>
          <em>{isDev ? 'agent harness' : '个人 AI 助手'}</em>
        </span>
        <button
          className="theme-toggle"
          onClick={toggleTheme}
          title={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
          aria-label={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
        >
          {theme === 'dark' ? <IconSun size={15} /> : <IconMoon size={15} />}
        </button>
        <button
          className="mobile-close-btn"
          onClick={() => setMobileDrawer('none')}
          title="关闭对话列表"
          aria-label="关闭对话列表"
        >
          <IconX size={15} />
        </button>
      </div>

      <button className="new-session" onClick={createSession} disabled={busy}>
        <IconPlus size={15} />
        {isDev ? '新建会话' : '开启新对话'}
      </button>

      <div className="side-label">
        <span>{isDev ? '会话' : '最近对话'}</span>
        <span className="side-count">{sessions.length}</span>
      </div>

      <div className="session-list">
        {sessions.length === 0 && <p className="side-empty">还没有对话。点上方按钮开始交代第一件事。</p>}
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
              title={confirming === s.id ? '再点一次确认删除' : '删除对话'}
              aria-label={confirming === s.id ? '再点一次确认删除' : '删除对话'}
              onClick={(e) => {
                e.stopPropagation()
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

      <button className="daemon-card daemon-card-btn" onClick={() => openSettings('models')} title="打开模型与预算设置">
        <span className={`dot ${connected ? (meta?.ready ? 'dot-on' : 'dot-warn') : 'dot-off'}`} />
        <div className="daemon-meta">
          <strong>{connected ? (isDev ? 'daemon 在线' : meta?.ready ? '助手在线' : '待连接模型') : '服务已断开'}</strong>
          <span>{cardSubtitle}</span>
        </div>
      </button>
    </aside>
  )
}
