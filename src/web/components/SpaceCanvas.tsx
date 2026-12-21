import { useMemo, useState } from 'react'
import type { TaskPhase } from '../../shared/protocol'
import { api, timeAgo } from '../api'
import { useSegmentedSwipe } from '../gestures'
import { useStore, type ActiveSpace, type CapGroupKey, type MemSubKey, type SettingsSubKey } from '../store'
import { getThemePref } from '../theme'
import {
  IconAlert,
  IconBolt,
  IconCheck,
  IconCheckCircle,
  IconChevron,
  IconChevronLeft,
  IconEqualMenu,
  IconInfo,
  IconLock,
  IconMinusCircle,
  IconMoon,
  IconPlug,
  IconPlus,
  IconSmartphone,
  IconSpark,
  IconSpinner,
  IconX,
} from './Icons'
import { MemoryPanel, MEM_SUB_TITLE } from './MemoryPanel'
import { CAP_GROUP_META, ResourcePanel } from './ResourcePanel'
import { SchedulePanel } from './SchedulePanel'
import { SettingsSubView } from './SettingsSubView'
import { TaskPanel } from './TaskPanel'

const PHASE_LABEL: Record<TaskPhase, string> = {
  pending: '待安排',
  running: '进行中',
  blocked: '已阻塞',
  completed: '已完成',
  cancelled: '已停止',
}

/**
 * 独立渲染二级推入页（根据冻结的 `pushKey` 渲染，确保 iOS 右滑返回动画过程中内容零跳变）。
 */
