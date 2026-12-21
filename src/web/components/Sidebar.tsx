import { useEffect, useMemo, useRef, useState } from 'react'
import type { Session } from '../../shared/protocol'
import { api } from '../api'
import { splitMainAndSideSessions, useStore, type ActiveSpace } from '../store'
import { getTheme, setThemePref, type Theme } from '../theme'
import { TelosCompanion, useCompanionMood } from './Companion'
import {
  IconAlert,
  IconChat,
  IconCheck,
  IconCompose,
  IconMoon,
  IconMore,
  IconResource,
  IconSettings,
  IconSpinner,
  IconSun,
  IconTask,
  IconTrash,
  IconX,
} from './Icons'

export function Sidebar() {
  const sessions = useStore((s) => s.sessions)
  const messages = useStore((s) => s.messages)
  const runs = useStore((s) => s.runs)
  const tasks = useStore((s) => s.tasks)
  const approvals = useStore((s) => s.approvals)
  const active = useStore((s) => s.activeSessionId)
  const activeSpace = useStore((s) => s.activeSpace)
  const assistantName = useStore((s) => s.assistantName)
  const setActive = useStore((s) => s.setActive)
  const setActiveSpace = useStore((s) => s.setActiveSpace)
  const setMobileDrawer = useStore((s) => s.setMobileDrawer)
  const notify = useStore((s) => s.notify)

  const [busy, setBusy] = useState(false)
  const [menuSessionId, setMenuSessionId] = useState<string | null>(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const [theme, setTheme] = useState<Theme>(() => getTheme())
  const menuRef = useRef<HTMLDivElement | null>(null)
  const { mood: companionMood } = useCompanionMood()

  const { mainSession, sideSessions } = useMemo(() => splitMainAndSideSessions(sessions), [sessions])

  const lastMessageMap = useMemo(() => {
    const map = new Map<string, string>()
    for (const m of Object.values(messages)) {
      if (!m.text.trim()) continue
      const prev = map.get(m.sessionId)
      if (!prev || m.seq >= 0) {
        map.set(m.sessionId, m.text.replace(/\s+/g, ' ').trim().slice(0, 42))
      }
    }
    return map
  }, [messages])

  const sessionStatus = useMemo(() => {
    const out = new Map<string, 'needs' | 'running'>()
    for (const r of Object.values(runs)) {
      if (r.agent === 'dispatcher' && r.status === 'running') {
        out.set(r.sessionId, 'running')
      }
    }
    for (const a of Object.values(approvals)) {
      if (a.status === 'pending') {
        out.set(a.sessionId, 'needs')
      }
    }
    return out
  }, [runs, approvals])

  const orderedSides = useMemo(() => {
    const rank = (s: Session) => {
      const st = sessionStatus.get(s.id)
      if (st === 'needs') return 0
      if (st === 'running') return 1
      return 2
    }
    return [...sideSessions].sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt)
  }, [sideSessions, sessionStatus])

  const goalBadgeCount = useMemo(() => {
    const pendingCount = Object.values(approvals).filter((a) => a.status === 'pending').length
    const runningCount = Object.values(tasks).filter((t) => t.phase === 'running' || t.phase === 'blocked').length
    return pendingCount + runningCount
  }, [approvals, tasks])

  useEffect(() => {
    if (!menuSessionId) return
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuSessionId(null)
        setConfirmDeleteId(null)
      }
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [menuSessionId])

  async function createSideSession() {
    if (busy) return
    setBusy(true)
    try {
      const session = await api<Session>('/api/sessions', {
        method: 'POST',
        body: JSON.stringify({ title: '新旁聊' }),
      })
      setActive(session.id)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '新建旁聊失败')
    } finally {
      setBusy(false)
    }
  }

  async function removeSession(id: string) {
    if (removing) return
    setRemoving(id)
    try {
      await api(`/api/sessions/${id}`, { method: 'DELETE' })
      setMenuSessionId(null)
      setConfirmDeleteId(null)
      notify('info', '已删除旁聊')
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '删除失败')
    } finally {
      setRemoving(null)
    }
  }

  function toggleTheme() {
    const next: Theme = theme === 'dark' ? 'light' : 'dark'
    setThemePref(next)
    setTheme(next)
  }

  const desktopTabs: Array<{ id: ActiveSpace; match: ActiveSpace[]; label: string; icon: typeof IconChat; badge?: number }> = [
    { id: 'chat', match: ['chat'], label: '对话', icon: IconChat },
    { id: 'goals', match: ['goals', 'automations'], label: '目标', icon: IconTask, badge: goalBadgeCount || undefined },
    { id: 'capabilities', match: ['capabilities', 'memory'], label: '能力', icon: IconResource },
    { id: 'settings', match: ['settings'], label: '设置', icon: IconSettings },
  ]

  return (
    <aside className="sidebar drawer-panel" aria-label="对话列表与导航">
      <div className="drawer-head">
        <h2 className="drawer-title">对话</h2>
        <div className="drawer-head-actions">
          <button
            type="button"
            className="icon-btn"
            onClick={toggleTheme}
            title={theme === 'dark' ? '切换浅色外观' : '切换深色外观'}
            aria-label={theme === 'dark' ? '切换浅色外观' : '切换深色外观'}
          >
            {theme === 'dark' ? <IconSun size={19} /> : <IconMoon size={19} />}
          </button>
          <button
            type="button"
            className="icon-btn mobile-close-btn"
            onClick={() => setMobileDrawer('none')}
            aria-label="关闭对话列表"
          >
            <IconX size={20} />
          </button>
        </div>
      </div>

      {/* 桌面宽屏顶部快捷切换四个主空间；移动端由底部标签栏承担 */}
      <nav className="desktop-space-nav" aria-label="主导航">
        {desktopTabs.map((item) => {
          const Icon = item.icon
          const isOn = item.match.includes(activeSpace)
          return (
            <button
              key={item.id}
              type="button"
              className={`desktop-space-btn${isOn ? ' is-on' : ''}`}
              onClick={() => setActiveSpace(item.id)}
            >
              <Icon size={17} />
              <span>{item.label}</span>
              {item.badge ? <em className="desktop-space-badge">{item.badge}</em> : null}
            </button>
          )
        })}
      </nav>

      <div className={`drawer-body${orderedSides.length === 0 ? ' is-empty' : ''}`} ref={menuRef}>
        {mainSession && (
          <div className={`drow${active === mainSession.id && activeSpace === 'chat' ? ' is-current' : ''}`}>
            <button
              type="button"
              className="od-row drow-main"
              onClick={() => setActive(mainSession.id)}
              aria-current={active === mainSession.id && activeSpace === 'chat' ? 'true' : undefined}
            >
              <span className="row-lead">
                <TelosCompanion mood={companionMood} size={28} />
              </span>
              <span className="row-main">
                <span className="row-title is-strong od-truncate">主聊天</span>
                <span className="row-sub od-truncate">{lastMessageMap.get(mainSession.id) || '随时待命'}</span>
              </span>
            </button>
            <span className="drow-pad" aria-hidden="true">
              {active === mainSession.id && activeSpace === 'chat' ? <IconCheck size={17} /> : null}
            </span>
          </div>
        )}

        <h3 className="section-label">
          <span>旁聊</span>
          {orderedSides.length > 0 && <span className="section-count">{orderedSides.length}</span>}
        </h3>

        {orderedSides.length === 0 ? (
          <div className="drawer-empty">
            <div className="empty-sm">
              <span className="empty-ico">
                <IconCompose size={28} />
              </span>
              <p className="empty-title">还没有旁聊</p>
              <p className="empty-text">点右下角「新旁聊」，让{assistantName}单独开一段跟进，不打乱主聊天。</p>
            </div>
          </div>
        ) : (
          orderedSides.map((s) => {
            const st = sessionStatus.get(s.id)
            const isCurrent = active === s.id && activeSpace === 'chat'
            const isAlert = st === 'needs'
            const snippet = lastMessageMap.get(s.id) || '还没开始聊'
            const menuOpen = menuSessionId === s.id
            return (
              <div
                key={s.id}
                className={`drow${isCurrent ? ' is-current' : ''}${isAlert ? ' is-alert' : ''}`}
              >
                <button
                  type="button"
                  className="od-row drow-main"
                  onClick={() => setActive(s.id)}
                  aria-current={isCurrent ? 'true' : undefined}
                >
                  <span className="row-lead">
                    <IconCompose size={18} />
                  </span>
                  <span className="row-main">
                    <span className={`row-title${st ? ' is-strong' : ''} od-truncate`}>{s.title}</span>
                    <span className="row-sub od-truncate">
                      {st === 'needs' && (
                        <>
                          <IconAlert size={13} className="inline-state-ico" />
                          等你确认 ·{' '}
                        </>
                      )}
                      {st === 'running' && (
                        <>
                          <IconSpinner size={13} className="inline-state-ico spin" />
                          进行中 ·{' '}
                        </>
                      )}
                      {snippet}
                    </span>
                  </span>
                </button>
                <div className="drow-actions">
                  <button
                    type="button"
                    className="icon-btn drow-more"
                    aria-label={`操作旁聊 ${s.title}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      setConfirmDeleteId(null)
                      setMenuSessionId(menuOpen ? null : s.id)
                    }}
                  >
                    <IconMore size={18} />
                  </button>
                  {menuOpen && (
                    <div className="drow-popover" onClick={(e) => e.stopPropagation()}>
                      {confirmDeleteId === s.id ? (
                        <button
                          type="button"
                          className="drow-pop-item is-danger"
                          disabled={removing === s.id}
                          onClick={() => void removeSession(s.id)}
                        >
                          <IconTrash size={14} />
                          <span>{removing === s.id ? '删除中…' : '确认删除该旁聊'}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="drow-pop-item is-danger"
                          onClick={() => setConfirmDeleteId(s.id)}
                        >
                          <IconTrash size={14} />
                          <span>删除旁聊</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )
          })
        )}
      </div>

      {/* 底栏：左下角设置，右下角新旁聊（严格对齐设计稿） */}
      <div className="drawer-foot">
        <button
          type="button"
          className="drawer-foot-btn"
          onClick={() => setActiveSpace('settings')}
        >
          <IconSettings size={18} />
          <strong>设置</strong>
        </button>
        <button
          type="button"
          className="drawer-foot-btn is-accent"
          disabled={busy}
          onClick={() => void createSideSession()}
        >
          <IconCompose size={18} />
          <span>{busy ? '创建中…' : '新旁聊'}</span>
        </button>
      </div>
    </aside>
  )
}
