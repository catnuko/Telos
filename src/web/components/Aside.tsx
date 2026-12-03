import { useMemo, useState } from 'react'
import { useStore } from '../store'
import { IconResource, IconSpark, IconTask } from './Icons'
import { MemoryPanel } from './MemoryPanel'
import { ResourcePanel } from './ResourcePanel'
import { TaskPanel } from './TaskPanel'

type Tab = 'tasks' | 'resources' | 'memory'

export function Aside() {
  const [tab, setTab] = useState<Tab>('tasks')
  const tasks = useStore((s) => s.tasks)
  const resources = useStore((s) => s.resources)
  const [collapsed, setCollapsed] = useState(false)

  const openTasks = useMemo(
    () => Object.values(tasks).filter((t) => t.phase === 'running' || t.phase === 'blocked' || t.phase === 'pending').length,
    [tasks],
  )

  return (
    <aside className={`aside${collapsed ? ' is-collapsed' : ''}`}>
      <div className="aside-tabs">
        <button className={`aside-tab${tab === 'tasks' ? ' is-on' : ''}`} onClick={() => setTab('tasks')}>
          <IconTask size={14} />
          任务库
          {openTasks > 0 && <em className="tab-badge">{openTasks}</em>}
        </button>
        <button className={`aside-tab${tab === 'resources' ? ' is-on' : ''}`} onClick={() => setTab('resources')}>
          <IconResource size={14} />
          资源库
          <em className="tab-count">{Object.keys(resources).length}</em>
        </button>
        <button className={`aside-tab${tab === 'memory' ? ' is-on' : ''}`} onClick={() => setTab('memory')}>
          <IconSpark size={14} />
          记忆
        </button>
        <button className="collapse-btn" onClick={() => setCollapsed((v) => !v)} title="收起侧栏">
          {collapsed ? '«' : '»'}
        </button>
      </div>
      {collapsed ? (
        <div className="collapsed-hint">已收起 · 点 » 展开</div>
      ) : tab === 'tasks' ? (
        <TaskPanel />
      ) : tab === 'resources' ? (
        <ResourcePanel />
      ) : (
        <MemoryPanel />
      )}
    </aside>
  )
}
