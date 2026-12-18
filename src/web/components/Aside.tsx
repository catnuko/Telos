import { useMemo, useState } from 'react'
import { useStore } from '../store'
import { IconResource, IconSpark, IconTask } from './Icons'
import { MemoryPanel } from './MemoryPanel'
import { ResourcePanel } from './ResourcePanel'
import { SchedulePanel } from './SchedulePanel'
import { TaskPanel } from './TaskPanel'

type Tab = 'tasks' | 'resources' | 'schedules' | 'memory'

export function Aside() {
  const [tab, setTab] = useState<Tab>('tasks')
  const tasks = useStore((s) => s.tasks)
  const resources = useStore((s) => s.resources)
  const schedules = useStore((s) => s.schedules)
  const collapsed = useStore((s) => s.asideCollapsed)
  const toggleAside = useStore((s) => s.toggleAside)
  const mobileDrawer = useStore((s) => s.mobileDrawer)
  const setMobileDrawer = useStore((s) => s.setMobileDrawer)
  const viewMode = useStore((s) => s.viewMode)

  const isDev = viewMode === 'developer'
  const inMobileDrawer = mobileDrawer === 'aside'
  const effectiveCollapsed = collapsed && !inMobileDrawer

  const openTasks = useMemo(
    () => Object.values(tasks).filter((t) => t.phase === 'running' || t.phase === 'blocked' || t.phase === 'pending').length,
    [tasks],
  )

  const activeSchedules = useMemo(
    () => Object.values(schedules).filter((sc) => sc.enabled).length,
    [schedules],
  )

  return (
    <aside className={`aside${effectiveCollapsed ? ' is-collapsed' : ''}`}>
      <div className="aside-tabs">
        {!effectiveCollapsed && (
          <>
            <button className={`aside-tab${tab === 'tasks' ? ' is-on' : ''}`} onClick={() => setTab('tasks')}>
              <IconTask size={14} />
              {isDev ? '任务库' : '事务'}
              {openTasks > 0 && <em className="tab-badge">{openTasks}</em>}
            </button>
            <button className={`aside-tab${tab === 'resources' ? ' is-on' : ''}`} onClick={() => setTab('resources')}>
              <IconResource size={14} />
              {isDev ? '资源库' : '能力'}
              <em className="tab-count">{Object.keys(resources).length}</em>
            </button>
            <button className={`aside-tab${tab === 'schedules' ? ' is-on' : ''}`} onClick={() => setTab('schedules')}>
              定时
              {activeSchedules > 0 && <em className="tab-count">{activeSchedules}</em>}
            </button>
            <button className={`aside-tab${tab === 'memory' ? ' is-on' : ''}`} onClick={() => setTab('memory')}>
              <IconSpark size={14} />
              记忆
            </button>
          </>
        )}
        <button
          className="collapse-btn"
          onClick={() => (inMobileDrawer ? setMobileDrawer('none') : toggleAside())}
          title={inMobileDrawer ? '关闭面板' : effectiveCollapsed ? '展开侧栏' : '收起侧栏'}
          aria-label={inMobileDrawer ? '关闭面板' : effectiveCollapsed ? '展开侧栏' : '收起侧栏'}
        >
          {inMobileDrawer ? '×' : effectiveCollapsed ? '«' : '»'}
        </button>
      </div>
      {effectiveCollapsed ? (
        <button className="collapsed-hint" onClick={toggleAside} title="展开侧栏">
          {openTasks > 0 ? `${isDev ? '任务' : '事务'} ${openTasks} · 展开` : `${isDev ? '任务 / 资源' : '事务 / 能力'} · 展开`}
        </button>
      ) : tab === 'tasks' ? (
        <TaskPanel />
      ) : tab === 'resources' ? (
        <ResourcePanel />
      ) : tab === 'schedules' ? (
        <SchedulePanel />
      ) : (
        <MemoryPanel />
      )}
    </aside>
  )
}