export function SpaceSubpageView({ pushKey }: { pushKey: string }) {
  const openGoalDetail = useStore((s) => s.openGoalDetail)
  const setActive = useStore((s) => s.setActive)
  const setCapGroup = useStore((s) => s.setCapGroup)
  const setMemSub = useStore((s) => s.setMemSub)
  const tasks = useStore((s) => s.tasks)
  const resources = useStore((s) => s.resources)
  const notify = useStore((s) => s.notify)
  const [goalBusy, setGoalBusy] = useState(false)

  if (pushKey.startsWith('settings:')) {
    const subKey = pushKey.slice('settings:'.length) as SettingsSubKey
    return <SettingsSubView subKey={subKey} />
  }

  if (pushKey.startsWith('cap:')) {
    const group = pushKey.slice('cap:'.length) as CapGroupKey
    return (
      <main className="main space-canvas is-subpage">
        <header className="navbar">
          <div className="navbar-lead">
            <button type="button" className="icon-btn" onClick={() => setCapGroup(null)} aria-label="返回能力">
              <IconChevronLeft size={22} />
            </button>
          </div>
          <div className="navbar-main">
            <h1 className="navbar-title">{CAP_GROUP_META[group].label}</h1>
          </div>
        </header>
        <div className="space-scroll">
          <div className="space-inner">
            <ResourcePanel subGroup={group} onSelectGroup={setCapGroup} />
          </div>
        </div>
      </main>
    )
  }

  if (pushKey.startsWith('mem:')) {
    const sub = pushKey.slice('mem:'.length) as MemSubKey
    return (
      <main className="main space-canvas is-subpage">
        <header className="navbar">
          <div className="navbar-lead">
            <button type="button" className="icon-btn" onClick={() => setMemSub(null)} aria-label="返回记忆">
              <IconChevronLeft size={22} />
            </button>
          </div>
          <div className="navbar-main">
            <h1 className="navbar-title">{MEM_SUB_TITLE[sub]}</h1>
          </div>
        </header>
        <div className="space-scroll">
          <div className="space-inner">
            <MemoryPanel subKey={sub} onSelectSub={setMemSub} />
          </div>
        </div>
      </main>
    )
  }

  if (pushKey.startsWith('goal:')) {
    const goalId = pushKey.slice('goal:'.length)
    const goal = tasks[goalId]
    if (!goal) {
      return (
        <main className="main space-canvas is-subpage">
          <header className="navbar">
            <button type="button" className="icon-btn" onClick={() => openGoalDetail(null)} aria-label="返回目标列表">
              <IconChevronLeft size={22} />
            </button>
            <div className="navbar-main">
              <h1 className="navbar-title">事务详情</h1>
            </div>
          </header>
          <div className="space-scroll">
            <div className="space-inner">
              <div className="empty-sm">
                <p className="empty-title">未找到该事务</p>
                <button type="button" className="btn-secondary" onClick={() => openGoalDetail(null)}>
                  返回目标列表
                </button>
              </div>
            </div>
          </div>
        </main>
      )
    }

    const resName = goal.resourceId ? (resources[goal.resourceId]?.name ?? goal.resourceId) : '自动调度'
    const totalTokens = (goal.usage?.tokenIn ?? 0) + (goal.usage?.tokenOut ?? 0)
    const maxSteps = goal.allocation?.maxSteps ?? 12
    const usedSteps = goal.usage?.steps ?? (goal.phase === 'completed' ? maxSteps : 1)
    const pct = goal.phase === 'completed' ? 100 : Math.min(95, Math.round((usedSteps / Math.max(1, maxSteps)) * 100))

    async function patchGoal(phase: TaskPhase) {
      if (goalBusy || !goal) return
      setGoalBusy(true)
      try {
        await api(`/api/tasks/${goal.id}`, { method: 'PATCH', body: JSON.stringify({ phase }) })
        notify('info', phase === 'cancelled' ? '已停止该目标' : '已更新状态')
      } catch (err) {
        notify('error', err instanceof Error ? err.message : '更新失败')
      } finally {
        setGoalBusy(false)
      }
    }

    return (
      <main className="main space-canvas is-subpage">
        <header className="navbar">
          <div className="navbar-lead">
            <button type="button" className="icon-btn" onClick={() => openGoalDetail(null)} aria-label="返回目标列表">
              <IconChevronLeft size={22} />
            </button>
          </div>
          <div className="navbar-main">
            <h1 className="navbar-title">事务</h1>
            <p className="navbar-sub od-truncate">{goal.title}</p>
          </div>
        </header>

        <div className="space-scroll">
          <div className="space-inner">
            <div className={`detail-hero${goal.phase === 'blocked' ? ' is-needs' : ''}`}>
              <div className="detail-status">
                {goal.phase === 'running' ? (
                  <IconSpinner size={20} className="spin" />
                ) : goal.phase === 'completed' ? (
                  <IconCheckCircle size={20} />
                ) : goal.phase === 'blocked' ? (
                  <IconLock size={19} />
                ) : (
                  <IconMinusCircle size={20} />
                )}
                <span>{PHASE_LABEL[goal.phase]}</span>
              </div>
              <h2 className="detail-h2">{goal.title}</h2>
              <p className="detail-meta">{goal.objective}</p>
              <div className="meter" aria-label={`进度 ${pct}%`}>
                <div className="meter-fill" style={{ width: `${pct}%` }} />
              </div>
            </div>

            {goal.blockerNote && (
              <div className="blocker">
                <IconAlert size={20} />
                <span>{goal.blockerNote}</span>
              </div>
            )}

            <h3 className="section-label">调度与消耗</h3>
            <div className="od-group kv">
              <div className="od-row row-static">
                <span className="kv-label">执行资源</span>
                <span className="kv-value">{resName}</span>
              </div>
              <div className="od-row row-static">
                <span className="kv-label">算力档位</span>
                <span className="kv-value">{goal.allocation?.modelTier ?? '均衡'}</span>
              </div>
              <div className="od-row row-static">
                <span className="kv-label">累计步数</span>
                <span className="kv-value">
                  {goal.usage?.steps ?? 0} / {maxSteps} 步
                </span>
              </div>
              {totalTokens > 0 && (
                <div className="od-row row-static">
                  <span className="kv-label">Token 消耗</span>
                  <span className="kv-value">{totalTokens.toLocaleString()}</span>
                </div>
              )}
              <div className="od-row row-static">
                <span className="kv-label">最近更新</span>
                <span className="kv-value">{timeAgo(goal.updatedAt)}</span>
              </div>
            </div>

            {goal.allocation?.rationale && (
              <>
                <h3 className="section-label">调度依据</h3>
                <div className="sop">{goal.allocation.rationale}</div>
              </>
            )}
          </div>
        </div>

        <footer className="action-bar cols-2">
          {goal.sessionId && (
            <button type="button" className="btn-secondary" onClick={() => setActive(goal.sessionId)}>
              进入所属对话
            </button>
          )}
          {goal.phase === 'running' || goal.phase === 'pending' || goal.phase === 'blocked' ? (
            <button
              type="button"
              className="btn-danger"
              disabled={goalBusy}
              onClick={() => void patchGoal('cancelled')}
            >
              停止目标
            </button>
          ) : (
            <button
              type="button"
              className="btn-primary"
              disabled={goalBusy}
              onClick={() => void patchGoal('pending')}
            >
              重新开启
            </button>
          )}
        </footer>
      </main>
    )
  }

  return null
}

/**
 * 渲染一级根空间（目标 / 能力 / 设置），在推入二级页期间常驻在底层以提供 iOS 原生视差与滚动位置保持。
 */
