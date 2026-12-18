import { useMemo, useState } from 'react'
import type { ModelTier, Task, TaskPhase } from '../../shared/protocol'
import { api, timeAgo } from '../api'
import { taskList, useStore } from '../store'
import { IconCheck, IconChevron, IconTask, IconX } from './Icons'

const PHASE_LABEL: Record<TaskPhase, string> = {
  pending: '待派发',
  running: '执行中',
  blocked: '阻塞',
  completed: '已完成',
  cancelled: '已取消',
}

const TIER_LABEL: Record<ModelTier, string> = {
  fast: '快速档',
  balanced: '均衡档',
  strong: '强力档',
}

const FILTERS: Array<{ key: TaskPhase | 'all'; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'running', label: '执行中' },
  { key: 'pending', label: '待派发' },
  { key: 'blocked', label: '阻塞' },
  { key: 'completed', label: '已完成' },
]

export function TaskPanel() {
  const tasks = useStore((s) => s.tasks)
  const resources = useStore((s) => s.resources)
  const [filter, setFilter] = useState<TaskPhase | 'all'>('all')

  const all = useMemo(() => taskList(tasks), [tasks])
  const counts = useMemo(() => {
    const c = { running: 0, pending: 0, blocked: 0, completed: 0 }
    for (const t of all) {
      if (t.phase === 'running') c.running += 1
      else if (t.phase === 'pending') c.pending += 1
      else if (t.phase === 'blocked') c.blocked += 1
      else if (t.phase === 'completed') c.completed += 1
    }
    return c
  }, [all])

  const visible = filter === 'all' ? all : all.filter((t) => t.phase === filter)

  const toggleFilter = (phase: TaskPhase) => setFilter((curr) => (curr === phase ? 'all' : phase))

  return (
    <div className="panel-body">
      <div className="stat-row">
        <Stat label="执行中" value={counts.running} tone="run" active={filter === 'running'} onClick={() => toggleFilter('running')} />
        <Stat label="待派发" value={counts.pending} tone="pending" active={filter === 'pending'} onClick={() => toggleFilter('pending')} />
        <Stat label="阻塞" value={counts.blocked} tone="err" active={filter === 'blocked'} onClick={() => toggleFilter('blocked')} />
        <Stat label="已完成" value={counts.completed} tone="ok" active={filter === 'completed'} onClick={() => toggleFilter('completed')} />
      </div>

      <div className="filter-row">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            className={`chip${filter === f.key ? ' is-on' : ''}`}
            onClick={() => setFilter(f.key)}
          >
            {f.label}
            {f.key !== 'all' && <em>{all.filter((t) => t.phase === f.key).length}</em>}
          </button>
        ))}
      </div>

      <div className="card-list">
        {visible.length === 0 && (
          <div className="panel-empty">
            <IconTask size={18} />
            <p>还没有任务。跟主控说一件有明确目标的事，它会自动分配资源并建一条。</p>
          </div>
        )}
        {visible.map((task) => (
          <TaskCard
            key={task.id}
            task={task}
            resourceName={task.resourceId ? (resources[task.resourceId]?.name ?? task.resourceId) : null}
          />
        ))}
      </div>
    </div>
  )
}

function Stat({
  label,
  value,
  tone,
  active,
  onClick,
}: {
  label: string
  value: number
  tone: string
  active: boolean
  onClick: () => void
}) {
  return (
    <button className={`stat stat-${tone}${active ? ' is-active' : ''}`} onClick={onClick} title={`按「${label}」筛选`}>
      <strong>{value}</strong>
      <span>{label}</span>
    </button>
  )
}

function TaskCard({ task, resourceName }: { task: Task; resourceName: string | null }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const setActive = useStore((s) => s.setActive)
  const notify = useStore((s) => s.notify)

  async function patch(phase: TaskPhase) {
    setBusy(true)
    try {
      await api(`/api/tasks/${task.id}`, { method: 'PATCH', body: JSON.stringify({ phase }) })
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '更新任务失败')
    } finally {
      setBusy(false)
    }
  }

  const totalTokens = (task.usage?.tokenIn ?? 0) + (task.usage?.tokenOut ?? 0)

  return (
    <div className={`task-card phase-${task.phase}`}>
      <button className="task-main" onClick={() => setOpen((v) => !v)}>
        <span className="task-top">
          <span className={`phase-dot phase-dot-${task.phase}`} />
          <span className="task-title">{task.title}</span>
          <span className={`phase-tag tag-${task.phase}`}>{PHASE_LABEL[task.phase]}</span>
        </span>
        <span className="task-objective">{task.objective}</span>
        <span className="task-meta">
          <span className="mono">{task.id}</span>
          {resourceName && <span className="meta-chip">→ {resourceName}</span>}
          {task.allocation && (
            <span className="meta-chip">
              {TIER_LABEL[task.allocation.modelTier]} · {task.allocation.maxSteps}步
            </span>
          )}
          <span className="meta-time">{timeAgo(task.updatedAt)}</span>
          <IconChevron size={12} className={open ? 'rot' : ''} />
        </span>
      </button>

      {open && (
        <div className="task-detail">
          {task.blockerNote && (
            <div className="blocker">
              <strong>{task.blockerCode ?? 'blocked'}</strong>
              <span>{task.blockerNote}</span>
            </div>
          )}
          <dl className="kv">
            <dt>完成标准</dt>
            <dd>{task.objective}</dd>
            {task.allocation && (
              <>
                <dt>资源分配</dt>
                <dd>
                  {TIER_LABEL[task.allocation.modelTier]} · 上限 {task.allocation.maxSteps} 步
                  {task.allocation.maxTokens ? ` / ${task.allocation.maxTokens} tok` : ''}
                  {task.allocation.rationale ? `（${task.allocation.rationale}）` : ''}
                </dd>
              </>
            )}
            {task.usage && task.usage.runs > 0 && (
              <>
                <dt>已消耗</dt>
                <dd className="mono">
                  {task.usage.steps} 步 · {totalTokens} tokens（{task.usage.runs} 次运行）
                </dd>
              </>
            )}
            <dt>所属会话</dt>
            <dd>
              <button className="link-btn mono" onClick={() => setActive(task.sessionId)} title="跳转到该会话">
                {task.sessionId} ↗
              </button>
            </dd>
            <dt>执行运行</dt>
            <dd className="mono">{task.runId ?? '尚未派发'}</dd>
            <dt>修订</dt>
            <dd className="mono">rev.{task.revision}</dd>
          </dl>
          <div className="task-actions">
            {task.phase !== 'completed' && (
              <button className="mini ok" disabled={busy} onClick={() => void patch('completed')}>
                <IconCheck size={12} /> 标记完成
              </button>
            )}
            {task.phase !== 'cancelled' && task.phase !== 'completed' && (
              <button className="mini" disabled={busy} onClick={() => void patch('cancelled')}>
                <IconX size={12} /> 取消
              </button>
            )}
            {(task.phase === 'completed' || task.phase === 'cancelled') && (
              <button className="mini" disabled={busy} onClick={() => void patch('pending')}>
                重新打开
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
