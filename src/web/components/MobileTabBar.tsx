import { useMemo } from 'react'
import { useStore } from '../store'
import { IconChat, IconClock, IconResource, IconSettings, IconTask } from './Icons'

export function MobileTabBar() {
  const activeSpace = useStore((s) => s.activeSpace)
  const setActiveSpace = useStore((s) => s.setActiveSpace)
  const openSettings = useStore((s) => s.openSettings)
  const tasks = useStore((s) => s.tasks)
  const approvals = useStore((s) => s.approvals)

  const badgeCount = useMemo(() => {
    const pendingApprovals = Object.values(approvals).filter((a) => a.status === 'pending').length
    const runningTasks = Object.values(tasks).filter((t) => t.phase === 'running' || t.phase === 'blocked').length
    return pendingApprovals + runningTasks
  }, [approvals, tasks])

  return (
    <nav className="mobile-tabbar" aria-label="主导航">
      <button className={`mtab${activeSpace === 'chat' ? ' is-on' : ''}`} onClick={() => setActiveSpace('chat')}>
        <IconChat size={18} />
        <span>对话</span>
      </button>
      <button className={`mtab${activeSpace === 'goals' ? ' is-on' : ''}`} onClick={() => setActiveSpace('goals')}>
        <span className="mtab-icon-wrap">
          <IconTask size={18} />
          {badgeCount > 0 && <em className="mtab-dot">{badgeCount}</em>}
        </span>
        <span>事务</span>
      </button>
      <button
        className={`mtab${activeSpace === 'automations' ? ' is-on' : ''}`}
        onClick={() => setActiveSpace('automations')}
      >
        <IconClock size={18} />
        <span>定时</span>
      </button>
      <button
        className={`mtab${activeSpace === 'capabilities' ? ' is-on' : ''}`}
        onClick={() => setActiveSpace('capabilities')}
      >
        <IconResource size={18} />
        <span>能力</span>
      </button>
      <button className="mtab" onClick={() => openSettings('models')}>
        <IconSettings size={18} />
        <span>设置</span>
      </button>
    </nav>
  )
}
