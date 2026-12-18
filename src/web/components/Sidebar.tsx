import { useEffect, useMemo, useRef, useState } from 'react'
import type { BudgetPreset, Session } from '../../shared/protocol'
import { api, timeAgo } from '../api'
import { useStore, type ActiveSpace } from '../store'
import { applyTheme, getTheme, type Theme } from '../theme'
import {
  IconChat,
  IconClock,
  IconMoon,
  IconPlus,
  IconResource,
  IconSettings,
  IconSpark,
  IconSun,
  IconTask,
  IconTrash,
  IconX,
  TelosOrb,
} from './Icons'

const PRESET_LABEL: Record<BudgetPreset, string> = {
  saver: '省钱档',
  balanced: '均衡档',
  max: '全力档',
}

export function Sidebar() {
  const sessions = useStore((s) => s.sessions)
  const active = useStore((s) => s.activeSessionId)
  const activeSpace = useStore((s) => s.activeSpace)
  const setActive = useStore((s) => s.setActive)
  const setActiveSpace = useStore((s) => s.setActiveSpace)
  const connected = useStore((s) => s.connected)
  const meta = useStore((s) => s.meta)
  const settings = useStore((s) => s.settings)
  const tasks = useStore((s) => s.tasks)
  const approvals = useStore((s) => s.approvals)
  const resources = useStore((s) => s.resources)
  const schedules = useStore((s) => s.schedules)
  const viewMode = useStore((s) => s.viewMode)
  const toggleViewMode = useStore((s) => s.toggleViewMode)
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

  const pendingApprovals = useMemo(
    () => Object.values(approvals).filter((a) => a.status === 'pending').length,
    [approvals],
  )
  const openTasks = useMemo(
    () => Object.values(tasks).filter((t) => t.phase === 'running' || t.phase === 'blocked' || t.phase === 'pending').length,
    [tasks],
  )
  const activeSchedules = useMemo(
    () => Object.values(schedules).filter((sc) => sc.enabled).length,
    [schedules],
  )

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
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', next === 'light' ? '#f4f8fc' : '#0f151e')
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

  const spaces: Array<{
    id: ActiveSpace
    label: string
    icon: typeof IconChat
    badge?: number
    urgent?: boolean
  }> = [
    { id: 'chat', label: '对话', icon: IconChat },
    {
      id: 'goals',
      label: isDev ? '任务库' : '目标与事务',
      icon: IconTask,
      badge: pendingApprovals > 0 ? pendingApprovals : openTasks || undefined,
      urgent: pendingApprovals > 0,
    },
    {
      id: 'automations',
      label: '后台定时',
      icon: IconClock,
      badge: activeSchedules || undefined,
    },
    {
      id: 'capabilities',
      label: isDev ? '资源库' : '能力与连接',
      icon: IconResource,
      badge: Object.keys(resources).length || undefined,
    },
    { id: 'memory', label: '记忆', icon: IconSpark },
  ]

  const cardSubtitle = (() => {
    if (!meta) return '连接中…'
    if (isDev) return `${meta.provider} · ${meta.model}`
    if (!meta.ready) return '待连接模型 · 点击配置'
    const preset = PRESET_LABEL[meta.budgetPreset ?? 'balanced']
    return enabledModels > 0 ? `${preset} · ${enabledModels} 个模型在线` : `${preset} · ${meta.model}`
  })()

  return (
    <aside className="sidebar">
      <div className="brand">
        <span className="brand-orb">
          <TelosOrb size={36} />
        </span>
        <span className="brand-text">
          <strong>Telos</strong>
          <em>{connected ? (meta?.ready ? '个人 AI 代理' : '等待接入大脑') : '重连中…'}</em>
        </span>
        <button
          className="theme-toggle"
          onClick={toggleTheme}
          title={theme === 'dark' ? '切换到晴空雾蓝浅色主题' : '切换到深海雾蓝暗色主题'}
          aria-label={theme === 'dark' ? '切换到晴空雾蓝浅色主题' : '切换到深海雾蓝暗色主题'}
        >
          {theme === 'dark' ? <IconSun size={15} /> : <IconMoon size={15} />}
        </button>
        <button
          className="mobile-close-btn"
          onClick={() => setMobileDrawer('none')}
          title="关闭导航"
          aria-label="关闭导航"
        >
          <IconX size={15} />
        </button>
      </div>

      <nav className="space-nav" aria-label="工作空间">
        {spaces.map((sp) => {
          const Icon = sp.icon
          const on = activeSpace === sp.id
          return (
            <button
              key={sp.id}
              className={`space-item${on ? ' is-on' : ''}`}
              onClick={() => setActiveSpace(sp.id)}
            >
              <Icon size={15} />
              <span className="space-label">{sp.label}</span>
              {sp.badge !== undefined && (
                <em className={`space-badge${sp.urgent ? ' is-urgent' : ''}`}>{sp.badge}</em>
              )}
            </button>
          )
        })}
      </nav>

      <div className="side-divider" />

      <div className="side-head-row">
        <span className="side-label-text">{isDev ? '会话列表' : '对话线程'}</span>
        <button className="new-session-mini" onClick={createSession} disabled={busy} title="开启新对话">
          <IconPlus size={13} />
          新对话
        </button>
      </div>

      <div className="session-list">
        {sessions.length === 0 && <p className="side-empty">还没有对话，点右上角开始。</p>}
        {sessions.map((s) => (
          <div
            key={s.id}
            role="button"
            tabIndex={0}
            className={`session-item${s.id === active && activeSpace === 'chat' ? ' is-active' : ''}`}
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

      <div className="side-footer">
        <button className="daemon-card daemon-card-btn" onClick={() => openSettings('models')} title="打开设置（⌘,）">
          <span className={`dot ${connected ? (meta?.ready ? 'dot-on' : 'dot-warn') : 'dot-off'}`} />
          <div className="daemon-meta">
            <strong>{connected ? (meta?.ready ? '本机运行中' : '连接模型') : '服务已断开'}</strong>
            <span>{cardSubtitle}</span>
          </div>
          <IconSettings size={14} className="daemon-gear" />
        </button>
        <div className="side-foot-links">
          <button className="side-foot-pill" onClick={() => openSettings('workspace')}>
            手机扫码 / 局域网
          </button>
          <button
            className={`side-foot-pill${isDev ? ' is-dev' : ''}`}
            onClick={toggleViewMode}
            title="切换普通助手视图与开发者视图"
          >
            {isDev ? '开发者视图' : '助手视图'}
          </button>
        </div>
      </div>
    </aside>
  )
}