export function SpaceCanvas({ space: spaceProp }: { space?: ActiveSpace }) {
  const storeSpace = useStore((s) => s.activeSpace)
  const activeSpace = spaceProp ?? storeSpace
  const setActiveSpace = useStore((s) => s.setActiveSpace)
  const openSettings = useStore((s) => s.openSettings)
  const setCapGroup = useStore((s) => s.setCapGroup)
  const setMemSub = useStore((s) => s.setMemSub)
  const toggleMobileDrawer = useStore((s) => s.toggleMobileDrawer)
  const toggleSidebarCollapsed = useStore((s) => s.toggleSidebarCollapsed)
  const tasks = useStore((s) => s.tasks)
  const schedules = useStore((s) => s.schedules)
  const resources = useStore((s) => s.resources)
  const approvals = useStore((s) => s.approvals)
  const settings = useStore((s) => s.settings)
  const meta = useStore((s) => s.meta)
  const connected = useStore((s) => s.connected)
  const notify = useStore((s) => s.notify)

  const [addingSchedTrigger, setAddingSchedTrigger] = useState(0)

  const isGoalsSpace = activeSpace === 'goals' || activeSpace === 'automations'
  const isCapsSpace = activeSpace === 'capabilities' || activeSpace === 'memory'

  const goalsSwipeRef = useSegmentedSwipe({
    enabled: isGoalsSpace,
    index: activeSpace === 'automations' ? 1 : 0,
    onSelectIndex: (idx) => setActiveSpace(idx === 1 ? 'automations' : 'goals'),
  })

  const capsSwipeRef = useSegmentedSwipe({
    enabled: isCapsSpace,
    index: activeSpace === 'memory' ? 1 : 0,
    onSelectIndex: (idx) => setActiveSpace(idx === 1 ? 'memory' : 'capabilities'),
  })

  const pendingApprovals = useMemo(
    () =>
      Object.values(approvals)
        .filter((a) => a.status === 'pending')
        .sort((a, b) => b.createdAt - a.createdAt),
    [approvals],
  )

  if (activeSpace === 'chat') return null

  function handleMenuClick() {
    if (window.innerWidth <= 860) toggleMobileDrawer('sidebar')
    else toggleSidebarCollapsed()
  }

  async function decideApproval(id: string, decision: 'approved' | 'denied') {
    try {
      await api(`/api/approvals/${id}`, { method: 'POST', body: JSON.stringify({ decision }) })
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '提交审批失败')
    }
  }

  // ---------- 1. 目标一级页：事务 | 定时 ----------
  if (isGoalsSpace) {
    const isSchedules = activeSpace === 'automations'
    const runningTasks = Object.values(tasks).filter((t) => t.phase === 'running').length
    const activeSchedules = Object.values(schedules).filter((s) => s.enabled).length
    const subText = isSchedules
      ? `${activeSchedules} 个定时启用 · 共 ${Object.keys(schedules).length} 个`
      : runningTasks > 0
        ? `${runningTasks} 件事进行中 · 共 ${Object.keys(tasks).length} 件`
        : `共 ${Object.keys(tasks).length} 件事`

    return (
      <main className="main space-canvas">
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
              <h1 className="navbar-title">目标</h1>
              <p className="navbar-sub">{subText}</p>
            </div>
            <div className="navbar-trail">
              <button
                type="button"
                className="icon-btn"
                aria-label={isSchedules ? '新建定时任务' : '交办新事务'}
                title={isSchedules ? '新建定时任务' : '交办新事务'}
                onClick={() => {
                  if (isSchedules) setAddingSchedTrigger((n) => n + 1)
                  else setActiveSpace('chat')
                }}
              >
                <IconPlus size={22} />
              </button>
            </div>
          </div>

          <div className="od-seg" role="tablist" aria-label="目标类型">
            <button
              type="button"
              role="tab"
              aria-selected={!isSchedules}
              className="od-seg-item"
              onClick={() => setActiveSpace('goals')}
            >
              事务
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={isSchedules}
              className="od-seg-item"
              onClick={() => setActiveSpace('automations')}
            >
              定时
            </button>
          </div>
        </header>

        <div ref={goalsSwipeRef} className="space-scroll">
          <div className="space-inner">
            {!isSchedules && pendingApprovals.length > 0 && (
              <div className="approval-stack">
                {pendingApprovals.map((a) => (
                  <div key={a.id} className="approval-card">
                    <div className="approval-tag">
                      <IconAlert size={15} />
                      <span>等你确认</span>
                    </div>
                    <strong className="approval-title">{a.title}</strong>
                    {a.detail && <pre className="approval-detail">{a.detail}</pre>}
                    <div className="approval-actions">
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => void decideApproval(a.id, 'denied')}
                      >
                        <IconX size={14} /> 拒绝
                      </button>
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={() => void decideApproval(a.id, 'approved')}
                      >
                        <IconCheck size={14} /> 允许执行
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {!isSchedules ? <TaskPanel /> : <SchedulePanel openAddSignal={addingSchedTrigger} />}
          </div>
        </div>
      </main>
    )
  }

  // ---------- 2. 能力一级页：能力 | 记忆 ----------
  if (isCapsSpace) {
    const isMemory = activeSpace === 'memory'
    const allRes = Object.values(resources)
    const onlineRes = allRes.filter((r) => r.online).length

    return (
      <main className="main space-canvas">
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
              <h1 className="navbar-title">能力</h1>
              <p className="navbar-sub">
                {isMemory ? '灵魂人设、习惯事实与自动固化的技能流程' : `${onlineRes} / ${allRes.length} 项可用`}
              </p>
            </div>
          </div>

          <div className="od-seg" role="tablist" aria-label="能力与记忆">
            <button
              type="button"
              role="tab"
              aria-selected={!isMemory}
              className="od-seg-item"
              onClick={() => setActiveSpace('capabilities')}
            >
              能力
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={isMemory}
              className="od-seg-item"
              onClick={() => setActiveSpace('memory')}
            >
              记忆
            </button>
          </div>
        </header>

        <div ref={capsSwipeRef} className="space-scroll">
          <div className="space-inner">
            {!isMemory ? (
              <ResourcePanel subGroup={null} onSelectGroup={setCapGroup} />
            ) : (
              <MemoryPanel subKey={null} onSelectSub={setMemSub} />
            )}
          </div>
        </div>
      </main>
    )
  }

  // ---------- 3. 设置一级列表 ----------
  const budgetLabel =
    { saver: '省钱', balanced: '均衡', max: '全力' }[settings?.budgetPreset ?? meta?.budgetPreset ?? 'balanced'] ??
    '均衡'
  const modelVal = settings?.models?.length
    ? settings.models.length === 1
      ? settings.models[0]!.name || settings.models[0]!.model
      : `${settings.models.length} 个`
    : meta?.ready
      ? meta.model
      : '未连接'
  const extCount = settings?.externalServers?.length ?? 0
  const themeLabel = { light: '浅色', dark: '深色', auto: '跟随系统' }[getThemePref()]

  return (
    <main className="main space-canvas">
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
            <h1 className="navbar-title">设置</h1>
            <p className="navbar-sub">
              {connected && (settings?.ready ?? meta?.ready)
                ? `已连接 ${settings?.models?.length || 1} 个模型 · ${budgetLabel}档`
                : '等待接入大脑'}
            </p>
          </div>
        </div>
      </header>

      <div className="space-scroll">
        <div className="space-inner">
          <div className="od-group list-top">
            <button type="button" className="od-row row-button entry-row" onClick={() => openSettings('models')}>
              <span className="row-lead">
                <IconSpark size={20} />
              </span>
              <span className="row-main">
                <span className="row-title">大脑与模型</span>
              </span>
              <span className="row-trail">
                <span className="row-value">{modelVal}</span>
                <IconChevron size={16} />
              </span>
            </button>

            <button type="button" className="od-row row-button entry-row" onClick={() => openSettings('workspace')}>
              <span className="row-lead">
                <IconBolt size={20} />
              </span>
              <span className="row-main">
                <span className="row-title">预算与审批</span>
              </span>
              <span className="row-trail">
                <span className="row-value">{budgetLabel}</span>
                <IconChevron size={16} />
              </span>
            </button>

            <button type="button" className="od-row row-button entry-row" onClick={() => openSettings('external')}>
              <span className="row-lead">
                <IconPlug size={20} />
              </span>
              <span className="row-main">
                <span className="row-title">外部服务与设备</span>
              </span>
              <span className="row-trail">
                <span className="row-value">{extCount ? `${extCount} 项` : '无'}</span>
                <IconChevron size={16} />
              </span>
            </button>

            <button type="button" className="od-row row-button entry-row" onClick={() => openSettings('mobile')}>
              <span className="row-lead">
                <IconSmartphone size={20} />
              </span>
              <span className="row-main">
                <span className="row-title">移动端连接</span>
              </span>
              <span className="row-trail">
                <span className="row-value">{settings?.lanEnabled ? '局域网已开' : '仅本机'}</span>
                <IconChevron size={16} />
              </span>
            </button>

            <button type="button" className="od-row row-button entry-row" onClick={() => openSettings('appearance')}>
              <span className="row-lead">
                <IconMoon size={20} />
              </span>
              <span className="row-main">
                <span className="row-title">外观</span>
              </span>
              <span className="row-trail">
                <span className="row-value">{themeLabel}</span>
                <IconChevron size={16} />
              </span>
            </button>

            <button type="button" className="od-row row-button entry-row" onClick={() => openSettings('about')}>
              <span className="row-lead">
                <IconInfo size={20} />
              </span>
              <span className="row-main">
                <span className="row-title">关于</span>
              </span>
              <span className="row-trail">
                <span className="row-value">{settings?.version ?? meta?.version ?? 'Telos'}</span>
                <IconChevron size={16} />
              </span>
            </button>
          </div>
        </div>
      </div>
    </main>
  )
}
