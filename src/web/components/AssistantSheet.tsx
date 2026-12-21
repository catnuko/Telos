import { useEffect, useMemo, useState } from 'react'
import type {
  BudgetPreset,
  ConnectedClientView,
  LiveBrowserState,
  Schedule,
  SettingsState,
  TaskPhase,
} from '../../shared/protocol'
import { api, timeAgo } from '../api'
import { scheduleList, taskList, useStore, type AssistantMenuTab } from '../store'
import { TelosCompanion, useCompanionMood } from './Companion'
import {
  IconAlert,
  IconBook,
  IconCheckCircle,
  IconChevron,
  IconClipboard,
  IconClock,
  IconEditPen,
  IconExpandDiag,
  IconFingerprint,
  IconLock,
  IconMinusCircle,
  IconMonitor,
  IconPlus,
  IconRefresh,
  IconSettings,
  IconShare,
  IconShieldCheck,
  IconSmartphone,
  IconSpark,
  IconSpinner,
  IconX,
  TelosOrb,
} from './Icons'

const BUDGET_ITEMS: Array<{ value: BudgetPreset; label: string; hint: string }> = [
  { value: 'saver', label: '省钱档', hint: '低耗快速' },
  { value: 'balanced', label: '均衡档', hint: '智能调配' },
  { value: 'max', label: '全力档', hint: '最强推理' },
]

const PHASE_META: Record<TaskPhase, { label: string; cls: string }> = {
  pending: { label: '待安排', cls: 'is-muted' },
  running: { label: '进行中', cls: 'is-run' },
  blocked: { label: '需处理', cls: 'is-bad' },
  completed: { label: '已完成', cls: 'is-ok' },
  cancelled: { label: '已停止', cls: 'is-muted' },
}

