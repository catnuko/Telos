import { useMemo } from 'react'
import { triggerHaptic } from '../gestures'
import { useStore, type ActiveSpace } from '../store'
import { IconChat, IconResource, IconSettings, IconTask } from './Icons'

export function MobileTabBar({ baseSpace }: { baseSpace?: ActiveSpace }) {
  const storeSpace = useStore((s) => s.activeSpace)
  const activeSpace = baseSpace ?? storeSpace
  const setActiveSpace = useStore((s) => s.setActiveSpace)
  const tasks = useStore((s) => s.tasks)
  const approvals = useStore((s) => s.approvals)

  const badgeCount = useMemo(() => {
    const pendingApprovals = Object.values(approvals).filter((a) => a.status === 'pending').length
    const runningTasks = Object.values(tasks).filter((t) => t.phase === 'running' || t.phase === 'blocked').length
    return pendingApprovals + runningTasks
  }, [approvals, tasks])

  const isGoals = activeSpace === 'goals' || activeSpace === 'automations'
  const isCaps = activeSpace === 'capabilities' || activeSpace === 'memory'

  function selectTab(target: ActiveSpace) {
    triggerHaptic('selection')
    setActiveSpace(target)
  }

  return (
    <nav className="mobile-tabbar tabbar" aria-label="主导航">
      <button
        type="button"
        className={`mtab tab${activeSpace === 'chat' ? ' is-on' : ''}`}
        onClick={() => selectTab('chat')}
      >
        <span className="tab-ico">
          <IconChat size={23} />
        </span>
        <span className="tab-label">对话</span>
      </button>

      <button
        type="button"
        className={`mtab tab${isGoals ? ' is-on' : ''}`}
        onClick={() => selectTab('goals')}
      >
        <span className="tab-ico">
          <IconTask size={23} />
          {badgeCount > 0 && <em className="tab-badge">{badgeCount}</em>}
        </span>
        <span className="tab-label">目标</span>
      </button>

      <button
        type="button"
        className={`mtab tab${isCaps ? ' is-on' : ''}`}
        onClick={() => selectTab('capabilities')}
      >
        <span className="tab-ico">
          <IconResource size={23} />
        </span>
        <span className="tab-label">能力</span>
      </button>

      <button
        type="button"
        className={`mtab tab${activeSpace === 'settings' ? ' is-on' : ''}`}
        onClick={() => selectTab('settings')}
      >
        <span className="tab-ico">
          <IconSettings size={23} />
        </span>
        <span className="tab-label">设置</span>
      </button>
    </nav>
  )
}
