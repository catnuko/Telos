import { useEffect, useMemo, useRef, useState } from 'react'
import type { Session } from '../../shared/protocol'
import { api } from '../api'
import { splitMainAndSideSessions, useStore, type ActiveSpace } from '../store'
import { getTheme, getThemePref, setThemePref, type Theme } from '../theme'
import {
  IconAffair,
  IconChat,
  IconCompose,
  IconGear,
  IconMoon,
  IconMore,
  IconSearch,
  IconSidebar,
  IconSpaces,
  IconSpinner,
  IconSun,
  IconTrash,
  IconX,
} from './Icons'

export function Sidebar() {
  const sessions = useStore((s) => s.sessions)
  const messages = useStore((s) => s.messages)
  const runs = useStore((s) => s.runs)
  const tasks = useStore((s) => s.tasks)
  const approvals = useStore((s) => s.approvals)
  const unreadBySession = useStore((s) => s.unreadBySession)
  const active = useStore((s) => s.activeSessionId)
  const activeSpace = useStore((s) => s.activeSpace)
  const assistantName = useStore((s) => s.assistantName)
  const setActive = useStore((s) => s.setActive)
  const setActiveSpace = useStore((s) => s.setActiveSpace)
  const setMobileDrawer = useStore((s) => s.setMobileDrawer)
  const toggleSidebarCollapsed = useStore((s) => s.toggleSidebarCollapsed)
  const notify = useStore((s) => s.notify)

  const [busy, setBusy] = useState(false)
  const [searchText, setSearchText] = useState('')
  const [menuSessionId, setMenuSessionId] = useState<string | null>(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const [theme, setTheme] = useState<Theme>(() => getTheme())
  const menuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const onThemeChange = () => setTheme(getTheme())
    window.addEventListener('telos:themeChanged', onThemeChange)
    return () => window.removeEventListener('telos:themeChanged', onThemeChange)
  }, [])

  const { mainSession, sideSessions } = useMemo(() => splitMainAndSideSessions(sessions), [sessions])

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

  const filteredSides = useMemo(() => {
    const rank = (s: Session) => {
      const st = sessionStatus.get(s.id)
      if (st === 'needs') return 0
      if (st === 'running') return 1
      return 2
    }
    const ordered = [...sideSessions].sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt)
    const q = searchText.trim().toLowerCase()
    if (!q) return ordered
    return ordered.filter((s) => {
      if (s.title.toLowerCase().includes(q)) return true
      for (const m of Object.values(messages)) {
        if (m.sessionId === s.id && !m.intermediate && m.text.toLowerCase().includes(q)) {
          return true
        }
      }
      return false
    })
  }, [sideSessions, sessionStatus, searchText, messages])

  const totalUnread = useMemo(
    () => Object.values(unreadBySession).reduce((acc, n) => acc + n, 0),
    [unreadBySession],
  )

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
    const currentPref = getThemePref()
    const resolved = currentPref === 'auto' ? getTheme() : currentPref
    const next: Theme = resolved === 'dark' ? 'light' : 'dark'
    setThemePref(next)
    setTheme(next)
  }

  const desktopTabs: Array<{
    id: ActiveSpace
    match: ActiveSpace[]
    label: string
    icon: typeof IconChat
    badge?: number
  }> = [
    { id: 'chat', match: ['chat'], label: '主聊', icon: IconChat, badge: totalUnread || undefined },
    { id: 'goals', match: ['goals', 'automations'], label: '事务', icon: IconAffair, badge: goalBadgeCount || undefined },
    { id: 'spaces', match: ['spaces'], label: '空间', icon: IconSpaces },
    { id: 'settings', match: ['settings', 'capabilities', 'memory'], label: '设置', icon: IconGear },
  ]

  const isMainChatSelected = Boolean(mainSession && active === mainSession.id && activeSpace === 'chat')
  const mainUnread = mainSession ? (unreadBySession[mainSession.id] ?? 0) : 0
  const mainState = mainSession ? sessionStatus.get(mainSession.id) : undefined

  return (
    <aside className="sidebar drawer-panel ios-parallel-sidebar" aria-label="对话列表与导航">
      {/* macOS hiddenInset 顶部窗口拖拽安全区 + 助手昵称标题 */}
      <div className="sidebar-window-drag" aria-hidden="true" />
      <div className="drawer-head">
        <h2 className="drawer-title od-truncate">{assistantName}</h2>
        <div className="drawer-head-actions">
          <button
            type="button"
            className="icon-btn"
            onClick={toggleTheme}
            title={theme === 'dark' ? '切换浅色外观' : '切换深色外观'}
            aria-label={theme === 'dark' ? '切换浅色外观' : '切换深色外观'}
          >
            {theme === 'dark' ? <IconSun size={18} /> : <IconMoon size={18} />}
          </button>
          <button
            type="button"
            className="icon-btn desktop-collapse-btn"
            onClick={toggleSidebarCollapsed}
            title="收起侧边栏 (⌘B)"
            aria-label="收起侧边栏"
          >
            <IconSidebar size={18} />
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

      {/* 桌面端顶部四栏空心图标导航：主聊 / 事务 / 空间 / 设置（1:1 对齐 iOS TabView） */}
      <nav className="desktop-space-nav ios-glass-nav" aria-label="主导航">
        {desktopTabs.map((item) => {
          const Icon = item.icon
          const isOn = item.match.includes(activeSpace)
          return (
            <button
              key={item.id}
              type="button"
              className={`desktop-space-btn${isOn ? ' is-on' : ''}`}
              onClick={() => {
                if (item.id === 'chat' && mainSession && !active) {
                  setActive(mainSession.id)
                } else {
                  setActiveSpace(item.id)
                }
              }}
            >
              <Icon size={18} />
              <span>{item.label}</span>
              {item.badge ? <em className="desktop-space-badge">{item.badge}</em> : null}
            </button>
          )
        })}
      </nav>

      {/* 对齐 iOS ParallelWorkspaceMenuView：选项卡（主聊）+ 旁聊列表 */}
      <div className={`drawer-body${filteredSides.length === 0 ? ' is-empty' : ''}`} ref={menuRef}>
        <div className="parallel-menu-section">
          <div className="parallel-section-caption">选项卡</div>
          {mainSession && (
            <button
              type="button"
              className={`parallel-pill-row${isMainChatSelected ? ' is-selected' : ''}`}
              onClick={() => setActive(mainSession.id)}
              aria-current={isMainChatSelected ? 'true' : undefined}
            >
              <span className="parallel-pill-ico">
                <IconChat size={18} />
              </span>
              <span className="parallel-pill-label">主聊</span>
              <span className="parallel-pill-trail">
                {mainState === 'needs' && <span className="parallel-dot is-warn" title="等待你确认" />}
                {mainState === 'running' && <IconSpinner size={13} className="spin muted-ico" />}
                {mainUnread > 0 && <em className="parallel-unread-badge">{mainUnread}</em>}
              </span>
            </button>
          )}
        </div>

        <div className="parallel-divider" role="separator" />

        <div className="parallel-menu-section">
          <div className="parallel-section-caption">
            <span>旁聊列表</span>
            {filteredSides.length > 0 && <em className="parallel-count mono">{filteredSides.length}</em>}
          </div>

          {filteredSides.length === 0 ? (
            <p className="parallel-empty-hint">
              {searchText.trim() ? '没有匹配的旁聊' : '暂无旁聊，点右下角图标开启独立话题'}
            </p>
          ) : (
            filteredSides.map((s) => {
              const st = sessionStatus.get(s.id)
              const isCurrent = active === s.id && activeSpace === 'chat'
              const unread = unreadBySession[s.id] ?? 0
              const menuOpen = menuSessionId === s.id
              return (
                <div
                  key={s.id}
                  className={`parallel-side-row${isCurrent ? ' is-selected' : ''}${st === 'needs' ? ' is-alert' : ''}`}
                >
                  <button
                    type="button"
                    className="parallel-side-hit"
                    onClick={() => setActive(s.id)}
                    aria-current={isCurrent ? 'true' : undefined}
                  >
                    <span className="parallel-side-title od-truncate">{s.title}</span>
                    <span className="parallel-pill-trail">
                      {unread > 0 && <em className="parallel-unread-badge">{unread}</em>}
                      {st === 'needs' && <span className="parallel-dot is-warn" title="等待你确认" />}
                      {st === 'running' && <IconSpinner size={13} className="spin muted-ico" />}
                    </span>
                  </button>

                  <div className="drow-actions">
                    <button
                      type="button"
                      className="icon-btn parallel-more-btn"
                      aria-label={`操作旁聊 ${s.title}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        setConfirmDeleteId(null)
                        setMenuSessionId(menuOpen ? null : s.id)
                      }}
                    >
                      <IconMore size={15} />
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
      </div>

      {/* 底栏：1:1 对齐 iOS 底部三枚 Liquid Glass 胶囊 [⚙️ 设置] [🔍 搜索] [📝 新旁聊] */}
      <div className="drawer-foot ios-glass-cluster-foot">
        <button
          type="button"
          className="glass-circle-btn"
          onClick={() => setActiveSpace('settings')}
          title="设置 (⌘,)"
          aria-label="设置"
        >
          <IconGear size={18} />
          <span className="sr-only"><strong>设置</strong></span>
        </button>

        <div className="glass-search-capsule">
          <IconSearch size={14} className="glass-search-ico" />
          <input
            type="search"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="搜索"
            aria-label="搜索旁聊标题或消息"
            className="glass-search-input"
          />
          {searchText && (
            <button
              type="button"
              className="glass-search-clear"
              onClick={() => setSearchText('')}
              aria-label="清空搜索"
            >
              <IconX size={13} />
            </button>
          )}
        </div>

        <button
          type="button"
          className="glass-circle-btn is-accent"
          disabled={busy}
          onClick={() => void createSideSession()}
          title="新建旁聊 (⌘N)"
          aria-label="新建旁聊"
        >
          <IconCompose size={17} />
        </button>
      </div>
    </aside>
  )
}