export function AssistantSheet() {
  const open = useStore((s) => s.assistantSheetOpen)
  const close = useStore((s) => s.closeAssistantSheet)
  const tab = useStore((s) => s.assistantMenuTab)
  const setTab = useStore((s) => s.setAssistantMenuTab)
  const assistantName = useStore((s) => s.assistantName)
  const setAssistantName = useStore((s) => s.setAssistantName)
  const connected = useStore((s) => s.connected)
  const settings = useStore((s) => s.settings)
  const meta = useStore((s) => s.meta)
  const tasks = useStore((s) => s.tasks)
  const approvals = useStore((s) => s.approvals)
  const schedules = useStore((s) => s.schedules)
  const resources = useStore((s) => s.resources)
  const liveBrowser = useStore((s) => s.liveBrowser)
  const setLiveBrowser = useStore((s) => s.setLiveBrowser)
  const setLiveWorkspaceOpen = useStore((s) => s.setLiveWorkspaceOpen)
  const openSettings = useStore((s) => s.openSettings)
  const setActiveSpace = useStore((s) => s.setActiveSpace)
  const setActive = useStore((s) => s.setActive)
  const openGoalDetail = useStore((s) => s.openGoalDetail)
  const notify = useStore((s) => s.notify)

  const { mood, triggerHappy } = useCompanionMood()
  const [editingName, setEditingName] = useState(false)
  const [nameDraft, setNameDraft] = useState(assistantName)
  const [devices, setDevices] = useState<ConnectedClientView[]>([])
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setNameDraft(assistantName)
  }, [assistantName])

  useEffect(() => {
    if (!open) {
      setEditingName(false)
      return
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, close])

  useEffect(() => {
    if (!open) return
    void api<LiveBrowserState>('/api/live/browser')
      .then(setLiveBrowser)
      .catch(() => undefined)
    void api<{ devices: ConnectedClientView[] }>('/api/devices')
      .then((res) => setDevices(res.devices ?? []))
      .catch(() => undefined)
  }, [open, tab, setLiveBrowser])

  const allTasks = useMemo(() => taskList(tasks).slice(0, 6), [tasks])
  const pendingApprovalList = useMemo(
    () => Object.values(approvals).filter((a) => a.status === 'pending'),
    [approvals],
  )
  const allSchedules = useMemo(() => scheduleList(schedules).slice(0, 8), [schedules])
  const skillCount = useMemo(
    () => Object.values(resources).filter((r) => r.kind === 'skill').length,
    [resources],
  )

  if (!open) return null

  const isReady = Boolean(connected && (settings?.ready ?? meta?.ready ?? true))
  const currentPreset: BudgetPreset = settings?.budgetPreset ?? meta?.budgetPreset ?? 'balanced'
  const currentApproval = settings?.approval ?? meta?.approval ?? 'ask'
  const isBrowserActive = Boolean(liveBrowser?.active)
  const isUserTakeover = liveBrowser?.controlMode === 'user'
  const runningCount = allTasks.filter((t) => t.phase === 'running').length

  const stateText = !connected
    ? '离线 · 重连中'
    : !isReady
      ? '等待接入大脑'
      : mood === 'thinking' || mood === 'talking' || runningCount > 0
        ? '在线 · 思考中'
        : '在线'

  const menuTabs: Array<{ id: AssistantMenuTab; label: string; icon: React.ReactNode; hasDot?: boolean }> = [
    {
      id: 'tasks',
      label: '事务与日志',
      icon: <IconClipboard size={20} />,
      hasDot: runningCount > 0,
    },
    {
      id: 'guard',
      label: '安全护栏',
      icon: <IconShieldCheck size={20} />,
      hasDot: pendingApprovalList.length > 0,
    },
    {
      id: 'browser',
      label: '实时浏览器',
      icon: <IconMonitor size={20} />,
      hasDot: isBrowserActive,
    },
    {
      id: 'schedules',
      label: '定时自动化',
      icon: <IconClock size={20} />,
    },
    {
      id: 'identity',
      label: '设备与记忆',
      icon: <IconFingerprint size={20} />,
    },
  ]

  function saveName() {
    const clean = nameDraft.trim().slice(0, 18) || '小海豚'
    setAssistantName(clean)
    setEditingName(false)
    void api<{ ok: boolean; assistantName: string }>('/api/persona/name', {
      method: 'POST',
      body: JSON.stringify({ name: clean }),
    }).catch(() => undefined)
    notify('info', `现在它叫「${clean}」`)
  }

  async function updateGuardrail(patch: { budgetPreset?: BudgetPreset; approval?: 'ask' | 'auto' }) {
    if (busy) return
    setBusy(true)
    try {
      const next = await api<SettingsState>('/api/settings', {
        method: 'POST',
        body: JSON.stringify(patch),
      })
      useStore.getState().setSettings(next)
      const curMeta = useStore.getState().meta
      if (curMeta) {
        useStore.setState({
          meta: { ...curMeta, budgetPreset: next.budgetPreset, approval: next.approval },
        })
      }
      if (patch.budgetPreset) {
        const label = BUDGET_ITEMS.find((b) => b.value === patch.budgetPreset)?.label ?? ''
        notify('info', `默认资源档位：${label}`)
      }
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '更新失败')
    } finally {
      setBusy(false)
    }
  }

  async function toggleSchedule(sc: Schedule) {
    try {
      await api(`/api/schedules/${sc.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !sc.enabled }),
      })
      notify('info', !sc.enabled ? `已启用「${sc.name}」` : `已暂停「${sc.name}」`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '切换定时任务失败')
    }
  }

  const onlineDevices = devices.filter((d) => d.online)
  const modelSummary = settings?.models?.length
    ? settings.models.length === 1
      ? settings.models[0]!.name || settings.models[0]!.model
      : `${settings.models.filter((m) => m.enabled).length} 个在线`
    : meta?.ready
      ? meta.model
      : '未连接'

  return (
    <div className="assistant-sheet-mask" onClick={close}>
      <section
        className="assistant-sheet is-assistant"
        onClick={(e) => e.stopPropagation()}
        aria-label="助手信息与工作台"
      >
        <div className="sheet-grip" aria-hidden="true" />
        <div className="as-top-bar">
          <button type="button" className="icon-btn as-close-btn" onClick={close} aria-label="关闭助手面板">
            <IconX size={20} />
          </button>
        </div>

        {/* 固定上半区：居中形象头像 + 铅笔改名徽标 + 在线状态（切换 Tab 时绝不重排跳动） */}
        <div className="as-hero">
          <button
            type="button"
            className="as-share-btn"
            onClick={() => openSettings('mobile')}
            title="移动端扫码配对"
            aria-label="移动端扫码配对"
          >
            <IconShare size={18} />
          </button>

          <div className="as-avatar-box">
            <span className="as-avatar-ring">
              <TelosCompanion mood={mood} size={84} interactive onInteract={triggerHappy} />
            </span>
            <button
              type="button"
              className="as-edit-badge"
              onClick={() => setEditingName((v) => !v)}
              title="修改助手名字"
              aria-label="修改助手名字"
            >
              <IconEditPen size={14} />
            </button>
          </div>

          {editingName ? (
            <form
              className="as-name-form"
              onSubmit={(e) => {
                e.preventDefault()
                saveName()
              }}
            >
              <input
                className="as-name-input"
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                maxLength={18}
                autoFocus
                aria-label="助手昵称"
              />
              <button type="submit" className="as-name-save">
                保存
              </button>
            </form>
          ) : (
            <button
              type="button"
              className="as-name-btn"
              onClick={() => setEditingName(true)}
              title="点按修改昵称"
            >
              {assistantName}
            </button>
          )}

          <span className="as-state">
            <span className={`dot ${isReady ? 'dot-ok' : 'dot-off'}`} />
            <span>{stateText}</span>
          </span>
        </div>

        {/* 固定胶囊图标 Tab 栏 */}
        <nav className="assistant-menu-bar as-tabs" role="tablist" aria-label="助手功能菜单">
          {menuTabs.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              aria-label={item.label}
              title={item.label}
              className={`as-tab${tab === item.id ? ' is-on' : ''}`}
              onClick={() => setTab(item.id)}
            >
              <span className="as-tab-ico">
                {item.icon}
                {item.hasDot && <i className="as-tab-dot" />}
              </span>
            </button>
          ))}
        </nav>

        {/* 独立无滚动条内滚舞台区：底部胶囊轻按钮稳稳托底 */}
        <div className="as-stage">
          {tab === 'tasks' && (
            <>
              <p className="as-desc">每一次工具调用都经过护栏审查并写入审计日志，包括待确认与被拦截的操作。</p>
              {allTasks.length === 0 ? (
                <div className="empty-sm">
                  <span className="empty-ico">
                    <IconClipboard size={28} />
                  </span>
                  <p className="empty-title">暂无运行记录</p>
                  <p className="empty-text">直接在对话里交代目标，执行过程会实时记在这里。</p>
                </div>
              ) : (
                <div className="od-group">
                  {allTasks.slice(0, 4).map((t) => {
                    const pm = PHASE_META[t.phase]
                    return (
                      <button
                        key={t.id}
                        type="button"
                        className={`od-row row-button${t.phase === 'blocked' ? ' row-alert' : ''}`}
                        onClick={() => openGoalDetail(t.id)}
                      >
                        <span className={`status-ico ${pm.cls}`}>
                          {t.phase === 'running' ? (
                            <IconSpinner size={20} className="spin" />
                          ) : t.phase === 'completed' ? (
                            <IconCheckCircle size={20} />
                          ) : t.phase === 'blocked' ? (
                            <IconLock size={19} />
                          ) : t.phase === 'cancelled' ? (
                            <IconMinusCircle size={20} />
                          ) : (
                            <IconAlert size={20} />
                          )}
                        </span>
                        <span className="row-main">
                          <span className="row-title od-truncate">{t.title}</span>
                          <span className="row-sub od-truncate">
                            {pm.label} · {timeAgo(t.updatedAt)}
                          </span>
                        </span>
                        <span className="row-trail">
                          <IconChevron size={16} />
                        </span>
                      </button>
                    )
                  })}
                </div>
              )}
              <div className="as-pill-wrap">
                <button type="button" className="as-pill-btn" onClick={() => setActiveSpace('goals')}>
                  <IconRefresh size={15} />
                  <span>查看全部记录</span>
                </button>
              </div>
            </>
          )}

          {tab === 'guard' && (
            <>
              <p className="as-desc">新交办的事按默认档位分配模型算力；涉及写文件、命令或超预算时按护栏规则审查。</p>
              {pendingApprovalList.length > 0 && (
                <button
                  type="button"
                  className="inbox-bar is-inline"
                  onClick={() => {
                    const first = pendingApprovalList[0]
                    if (first?.sessionId) setActive(first.sessionId)
                    else setActiveSpace('goals')
                    close()
                  }}
                >
                  <span className="inbox-ico">
                    <IconAlert size={20} />
                  </span>
                  <span className="inbox-text">有 {pendingApprovalList.length} 项敏感操作正等你确认</span>
                  <span className="inbox-go">
                    <span>去处理</span>
                    <IconChevron size={15} />
                  </span>
                </button>
              )}

              <div className="as-tier-bar" role="radiogroup" aria-label="默认资源档位">
                {BUDGET_ITEMS.map((b) => (
                  <button
                    key={b.value}
                    type="button"
                    role="radio"
                    aria-checked={currentPreset === b.value}
                    className="as-tier-btn"
                    disabled={busy}
                    onClick={() => void updateGuardrail({ budgetPreset: b.value })}
                  >
                    <strong>{b.label}</strong>
                    <span>{b.hint}</span>
                  </button>
                ))}
              </div>

              <div className="od-group">
                <div className="od-row row-static">
                  <span className="row-main">
                    <span className="row-title">写文件与命令前先问我</span>
                    <span className="row-sub">改动本地文件或运行敏感命令前需你允许</span>
                  </span>
                  <span className="row-trail">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={currentApproval === 'ask'}
                      aria-label="写文件与命令前先问我"
                      className="od-switch"
                      disabled={busy}
                      onClick={() => void updateGuardrail({ approval: currentApproval === 'ask' ? 'auto' : 'ask' })}
                    >
                      <span className="switch-track">
                        <span className="switch-knob" />
                      </span>
                    </button>
                  </span>
                </div>
                <div className="od-row row-static">
                  <span className="row-main">
                    <span className="row-title">超出预算升级模型先问我</span>
                    <span className="row-sub">任务复杂需升级高消耗模型或步数时先询问</span>
                  </span>
                  <span className="row-trail">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={currentPreset !== 'max'}
                      aria-label="超出预算升级模型先问我"
                      className="od-switch"
                      disabled={busy}
                      onClick={() =>
                        void updateGuardrail({ budgetPreset: currentPreset === 'max' ? 'balanced' : 'max' })
                      }
                    >
                      <span className="switch-track">
                        <span className="switch-knob" />
                      </span>
                    </button>
                  </span>
                </div>
              </div>

              <div className="as-pill-wrap">
                <button type="button" className="as-pill-btn" onClick={() => setActiveSpace('memory')}>
                  <IconBook size={15} />
                  <span>编辑灵魂与提示词</span>
                </button>
              </div>
            </>
          )}

          {tab === 'browser' && (
            <>
              <p className="as-desc">助手访问动态网页或核对资料时，你可以在这里实时查看画面，并随时接管操作权。</p>
              <div
                className="as-browser-card"
                role="button"
                tabIndex={0}
                onClick={() => setLiveWorkspaceOpen(true, 'browser')}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    setLiveWorkspaceOpen(true, 'browser')
                  }
                }}
              >
                <div className="as-browser-top">
                  <span>Telos · 内置实时浏览器</span>
                  <span className={`as-browser-pill${isUserTakeover ? ' is-user' : ''}`}>
                    {isBrowserActive ? (isUserTakeover ? '● 你已接管画面' : '● 画面运行中') : '● 待命就绪'}
                  </span>
                </div>
                <div className="as-browser-win">
                  <div className="as-browser-bar">
                    <span className="as-tl r" />
                    <span className="as-tl y" />
                    <span className="as-tl g" />
                    <span className="as-browser-url">
                      {isBrowserActive && liveBrowser?.url ? liveBrowser.url : '实时浏览器就绪'}
                    </span>
                  </div>
                  <div className="as-browser-screen">
                    {isBrowserActive ? (
                      <img
                        src={`/api/live/browser/frame?seq=${liveBrowser?.frameSeq ?? 0}`}
                        alt={liveBrowser?.title || '实时浏览器画面'}
                        className="as-browser-live-img"
                      />
                    ) : (
                      <>
                        <TelosOrb size={42} />
                        <strong>实时画面流就绪 · 随时点按接管</strong>
                        <span>当助手打开网页时将在此同步投射实时帧</span>
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div className="as-pill-wrap">
                <button
                  type="button"
                  className={`as-pill-btn${isUserTakeover ? ' is-accent' : ''}`}
                  onClick={() => setLiveWorkspaceOpen(true, 'browser')}
                >
                  <span>{isUserTakeover ? '继续接管浏览器' : '打开浏览器'}</span>
                  <IconExpandDiag size={14} />
                </button>
              </div>
            </>
          )}

          {tab === 'schedules' && (
            <>
              <p className="as-desc">按设定的时间周期自动唤醒助手执行早报、巡检或持续追踪，关掉界面也会准时运行。</p>
              {allSchedules.length === 0 ? (
                <div className="empty-sm">
                  <span className="empty-ico">
                    <IconClock size={28} />
                  </span>
                  <p className="empty-title">还没有定时任务</p>
                  <p className="empty-text">在聊天里说「每天早上 9 点帮我汇总待办」即可创建。</p>
                </div>
              ) : (
                <div className="od-group">
                  {allSchedules.map((sc) => (
                    <div key={sc.id} className={`od-row row-static${sc.enabled ? '' : ' row-off'}`}>
                      <button
                        type="button"
                        className="row-main row-hit"
                        onClick={() => setActiveSpace('automations')}
                      >
                        <span className="row-title od-truncate">{sc.name}</span>
                        <span className="row-sub mono od-truncate">{sc.cron}</span>
                      </button>
                      <span className="row-trail">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={sc.enabled}
                          aria-label={sc.name}
                          className="od-switch"
                          onClick={() => void toggleSchedule(sc)}
                        >
                          <span className="switch-track">
                            <span className="switch-knob" />
                          </span>
                        </button>
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <div className="as-pill-wrap">
                <button type="button" className="as-pill-btn" onClick={() => setActiveSpace('automations')}>
                  <IconPlus size={15} />
                  <span>管理定时任务</span>
                </button>
              </div>
            </>
          )}

          {tab === 'identity' && (
            <>
              <p className="as-desc">管理当前局域网配对终端、已接入的大脑模型，以及助手持续演进的灵魂偏好与长期记忆。</p>
              <div className="od-group">
                <button type="button" className="od-row row-button" onClick={() => openSettings('mobile')}>
                  <span className="row-lead">
                    <IconSmartphone size={20} />
                  </span>
                  <span className="row-main">
                    <span className="row-title">已连接终端</span>
                    <span className="row-sub od-truncate">
                      {onlineDevices.length > 0
                        ? onlineDevices.map((d) => d.name).slice(0, 2).join(' · ')
                        : '本机在线 · 点击扫码配对手机'}
                    </span>
                  </span>
                  <span className="row-trail">
                    <span className="row-value">{onlineDevices.length || 1} 台在线</span>
                    <IconChevron size={16} />
                  </span>
                </button>

                <button type="button" className="od-row row-button" onClick={() => openSettings('models')}>
                  <span className="row-lead">
                    <IconSpark size={20} />
                  </span>
                  <span className="row-main">
                    <span className="row-title">大脑与模型</span>
                  </span>
                  <span className="row-trail">
                    <span className="row-value">{modelSummary}</span>
                    <IconChevron size={16} />
                  </span>
                </button>

                <button type="button" className="od-row row-button" onClick={() => setActiveSpace('memory')}>
                  <span className="row-lead">
                    <IconBook size={20} />
                  </span>
                  <span className="row-main">
                    <span className="row-title">灵魂与长期记忆</span>
                  </span>
                  <span className="row-trail">
                    <span className="row-value">{skillCount > 0 ? `${skillCount} 项技能` : '点击编辑'}</span>
                    <IconChevron size={16} />
                  </span>
                </button>
              </div>

              <div className="as-pill-wrap">
                <button type="button" className="as-pill-btn" onClick={() => setActiveSpace('settings')}>
                  <IconSettings size={15} />
                  <span>打开完整设置</span>
                </button>
              </div>
            </>
          )}
        </div>
      </section>
    </div>
  )
}
