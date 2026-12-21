import { useMemo, useState } from 'react'
import type { ModelTier, Task, TaskPhase } from '../../shared/protocol'
import { timeAgo } from '../api'
import { taskList, useStore } from '../store'
import { IconAlert, IconCheckCircle, IconChevron, IconLock, IconMinusCircle, IconSpinner, IconTask } from './Icons'

const PHASE_LABEL: Record<TaskPhase, string> = {
  pending: '待安排',
  running: '进行中',
  blocked: '已阻塞',
  completed: '已完成',
  cancelled: '已停止',
}

const TIER_LABEL: Record<ModelTier, string> = {
  fast: '快档',
  balanced: '均衡档',
  strong: '强档',
}

type FilterKey = 'all' | 'running' | 'blocked' | 'completed' | 'cancelled'

const FILTERS: Array<{ key: FilterKey; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'running', label: '进行中' },
  { key: 'blocked', label: '需处理' },
  { key: 'completed', label: '已完成' },
  { key: 'cancelled', label: '已停止' },
]

export function TaskPanel() {
  const tasks = useStore((s) => s.tasks)
  const resources = useStore((s) => s.resources)
  const openGoalDetail = useStore((s) => s.openGoalDetail)
  const [filter, setFilter] = useState<FilterKey>('all')

  const all = useMemo(() => taskList(tasks), [tasks])

  const visible = useMemo(() => {
    if (filter === 'all') return all
    if (filter === 'running') return all.filter((t) => t.phase === 'running' || t.phase === 'pending')
    return all.filter((t) => t.phase === filter)
  }, [all, filter])

  return (
    <div className="panel-body">
      <div className="filter-rail" role="group" aria-label="筛选状态">
        {FILTERS.map((f) => {
          const count =
            f.key === 'all'
              ? all.length
              : f.key === 'running'
                ? all.filter((t) => t.phase === 'running' || t.phase === 'pending').length
                : all.filter((t) => t.phase === f.key).length
          return (
            <button
              key={f.key}
              type="button"
              aria-pressed={filter === f.key}
              className={`od-chip${filter === f.key ? ' is-on' : ''}`}
              onClick={() => setFilter(f.key)}
            >
              <span>{f.label}</span>
              {f.key !== 'all' && count > 0 && <em className="chip-num">{count}</em>}
            </button>
          )
        })}
      </div>

      {visible.length === 0 ? (
        <div className="empty-sm">
          <span className="empty-ico">
            <IconTask size={28} />
          </span>
          <p className="empty-title">还没有符合条件的目标</p>
          <p className="empty-text">在对话里直接说出目标，助手会自动拆解步骤并分配合适的资源。</p>
        </div>
      ) : (
        <div className="od-group">
          {visible.map((task) => (
            <GoalRow
              key={task.id}
              task={task}
              resourceName={task.resourceId ? (resources[task.resourceId]?.name ?? task.resourceId) : '通用执行者'}
              onOpen={() => openGoalDetail(task.id)}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function GoalRow({
  task,
  resourceName,
  onOpen,
}: {
  task: Task
  resourceName: string
  onOpen: () => void
}) {
  const statusCls =
    task.phase === 'running'
      ? 'is-run'
      : task.phase === 'completed'
        ? 'is-ok'
        : task.phase === 'blocked'
          ? 'is-bad'
          : ''

  const tierText = task.allocation?.modelTier ? TIER_LABEL[task.allocation.modelTier] : '均衡档'

  return (
    <button
      type="button"
      className={`od-row row-button${task.phase === 'blocked' ? ' row-alert' : ''}`}
      onClick={onOpen}
    >
      <span className={`status-ico ${statusCls}`}>
        {task.phase === 'running' ? (
          <IconSpinner size={20} className="spin" />
        ) : task.phase === 'completed' ? (
          <IconCheckCircle size={20} />
        ) : task.phase === 'blocked' ? (
          <IconLock size={19} />
        ) : task.phase === 'cancelled' ? (
          <IconMinusCircle size={20} />
        ) : (
          <IconAlert size={20} />
        )}
      </span>
      <span className="row-main">
        <span className="row-title is-strong od-truncate">{task.title}</span>
        <span className="row-sub od-truncate">
          {PHASE_LABEL[task.phase]} · {resourceName} · {tierText} · {timeAgo(task.updatedAt)}
        </span>
      </span>
      <span className="row-trail">
        <IconChevron size={16} />
      </span>
    </button>
  )
}
