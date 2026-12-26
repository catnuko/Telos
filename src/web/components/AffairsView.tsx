import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Schedule, Task, TaskPhase, ToolCallRecord } from '../../shared/protocol'
import { api, timeAgo } from '../api'
import { splitMainAndSideSessions, useStore } from '../store'
import { formatShortDateTime, humanReadableCron, InlineApprovalCard } from './GenerativeUICards'
import {
  IconAlert,
  IconCalendar,
  IconChat,
  IconCheck,
  IconChevron,
  IconClock,
  IconEditPen,
  IconEqualMenu,
  IconMore,
  IconPlay,
  IconPlus,
  IconSliders,
  IconSpinner,
  IconTrash,
  IconX,
} from './Icons'

interface FollowUpItem {
  id: string
  topic: string
  known: string
  missing: string
  important: boolean
  due: number
  asked: boolean
}

interface FollowUpStatusResponse {
  mode: string
  zone: string
  items: FollowUpItem[]
}

const FOLLOW_UP_CHOICES = [
  { id: 'off', label: '关闭', desc: '暂停主动询问，保留已登记的事项。' },
  { id: 'quiet', label: '安静', desc: '只问重要事项，至少间隔三天。' },
  { id: 'natural', label: '自然', desc: '有必要时再问，每天最多一次。' },
  { id: 'active', label: '积极', desc: '每天最多两次，至少间隔六小时。' },
] as const

const PHASE_BADGE: Record<TaskPhase, { label: string; cls: string }> = {
  blocked: { label: '待介入', cls: 'is-blocked' },
  running: { label: '执行中', cls: 'is-running' },
  pending: { label: '排队中', cls: 'is-pending' },
  completed: { label: '已完成', cls: 'is-completed' },
  cancelled: { label: '已取消', cls: 'is-cancelled' },
}

function normalizeFollowKey(v: string): string {
  return v
    .slice(0, 80)
    .toLowerCase()
    .replace(/[\s，。？！、,.?!]+/g, '')
}

function foldFollowUpsIntoAffairs(
  items: FollowUpItem[],
  tasks: Task[],
  tools: ToolCallRecord[],
  mainSessionId: string | null,
): { linked: Record<string, FollowUpItem[]>; standalone: FollowUpItem[] } {
  const linked: Record<string, FollowUpItem[]> = {}
  const standalone: FollowUpItem[] = []
  if (!mainSessionId) return { linked, standalone: items }

  const mainTasks = tasks.filter((t) => t.sessionId === mainSessionId)
  const byId = new Map(mainTasks.map((t) => [t.id, t]))
  const followTools = tools.filter((t) => t.sessionId === mainSessionId && t.name === 'follow_up' && t.status === 'ok')

  for (const item of items) {
    let target: Task | undefined
    if (item.id.startsWith('t-')) {
      target = mainTasks.find((t) => item.id === `t-${t.id}-${t.revision}`)
      if (!target) continue
    } else {
      const matchedCall = followTools.find((c) => item.id.endsWith(`-${c.callId}`))
      const argTaskId =
        matchedCall && matchedCall.args && typeof matchedCall.args === 'object'
          ? (matchedCall.args as Record<string, unknown>).taskId
          : undefined
      if (typeof argTaskId === 'string' && argTaskId) {
        target = byId.get(argTaskId)
        if (!target) continue
      } else {
        target = mainTasks.find((t) => normalizeFollowKey(t.title) === normalizeFollowKey(item.topic))
      }
    }

    if (!target) {
      standalone.push(item)
      continue
    }

    let root = target
    const seen = new Set<string>()
    while (root.parentId && byId.has(root.parentId) && !seen.has(root.id)) {
      seen.add(root.id)
      root = byId.get(root.parentId)!
    }

    if (
      root.phase !== 'completed' &&
      root.phase !== 'cancelled' &&
      target.phase !== 'completed' &&
      target.phase !== 'cancelled'
    ) {
      const arr = linked[root.id] ?? []
      arr.push(item)
      linked[root.id] = arr
    }
  }

  return { linked, standalone }
}

function followUpTimingText(item: FollowUpItem, mode: string): string {
  if (item.asked) return '已询问，等待回复'
  if (mode === 'off' || (mode === 'quiet' && !item.important)) return '已暂停主动询问'
  if (item.due > Date.now()) return `最早复查 ${formatShortDateTime(item.due)}`
  return '等待合适的时机'
}

