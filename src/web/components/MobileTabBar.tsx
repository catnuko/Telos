import { useMemo } from 'react'
import { triggerHaptic } from '../gestures'
import { useStore, type ActiveSpace } from '../store'
import { IconAffair, IconChat, IconGear, IconSpaces } from './Icons'

export function MobileTabBar({ baseSpace }: { baseSpace?: ActiveSpace }) {
  const storeSpace = useStore((s) => s.activeSpace)
  const activeSpace = baseSpace ?? storeSpace
  const setActiveSpace = useStore((s) => s.setActiveSpace)
  const tasks = useStore((s) => s.tasks)
  const approvals = useStore((s) => s.approvals)
  const unreadBySession = useStore((s) => s.unreadBySession)

  const chatUnreadCount = useMemo(
    () => Object.values(unreadBySession).reduce((sum, n) => sum + n, 0),
    [unreadBySession],
  )

  const goalsBadgeCount = useMemo(() => {
    const pendingApprovals = Object.values(approvals).filter((a) => a.status === 'pending').length
    const runningTasks = Object.values(tasks).filter((t) => t.phase === 'running' || t.phase === 'blocked').length
    return pendingApprovals + runningTasks
  }, [approvals, tasks])

  const isGoals = activeSpace === 'goals' || activeSpace === 'automations'
  const isSpaces = activeSpace === 'spaces'
  const isSettings = activeSpace === 'settings' || activeSpace === 'capabilities' || activeSpace === 'memory'

  function selectTab(target: ActiveSpace) {
    triggerHaptic('selection')
    setActiveSpace(target)
  }

  return (
    <nav className="mobile-tabbar tabbar ios-outline-tabbar" aria-label="主导航">
      <button
        type="button"
        className={`mtab tab${activeSpace === 'chat' ? ' is-on' : ''}`}
        onClick={() => selectTab('chat')}
        aria-label="主聊"
      >
        <span className="tab-ico">
          <IconChat size={22} />
          {chatUnreadCount > 0 && <em className="tab-badge">{chatUnreadCount}</em>}
        </span>
      </button>

      <button
        type="button"
        className={`mtab tab${isGoals ? ' is-on' : ''}`}
        onClick={() => selectTab('goals')}
        aria-label="事务"
      >
        <span className="tab-ico">
          <IconAffair size={22} />
          {goalsBadgeCount > 0 && <em className="tab-badge">{goalsBadgeCount}</em>}
        </span>
      </button>

      <button
        type="button"
        className={`mtab tab${isSpaces ? ' is-on' : ''}`}
        onClick={() => selectTab('spaces')}
        aria-label="空间"
      >
        <span className="tab-ico">
          <IconSpaces size={22} />
        </span>
      </button>

      <button
        type="button"
        className={`mtab tab${isSettings ? ' is-on' : ''}`}
        onClick={() => selectTab('settings')}
        aria-label="设置"
      >
        <span className="tab-ico">
          <IconGear size={22} />
        </span>
      </button>
    </nav>
  )
}