export function AffairsView() {
  const sessions = useStore((s) => s.sessions)
  const tasksMap = useStore((s) => s.tasks)
  const toolsMap = useStore((s) => s.tools)
  const approvalsMap = useStore((s) => s.approvals)
  const schedulesMap = useStore((s) => s.schedules)
  const runsMap = useStore((s) => s.runs)
  const messagesMap = useStore((s) => s.messages)
  const resourcesMap = useStore((s) => s.resources)
  const connected = useStore((s) => s.connected)
  const setActive = useStore((s) => s.setActive)
  const injectChatDraft = useStore((s) => s.injectChatDraft)
  const toggleMobileDrawer = useStore((s) => s.toggleMobileDrawer)
  const toggleSidebarCollapsed = useStore((s) => s.toggleSidebarCollapsed)
  const notify = useStore((s) => s.notify)

  const [followMode, setFollowMode] = useState('natural')
  const [followItems, setFollowItems] = useState<FollowUpItem[]>([])
  const [modeMenuOpen, setModeMenuOpen] = useState(false)
  const [showCreateModal, setShowCreateModal] = useState(false)
  const [showCompleted, setShowCompleted] = useState(false)
  const [openMenuKey, setOpenMenuKey] = useState<string | null>(null)
  const [detailTask, setDetailTask] = useState<Task | null>(null)
  const [renameTask, setRenameTask] = useState<Task | null>(null)
  const [renameInput, setRenameInput] = useState('')
  const [detailScheduleId, setDetailScheduleId] = useState<string | null>(null)
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null)

  const modeMenuRef = useRef<HTMLDivElement>(null)

  const { mainSession } = useMemo(() => splitMainAndSideSessions(sessions), [sessions])

  const loadFollowUps = useCallback(async () => {
    if (!connected) return
    try {
      const res = await api<FollowUpStatusResponse>('/api/settings/follow-ups')
      setFollowMode(res.mode)
      setFollowItems(res.items ?? [])
    } catch {
      // ignore
    }
  }, [connected])

  useEffect(() => {
    void loadFollowUps()
  }, [loadFollowUps, tasksMap, messagesMap])

  useEffect(() => {
    if (!modeMenuOpen && !openMenuKey) return
    const onDown = (e: MouseEvent) => {
      if (modeMenuOpen && modeMenuRef.current && !modeMenuRef.current.contains(e.target as Node)) {
        setModeMenuOpen(false)
      }
      if (openMenuKey) {
        const target = e.target as Element | null
        if (!target?.closest('.drow-actions')) setOpenMenuKey(null)
      }
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [modeMenuOpen, openMenuKey])

  async function selectFollowMode(nextMode: string) {
    setModeMenuOpen(false)
    try {
      const res = await api<FollowUpStatusResponse>('/api/settings/follow-ups', {
        method: 'POST',
        body: JSON.stringify({ mode: nextMode }),
      })
      setFollowMode(res.mode)
      setFollowItems(res.items ?? [])
      const found = FOLLOW_UP_CHOICES.find((c) => c.id === res.mode)
      notify('info', `主动跟进已切换为「${found?.label ?? res.mode}」`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '保存主动跟进设置失败')
    }
  }

  async function dismissFollowUp(id: string) {
    setOpenMenuKey(null)
    try {
      const res = await api<FollowUpStatusResponse>('/api/settings/follow-ups', {
        method: 'POST',
        body: JSON.stringify({ dismiss: id }),
      })
      setFollowItems(res.items ?? [])
      notify('info', '已结束该项跟进')
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '操作失败')
    }
  }

  const pendingApprovals = useMemo(
    () =>
      Object.values(approvalsMap)
        .filter((a) => a.status === 'pending')
        .sort((a, b) => b.createdAt - a.createdAt),
    [approvalsMap],
  )

  const allTasks = useMemo(() => Object.values(tasksMap), [tasksMap])
  const allTools = useMemo(() => Object.values(toolsMap), [toolsMap])

  const { linked: linkedFollowUps, standalone: standaloneFollowUps } = useMemo(
    () => foldFollowUpsIntoAffairs(followItems, allTasks, allTools, mainSession?.id ?? null),
    [followItems, allTasks, allTools, mainSession?.id],
  )

  const { activeRootTasks, completedRootTasks, childrenByParent } = useMemo(() => {
    const byId = new Map(allTasks.map((t) => [t.id, t]))
    const children = new Map<string, Task[]>()
    const roots: Task[] = []

    for (const t of allTasks) {
      if (t.parentId && byId.has(t.parentId)) {
        const list = children.get(t.parentId) ?? []
        list.push(t)
        children.set(t.parentId, list)
      } else {
        roots.push(t)
      }
    }

    const rank: Record<TaskPhase, number> = {
      blocked: 0,
      running: 1,
      pending: 2,
      completed: 3,
      cancelled: 4,
    }

    for (const list of children.values()) {
      list.sort((a, b) => rank[a.phase] - rank[b.phase] || a.createdAt - b.createdAt)
    }

    const active = roots
      .filter((t) => t.phase !== 'completed' && t.phase !== 'cancelled')
      .sort((a, b) => rank[a.phase] - rank[b.phase] || b.updatedAt - a.updatedAt)

    const completed = roots
      .filter((t) => t.phase === 'completed' || t.phase === 'cancelled')
      .sort((a, b) => b.updatedAt - a.updatedAt)

    return { activeRootTasks: active, completedRootTasks: completed, childrenByParent: children }
  }, [allTasks])

  const orderedSchedules = useMemo(
    () =>
      Object.values(schedulesMap).sort(
        (a, b) => Number(b.enabled) - Number(a.enabled) || b.updatedAt - a.updatedAt,
      ),
    [schedulesMap],
  )

  const totalActiveTracked = standaloneFollowUps.length + activeRootTasks.length + orderedSchedules.length

  async function toggleTaskComplete(task: Task) {
    if (busyTaskId) return
    setBusyTaskId(task.id)
    const nextPhase: TaskPhase = task.phase === 'completed' ? 'pending' : 'completed'
    try {
      await api(`/api/tasks/${task.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ phase: nextPhase }),
      })
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '更新状态失败')
    } finally {
      setBusyTaskId(null)
    }
  }

  async function submitRenameTask() {
    if (!renameTask || !renameInput.trim()) return
    try {
      await api(`/api/tasks/${renameTask.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ title: renameInput.trim() }),
      })
      setRenameTask(null)
      notify('info', '已重命名事务')
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '重命名失败')
    }
  }

  async function removeTask(task: Task) {
    setOpenMenuKey(null)
    try {
      await api(`/api/tasks/${task.id}`, { method: 'DELETE' })
      if (detailTask?.id === task.id) setDetailTask(null)
      notify('info', `已删除事务「${task.title}」`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '删除失败')
    }
  }

  function discussTask(task: Task) {
    setOpenMenuKey(null)
    setDetailTask(null)
    injectChatDraft(`我们来继续推进事务「${task.title}」：`, {
      sessionId: task.sessionId || mainSession?.id,
      autoSend: false,
    })
  }

  function discussFollowUp(item: FollowUpItem) {
    setOpenMenuKey(null)
    injectChatDraft(`关于「${item.topic}」：`, {
      sessionId: mainSession?.id,
      autoSend: false,
    })
  }

  function handleMenuClick() {
    if (window.innerWidth <= 860) toggleMobileDrawer('sidebar')
    else toggleSidebarCollapsed()
  }

  const detailSchedule = detailScheduleId ? (schedulesMap[detailScheduleId] ?? null) : null
  const liveDetailTask = detailTask ? (tasksMap[detailTask.id] ?? null) : null

  return (
    <main className="main space-canvas liquid-ambient-stage">
      <header className="screen-top">
        <div className="navbar is-root">
          <button
            type="button"
            className="icon-btn mobile-only-menu"
            onClick={handleMenuClick}
            aria-label="打开对话列表"
          >
            <IconEqualMenu size={21} />
          </button>

          <div className="navbar-main">
            <h1 className="navbar-title">事务</h1>
            <p className="navbar-sub">
              主动跟进：{FOLLOW_UP_CHOICES.find((c) => c.id === followMode)?.label ?? '自然'} · 追踪持续事项与周期任务
            </p>
          </div>

          <div className="navbar-trail">
            <div className="drow-actions" ref={modeMenuRef}>
              <button
                type="button"
                className="glass-circle-btn is-38"
                onClick={() => setModeMenuOpen((v) => !v)}
                title="主动跟进程度"
                aria-label="主动跟进程度"
              >
                <IconSliders size={18} />
              </button>

              {modeMenuOpen && (
                <div className="drow-popover followup-mode-popover">
                  <div className="popover-section-title">主动跟进 · 09:00–20:00</div>
                  {FOLLOW_UP_CHOICES.map((choice) => {
                    const selected = choice.id === followMode
                    return (
                      <button
                        key={choice.id}
                        type="button"
                        className={`followup-choice-item${selected ? ' is-selected' : ''}`}
                        onClick={() => void selectFollowMode(choice.id)}
                      >
                        <div className="followup-choice-top">
                          <strong>{choice.label}</strong>
                          {selected && <IconCheck size={14} />}
                        </div>
                        <p>{choice.desc}</p>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>

            <button
              type="button"
              className="glass-circle-btn is-38 is-accent"
              onClick={() => setShowCreateModal(true)}
              title="新建事务或周期任务"
              aria-label="新建事务或周期任务"
            >
              <IconPlus size={19} />
            </button>
          </div>
        </div>
      </header>

      <div className="space-scroll">
        <div className="space-inner">
          {/* 1. 待你审批 */}
          {pendingApprovals.length > 0 && (
            <section className="affairs-section">
              <div className="affairs-section-head">
                <span className="status-pulse-dot is-orange" />
                <h3>待你审批 ({pendingApprovals.length})</h3>
              </div>
              <div className="affairs-stack">
                {pendingApprovals.map((a) => (
                  <InlineApprovalCard key={a.id} approval={a} />
                ))}
              </div>
            </section>
          )}

          {/* 2. 追踪（独立跟进项 + 进行中事务卡片 + 周期事务） */}
          <section className="affairs-section">
            <div className="affairs-section-head">
              <span className="status-pulse-dot is-green" />
              <h3>追踪</h3>
              {totalActiveTracked > 0 && <span className="section-count">{totalActiveTracked}</span>}
            </div>

            {totalActiveTracked === 0 ? (
              <div className="telos-glass-card affairs-empty-card">
                <strong>暂无追踪中的事务</strong>
                <p>在对话里直接交办需要持续推进的事项，助手会自动提炼并生成事务；也可以点右上角 + 创建周期任务。</p>
              </div>
            ) : (
              <div className="affairs-stack">
                {/* 2a. 独立主动跟进项 */}
                {standaloneFollowUps.map((item) => {
                  const menuKey = `fu-${item.id}`
                  return (
                    <div key={item.id} className="telos-glass-card affair-followup-card">
                      <button
                        type="button"
                        className="affair-followup-main"
                        onClick={() => discussFollowUp(item)}
                      >
                        <span className="followup-lead-ico">
                          <IconChat size={18} />
                        </span>
                        <div className="followup-text-col">
                          <strong className="affair-title">{item.topic}</strong>
                          {item.known && <p className="affair-obj">{item.known}</p>}
                          {item.missing && <p className="followup-missing">{item.missing}</p>}
                          <span className="followup-timing">{followUpTimingText(item, followMode)}</span>
                        </div>
                      </button>

                      <div className="drow-actions">
                        <button
                          type="button"
                          className="icon-btn parallel-more-btn"
                          onClick={() => setOpenMenuKey(openMenuKey === menuKey ? null : menuKey)}
                          aria-label="跟进操作"
                        >
                          <IconMore size={16} />
                        </button>
                        {openMenuKey === menuKey && (
                          <div className="drow-popover">
                            <button type="button" className="drow-pop-item" onClick={() => discussFollowUp(item)}>
                              <IconChat size={14} />
                              <span>讨论</span>
                            </button>
                            <button
                              type="button"
                              className="drow-pop-item is-danger"
                              onClick={() => void dismissFollowUp(item.id)}
                            >
                              <IconX size={14} />
                              <span>结束跟进</span>
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  )
                })}

                {/* 2b. 追踪中的根事务卡片（折叠关联跟进 + 子事务） */}
                {activeRootTasks.map((task) => (
                  <AffairCardView
                    key={task.id}
                    task={task}
                    subTasks={childrenByParent.get(task.id) ?? []}
                    linkedFollows={linkedFollowUps[task.id] ?? []}
                    followMode={followMode}
                    busyTaskId={busyTaskId}
                    openMenuKey={openMenuKey}
                    setOpenMenuKey={setOpenMenuKey}
                    onToggleComplete={(t) => void toggleTaskComplete(t)}
                    onOpenDetail={(t) => setDetailTask(t)}
                    onDiscuss={discussTask}
                    onRename={(t) => {
                      setOpenMenuKey(null)
                      setRenameTask(t)
                      setRenameInput(t.title)
                    }}
                    onDelete={(t) => void removeTask(t)}
                    onDiscussFollow={discussFollowUp}
                    onDismissFollow={(id) => void dismissFollowUp(id)}
                  />
                ))}

                {/* 2c. 周期事务（Cron Schedules） */}
                {orderedSchedules.map((sc) => {
                  const isInterval = sc.cron.trim().startsWith('*/')
                  return (
                    <button
                      key={sc.id}
                      type="button"
                      className="telos-glass-card schedule-affair-row"
                      onClick={() => setDetailScheduleId(sc.id)}
                    >
                      <span className={`schedule-squircle-ico${isInterval ? ' is-clock' : ' is-calendar'}`}>
                        {isInterval ? <IconClock size={19} /> : <IconCalendar size={19} />}
                      </span>

                      <div className="schedule-row-main">
                        <div className="schedule-row-top">
                          <strong className="affair-title od-truncate">{sc.name}</strong>
                          {sc.lastStatus === 'running' ? (
                            <span className="phase-pill is-running">运行中</span>
                          ) : !sc.enabled ? (
                            <span className="phase-pill is-cancelled">已暂停</span>
                          ) : sc.lastStatus === 'error' ? (
                            <span className="phase-pill is-blocked">最近执行失败</span>
                          ) : sc.missedAt ? (
                            <span className="phase-pill is-blocked">有漏跑记录</span>
                          ) : null}
                        </div>
                        <span className="schedule-row-sub">
                          周期事务 · {humanReadableCron(sc.cron)}
                          {sc.enabled && sc.nextRunAt ? ` · 下次执行 ${formatShortDateTime(sc.nextRunAt)}` : ''}
                        </span>
                      </div>

                      <IconChevron size={16} className="muted-ico" />
                    </button>
                  )
                })}
              </div>
            )}
          </section>

          {/* 3. 已完成事务折叠区 */}
          {completedRootTasks.length > 0 && (
            <section className="affairs-completed-section">
              <button
                type="button"
                className="completed-toggle-btn"
                onClick={() => setShowCompleted((v) => !v)}
              >
                <span>
                  {showCompleted
                    ? `收起已完成事务 (${completedRootTasks.length})`
                    : `显示已完成事务 (${completedRootTasks.length})`}
                </span>
                <IconChevron size={14} className={showCompleted ? 'rot' : ''} />
              </button>

              {showCompleted && (
                <div className="affairs-stack" style={{ marginTop: 10 }}>
                  {completedRootTasks.map((task) => (
                    <AffairCardView
                      key={task.id}
                      task={task}
                      subTasks={childrenByParent.get(task.id) ?? []}
                      linkedFollows={[]}
                      followMode={followMode}
                      busyTaskId={busyTaskId}
                      openMenuKey={openMenuKey}
                      setOpenMenuKey={setOpenMenuKey}
                      onToggleComplete={(t) => void toggleTaskComplete(t)}
                      onOpenDetail={(t) => setDetailTask(t)}
                      onDiscuss={discussTask}
                      onRename={(t) => {
                        setOpenMenuKey(null)
                        setRenameTask(t)
                        setRenameInput(t.title)
                      }}
                      onDelete={(t) => void removeTask(t)}
                      onDiscussFollow={discussFollowUp}
                      onDismissFollow={(id) => void dismissFollowUp(id)}
                    />
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      </div>

      {/* 新建事务 / 周期定时任务弹窗 */}
      {showCreateModal && (
        <CreateAffairOrScheduleModal
          onClose={() => setShowCreateModal(false)}
          defaultSessionId={mainSession?.id ?? null}
        />
      )}

      {/* 事务详情弹窗 */}
      {liveDetailTask && (
        <div className="od-sheet-mask" onClick={() => setDetailTask(null)}>
          <div className="od-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="od-sheet-head">
              <div>
                <h3 className="od-sheet-title">事务概览</h3>
                <p className="od-sheet-sub">更新于 {timeAgo(liveDetailTask.updatedAt)}</p>
              </div>
              <button type="button" className="icon-btn" onClick={() => setDetailTask(null)} aria-label="关闭">
                <IconX size={19} />
              </button>
            </div>

            <div className="od-sheet-body">
              <div className="affair-detail-head-card">
                <span className={`phase-pill ${PHASE_BADGE[liveDetailTask.phase].cls}`}>
                  {PHASE_BADGE[liveDetailTask.phase].label}
                </span>
                <h4>{liveDetailTask.title}</h4>
                <p>{liveDetailTask.objective}</p>
              </div>

              {liveDetailTask.blockerNote && (
                <div className="blocker" style={{ marginTop: 12 }}>
                  <IconAlert size={18} />
                  <span>{liveDetailTask.blockerNote}</span>
                </div>
              )}

              <h4 className="section-label" style={{ marginTop: 16 }}>
                执行用量
              </h4>
              <div className="od-group kv">
                <div className="od-row row-static">
                  <span className="kv-label">执行资源</span>
                  <span className="kv-value">
                    {liveDetailTask.resourceId
                      ? (resourcesMap[liveDetailTask.resourceId]?.name ?? liveDetailTask.resourceId)
                      : '自动调度'}
                  </span>
                </div>
                <div className="od-row row-static">
                  <span className="kv-label">累计步数</span>
                  <span className="kv-value">{liveDetailTask.usage?.steps ?? 0} 步</span>
                </div>
                <div className="od-row row-static">
                  <span className="kv-label">Token 用量</span>
                  <span className="kv-value">
                    {((liveDetailTask.usage?.tokenIn ?? 0) + (liveDetailTask.usage?.tokenOut ?? 0)).toLocaleString()}
                  </span>
                </div>
              </div>

              <div className="sheet-stack-actions" style={{ marginTop: 18 }}>
                <button type="button" className="btn-primary btn-block" onClick={() => discussTask(liveDetailTask)}>
                  进入对话继续讨论
                </button>
                {liveDetailTask.sessionId && (
                  <button
                    type="button"
                    className="btn-secondary btn-block"
                    onClick={() => {
                      setDetailTask(null)
                      setActive(liveDetailTask.sessionId)
                    }}
                  >
                    跳转到所属会话
                  </button>
                )}
                <button
                  type="button"
                  className="btn-secondary btn-block"
                  onClick={() => {
                    void toggleTaskComplete(liveDetailTask)
                    setDetailTask(null)
                  }}
                >
                  {liveDetailTask.phase === 'completed' ? '重新跟进' : '标记为已完成'}
                </button>
                <button
                  type="button"
                  className="btn-secondary is-danger-text btn-block"
                  onClick={() => void removeTask(liveDetailTask)}
                >
                  删除该事务
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 重命名事务弹窗 */}
      {renameTask && (
        <div className="od-sheet-mask" onClick={() => setRenameTask(null)}>
          <div className="od-sheet confirm-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="od-sheet-head">
              <h3 className="od-sheet-title">重命名事务</h3>
            </div>
            <div className="od-sheet-body">
              <input
                type="text"
                className="od-input"
                autoFocus
                value={renameInput}
                onChange={(e) => setRenameInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void submitRenameTask()
                }}
              />
            </div>
            <div className="od-sheet-foot">
              <button type="button" className="btn-secondary" onClick={() => setRenameTask(null)}>
                取消
              </button>
              <button
                type="button"
                className="btn-primary"
                disabled={!renameInput.trim()}
                onClick={() => void submitRenameTask()}
              >
                保存
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 周期事务详情弹窗（1:1 对齐 iOS ScheduleDetailBottomSheet） */}
      {detailSchedule && (
        <ScheduleDetailModal
          schedule={detailSchedule}
          runs={Object.values(runsMap)}
          messages={Object.values(messagesMap)}
          onClose={() => setDetailScheduleId(null)}
          onEditInChat={(sc) => {
            setDetailScheduleId(null)
            injectChatDraft(`请帮我修改周期定时任务「${sc.name}」（当前周期：${humanReadableCron(sc.cron)}）：`, {
              sessionId: sc.sessionId || mainSession?.id,
              autoSend: false,
            })
          }}
        />
      )}
    </main>
  )
}

function AffairCardView({
  task,
  subTasks,
  linkedFollows,
  followMode,
  busyTaskId,
  openMenuKey,
  setOpenMenuKey,
  onToggleComplete,
  onOpenDetail,
  onDiscuss,
  onRename,
  onDelete,
  onDiscussFollow,
  onDismissFollow,
}: {
  task: Task
  subTasks: Task[]
  linkedFollows: FollowUpItem[]
  followMode: string
  busyTaskId: string | null
  openMenuKey: string | null
  setOpenMenuKey: (k: string | null) => void
  onToggleComplete: (t: Task) => void
  onOpenDetail: (t: Task) => void
  onDiscuss: (t: Task) => void
  onRename: (t: Task) => void
  onDelete: (t: Task) => void
  onDiscussFollow: (it: FollowUpItem) => void
  onDismissFollow: (id: string) => void
}) {
  const done = task.phase === 'completed' || task.phase === 'cancelled'
  const badge = PHASE_BADGE[task.phase]
  const menuKey = `task-${task.id}`

  return (
    <div className={`telos-glass-card affair-card${done ? ' is-done' : ''}`}>
      <div className="affair-card-top">
        <button
          type="button"
          className={`affair-checkbox${task.phase === 'completed' ? ' is-checked' : ''}`}
          disabled={busyTaskId === task.id}
          onClick={() => onToggleComplete(task)}
          aria-label={task.phase === 'completed' ? '重新跟进' : '标记为已完成'}
        >
          {task.phase === 'completed' && <IconCheck size={13} />}
        </button>

        <button type="button" className="affair-card-hit" onClick={() => onOpenDetail(task)}>
          <div className="affair-title-line">
            <strong className={`affair-title${done ? ' is-strike' : ''}`}>{task.title}</strong>
            <span className={`phase-pill ${badge.cls}`}>{badge.label}</span>
          </div>
          {task.objective && <p className="affair-obj">{task.objective}</p>}
          {task.blockerNote && (
            <div className="affair-blocker-inline">
              <IconAlert size={14} />
              <span>{task.blockerNote}</span>
            </div>
          )}
        </button>

        <div className="drow-actions">
          <button
            type="button"
            className="icon-btn parallel-more-btn"
            onClick={() => setOpenMenuKey(openMenuKey === menuKey ? null : menuKey)}
            aria-label={`操作事务 ${task.title}`}
          >
            <IconMore size={16} />
          </button>
          {openMenuKey === menuKey && (
            <div className="drow-popover">
              <button type="button" className="drow-pop-item" onClick={() => onDiscuss(task)}>
                <IconChat size={14} />
                <span>讨论</span>
              </button>
              <button
                type="button"
                className="drow-pop-item"
                onClick={() => {
                  setOpenMenuKey(null)
                  onToggleComplete(task)
                }}
              >
                <IconCheck size={14} />
                <span>{task.phase === 'completed' ? '重新跟进' : '已完成'}</span>
              </button>
              <button type="button" className="drow-pop-item" onClick={() => onRename(task)}>
                <IconEditPen size={14} />
                <span>重命名</span>
              </button>
              <button type="button" className="drow-pop-item is-danger" onClick={() => onDelete(task)}>
                <IconTrash size={14} />
                <span>删除</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {linkedFollows.length > 0 && (
        <div className="affair-nested-follows">
          {linkedFollows.map((item) => (
            <div key={item.id} className="nested-follow-row">
              <button type="button" className="nested-follow-hit" onClick={() => onDiscussFollow(item)}>
                <IconChat size={14} className="followup-mini-ico" />
                <div className="followup-text-col">
                  {item.topic !== task.title && !item.id.startsWith('t-') && (
                    <span className="nested-follow-topic">{item.topic}</span>
                  )}
                  {!item.id.startsWith('t-') && item.missing && item.missing !== task.blockerNote && (
                    <span className="nested-follow-missing">{item.missing}</span>
                  )}
                  <span className="followup-timing">{followUpTimingText(item, followMode)}</span>
                </div>
              </button>
              <button
                type="button"
                className="text-muted-btn"
                onClick={() => onDismissFollow(item.id)}
                title="结束跟进"
              >
                结束
              </button>
            </div>
          ))}
        </div>
      )}

      {subTasks.length > 0 && (
        <div className="affair-subtasks">
          {subTasks.map((sub) => {
            const subDone = sub.phase === 'completed'
            return (
              <div key={sub.id} className="affair-subtask-row">
                <button
                  type="button"
                  className={`affair-checkbox is-sm${subDone ? ' is-checked' : ''}`}
                  disabled={busyTaskId === sub.id}
                  onClick={() => onToggleComplete(sub)}
                  aria-label={subDone ? '标记子事务未完成' : '标记子事务已完成'}
                >
                  {subDone && <IconCheck size={11} />}
                </button>
                <button type="button" className="affair-subtask-hit" onClick={() => onOpenDetail(sub)}>
                  <span className={subDone ? 'is-strike muted-text' : ''}>{sub.title}</span>
                </button>
                <span className={`phase-pill ${PHASE_BADGE[sub.phase].cls}`}>
                  {PHASE_BADGE[sub.phase].label}
                </span>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function ScheduleDetailModal({
  schedule,
  runs,
  messages,
  onClose,
  onEditInChat,
}: {
  schedule: Schedule
  runs: Array<{ id: string; scheduleId?: string | null; status: string; startedAt: number; error?: string }>
  messages: Array<{ runId: string | null; role: string; intermediate?: boolean; text: string }>
  onClose: () => void
  onEditInChat: (sc: Schedule) => void
}) {
  const notify = useStore((s) => s.notify)
  const [toggling, setToggling] = useState(false)
  const [runningNow, setRunningNow] = useState(false)
  const [showHistory, setShowHistory] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)

  const recentRuns = useMemo(
    () =>
      runs
        .filter((r) => r.scheduleId === schedule.id)
        .sort((a, b) => b.startedAt - a.startedAt)
        .slice(0, 8),
    [runs, schedule.id],
  )

  async function toggleEnabled() {
    if (toggling) return
    setToggling(true)
    try {
      await api(`/api/schedules/${schedule.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !schedule.enabled }),
      })
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '更新状态失败')
    } finally {
      setToggling(false)
    }
  }

  async function triggerNow() {
    if (runningNow) return
    setRunningNow(true)
    try {
      await api(`/api/schedules/${schedule.id}/run`, { method: 'POST' })
      notify('info', `已触发「${schedule.name}」立即执行`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '触发失败')
    } finally {
      setRunningNow(false)
    }
  }

  async function deleteSchedule() {
    try {
      await api(`/api/schedules/${schedule.id}`, { method: 'DELETE' })
      notify('info', `已删除定时任务「${schedule.name}」`)
      onClose()
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '删除失败')
    }
  }

  return (
    <div className="od-sheet-mask" onClick={onClose}>
      <div className="od-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="od-sheet-head">
          <div>
            <div className="genui-kicker-row">
              <span className={`phase-pill ${schedule.enabled ? 'is-running' : 'is-cancelled'}`}>
                {schedule.enabled ? '已预定' : '已暂停'}
              </span>
              <span className="genui-meta-text">
                执行端：本机守护进程{schedule.timeZone ? ` · ${schedule.timeZone}` : ''}
              </span>
            </div>
            <h3 className="od-sheet-title" style={{ marginTop: 4 }}>
              {schedule.name}
            </h3>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <IconX size={19} />
          </button>
        </div>

        <div className="od-sheet-body">
          {schedule.missedAt && (
            <div className="blocker" style={{ marginBottom: 12 }}>
              <IconAlert size={17} />
              <span>有漏跑记录（{formatShortDateTime(schedule.missedAt)}），守护进程恢复后将按新周期继续。</span>
            </div>
          )}

          {schedule.lastError && (
            <div className="blocker" style={{ marginBottom: 12 }}>
              <IconAlert size={17} />
              <span>最近执行异常：{schedule.lastError}</span>
            </div>
          )}

          <div className="od-group">
            <div className="od-row">
              <div className="row-main">
                <span className="row-title">已启用</span>
                <span className="row-sub">
                  {humanReadableCron(schedule.cron)}（<code className="mono">{schedule.cron}</code>）
                </span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={schedule.enabled}
                disabled={toggling}
                className="od-switch"
                onClick={() => void toggleEnabled()}
              >
                <span className="od-switch-knob" />
              </button>
            </div>

            <div className="od-row row-static">
              <span className="kv-label">下次执行</span>
              <span className="kv-value">{schedule.enabled ? formatShortDateTime(schedule.nextRunAt) : '已暂停'}</span>
            </div>
            <div className="od-row row-static">
              <span className="kv-label">上次执行</span>
              <span className="kv-value">
                {schedule.lastRunAt ? `${formatShortDateTime(schedule.lastRunAt)}（共 ${schedule.runCount} 次）` : '尚未执行'}
              </span>
            </div>
          </div>

          <h4 className="section-label" style={{ marginTop: 14 }}>
            执行指令
          </h4>
          <pre className="genui-code-preview">{schedule.prompt}</pre>

          {recentRuns.length > 0 && (
            <div style={{ marginTop: 12 }}>
              <button
                type="button"
                className="completed-toggle-btn"
                onClick={() => setShowHistory((v) => !v)}
              >
                <span>查看运行记录 ({recentRuns.length})</span>
                <IconChevron size={14} className={showHistory ? 'rot' : ''} />
              </button>

              {showHistory && (
                <div className="od-group" style={{ marginTop: 8 }}>
                  {recentRuns.map((r) => {
                    const reply = messages.find((m) => m.runId === r.id && m.role === 'assistant' && !m.intermediate)
                    return (
                      <div key={r.id} className="od-row row-static">
                        <div className="row-main">
                          <span className="row-title">
                            {formatShortDateTime(r.startedAt)} ·{' '}
                            {r.status === 'completed' ? '已完成' : r.status === 'running' ? '运行中' : '失败'}
                          </span>
                          <span className="row-sub od-truncate">
                            {r.error || reply?.text.replace(/\s+/g, ' ').slice(0, 80) || '无摘要'}
                          </span>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )}

          <div className="schedule-detail-actions" style={{ marginTop: 18 }}>
            <button type="button" className="btn-primary" onClick={() => onEditInChat(schedule)}>
              在聊天中编辑
            </button>
            <button type="button" className="btn-secondary" disabled={runningNow} onClick={() => void triggerNow()}>
              {runningNow ? <IconSpinner size={14} className="spin" /> : <IconPlay size={14} />}
              <span>{runningNow ? '运行中…' : '立即运行'}</span>
            </button>
            {confirmDelete ? (
              <button type="button" className="btn-danger" onClick={() => void deleteSchedule()}>
                确认删除
              </button>
            ) : (
              <button type="button" className="btn-secondary is-danger-text" onClick={() => setConfirmDelete(true)}>
                删除
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

const CRON_PRESETS = [
  { label: '每天早 8 点', cron: '0 8 * * *' },
  { label: '工作日 9:30', cron: '30 9 * * 1-5' },
  { label: '每天晚 21 点', cron: '0 21 * * *' },
  { label: '每 30 分钟', cron: '*/30 * * * *' },
] as const

function CreateAffairOrScheduleModal({
  onClose,
  defaultSessionId,
}: {
  onClose: () => void
  defaultSessionId: string | null
}) {
  const notify = useStore((s) => s.notify)
  const [kind, setKind] = useState<'affair' | 'schedule'>('schedule')
  const [title, setTitle] = useState('')
  const [detail, setDetail] = useState('')
  const [cron, setCron] = useState('0 8 * * *')
  const [saving, setSaving] = useState(false)

  async function submit() {
    if (!title.trim() || !detail.trim() || saving) return
    setSaving(true)
    try {
      if (kind === 'affair') {
        await api('/api/tasks', {
          method: 'POST',
          body: JSON.stringify({
            title: title.trim(),
            objective: detail.trim(),
            ...(defaultSessionId ? { sessionId: defaultSessionId } : {}),
          }),
        })
        notify('info', `已登记事务「${title.trim()}」`)
      } else {
        await api('/api/schedules', {
          method: 'POST',
          body: JSON.stringify({
            name: title.trim(),
            prompt: detail.trim(),
            cron: cron.trim(),
            enabled: true,
          }),
        })
        notify('info', `已创建周期任务「${title.trim()}」`)
      }
      onClose()
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '创建失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="od-sheet-mask" onClick={onClose}>
      <div className="od-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="od-sheet-head">
          <h3 className="od-sheet-title">新建追踪项</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <IconX size={19} />
          </button>
        </div>

        <div className="od-sheet-body">
          <div className="od-seg" style={{ margin: '0 0 14px' }}>
            <button
              type="button"
              aria-selected={kind === 'schedule'}
              className="od-seg-item"
              onClick={() => setKind('schedule')}
            >
              周期定时任务
            </button>
            <button
              type="button"
              aria-selected={kind === 'affair'}
              className="od-seg-item"
              onClick={() => setKind('affair')}
            >
              持续跟进事务
            </button>
          </div>

          <label className="field-block">
            <span className="field-label">{kind === 'schedule' ? '任务名称' : '事务标题'}</span>
            <input
              type="text"
              className="od-input"
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={kind === 'schedule' ? '例如：每日工作晨报汇总' : '例如：跟进下周家庭旅行机票预订'}
            />
          </label>

          {kind === 'schedule' && (
            <div className="field-block">
              <span className="field-label">执行周期（5 位 Cron）</span>
              <div className="preset-chips-row">
                {CRON_PRESETS.map((p) => (
                  <button
                    key={p.cron}
                    type="button"
                    className={`od-chip${cron === p.cron ? ' is-on' : ''}`}
                    onClick={() => setCron(p.cron)}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              <input
                type="text"
                className="od-input mono"
                value={cron}
                onChange={(e) => setCron(e.target.value)}
                placeholder="0 8 * * *"
              />
            </div>
          )}

          <label className="field-block">
            <span className="field-label">{kind === 'schedule' ? '到点让助手执行的指令' : '具体目标与说明'}</span>
            <textarea
              className="od-textarea"
              rows={3}
              value={detail}
              onChange={(e) => setDetail(e.target.value)}
              placeholder={
                kind === 'schedule'
                  ? '例如：检查今日待办事务与最新邮件重点，生成简短摘要发到主聊'
                  : '描述希望助手持续推进或适时跟进的目标…'
              }
            />
          </label>
        </div>

        <div className="od-sheet-foot">
          <button type="button" className="btn-secondary" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={saving || !title.trim() || !detail.trim() || (kind === 'schedule' && !cron.trim())}
            onClick={() => void submit()}
          >
            {saving ? '创建中…' : '创建'}
          </button>
        </div>
      </div>
    </div>
  )
}
