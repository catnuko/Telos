import { useEffect, useMemo, useState } from 'react'
import type {
  BudgetPreset,
  ConnectedClientView,
  LiveBrowserState,
  Schedule,
  SettingsState,
} from '../../shared/protocol'
import { api, clock } from '../api'
import { scheduleList, taskList, useStore, type AssistantMenuTab } from '../store'
import { COMPANION_MOOD_LABEL, TelosCompanion, useCompanionMood } from './Companion'
import {
  IconBolt,
  IconClock,
  IconEditPen,
  IconExpandDiag,
  IconFingerprint,
  IconMonitor,
  IconSettings,
  IconShield,
  IconTask,
  IconX,
  TelosOrb,
} from './Icons'

const BUDGET_ITEMS: Array<{ value: BudgetPreset; label: string }> = [
  { value: 'saver', label: '省钱' },
  { value: 'balanced', label: '均衡' },
  { value: 'max', label: '全力' },
]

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
  const liveBrowser = useStore((s) => s.liveBrowser)
  const setLiveBrowser = useStore((s) => s.setLiveBrowser)
  const setLiveWorkspaceOpen = useStore((s) => s.setLiveWorkspaceOpen)
  const openSettings = useStore((s) => s.openSettings)
  const setActiveSpace = useStore((s) => s.setActiveSpace)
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
    if (!open) return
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
    if (tab === 'identity') {
      void api<{ devices: ConnectedClientView[] }>('/api/devices')
        .then((res) => setDevices(res.devices ?? []))
        .catch(() => undefined)
    }
  }, [open, tab, setLiveBrowser])

  const allTasks = useMemo(() => taskList(tasks).slice(0, 8), [tasks])
  const pendingApprovalList = useMemo(
    () => Object.values(approvals).filter((a) => a.status === 'pending'),
    [approvals],
  )
  const allSchedules = useMemo(() => scheduleList(schedules).slice(0, 6), [schedules])

  if (!open) return null

  const isReady = Boolean(connected && (settings?.ready ?? meta?.ready ?? true))
  const currentPreset: BudgetPreset = settings?.budgetPreset ?? meta?.budgetPreset ?? 'balanced'
  const currentApproval = settings?.approval ?? meta?.approval ?? 'ask'
  const isBrowserActive = Boolean(liveBrowser?.active)
  const isUserTakeover = liveBrowser?.controlMode === 'user'

  const menuTabs: Array<{ id: AssistantMenuTab; label: string; icon: React.ReactNode; badge?: number }> = [
    {
      id: 'tasks',
      label: '事务',
      icon: <IconTask size={19} />,
      badge: allTasks.filter((t) => t.phase === 'running').length || undefined,
    },
    {
      id: 'guard',
      label: '护栏',
      icon: <IconShield size={19} />,
      badge: pendingApprovalList.length || undefined,
    },
    {
      id: 'browser',
      label: '浏览器',
      icon: <IconMonitor size={19} />,
    },
    {
      id: 'schedules',
      label: '定时',
      icon: <IconClock size={19} />,
    },
    {
      id: 'identity',
      label: '设备',
      icon: <IconFingerprint size={19} />,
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
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '切换定时任务失败')
    }
  }

  return (
    <div className="assistant-sheet-mask" onClick={close}>
      <section className="assistant-sheet" onClick={(e) => e.stopPropagation()} aria-label="助手信息与工作台">
        <header className="assistant-sheet-top">
          <button type="button" className="muse-circle-btn" onClick={close} aria-label="关闭助手面板">
            <IconX size={18} />
          </button>
          <button
            type="button"
            className="muse-circle-btn"
            onClick={() => openSettings('models')}
            title="打开系统设置"
            aria-label="打开系统设置"
          >
            <IconSettings size={17} />
          </button>
        </header>

        <div className="assistant-hero">
          <div className="assistant-hero-avatar-wrap">
            <TelosCompanion mood={mood} size={102} interactive onInteract={triggerHappy} />
            <button
              type="button"
              className="assistant-edit-btn"
              onClick={() => setEditingName((v) => !v)}
              title="修改助手昵称"
              aria-label="修改助手昵称"
            >
              <IconEditPen size={13} />
            </button>
          </div>

          {editingName ? (
            <form
              className="assistant-name-form"
              onSubmit={(e) => {
                e.preventDefault()
                saveName()
              }}
            >
              <input
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                maxLength={18}
                autoFocus
                onBlur={saveName}
                placeholder="输入助手昵称…"
              />
            </form>
          ) : (
            <h2 className="assistant-hero-name" onClick={() => setEditingName(true)}>
              {assistantName}
            </h2>
          )}

          <div className="assistant-conn-row">
            <span className={`assistant-bolt-badge${isReady ? ' is-ok' : ' is-warn'}`}>
              <IconBolt size={11} />
            </span>
            <span className="assistant-conn-text">
              {!connected ? '正在连接…' : settings && !settings.ready ? '待连接模型' : '已连接'}
            </span>
            <span className="assistant-mood-sep">·</span>
            <span className="assistant-mood-hint">{COMPANION_MOOD_LABEL[mood]}</span>
            <span className="assistant-mood-sep">·</span>
            <button type="button" className="link" onClick={() => setActiveSpace('memory')} style={{ fontSize: 12 }}>
              灵魂与提示词 →
            </button>
          </div>
        </div>

        <nav className="assistant-menu-bar" role="tablist" aria-label="助手功能菜单">
          {menuTabs.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              title={item.label}
              className={`assistant-menu-item${tab === item.id ? ' is-on' : ''}`}
              onClick={() => setTab(item.id)}
            >
              <span className="assistant-menu-icon">
                {item.icon}
                {item.badge ? <i className="assistant-menu-dot">{item.badge}</i> : null}
                {item.id === 'browser' && isBrowserActive && (
                  <i className={`assistant-browser-dot${isUserTakeover ? ' is-user' : ''}`} />
                )}
              </span>
            </button>
          ))}
        </nav>

        <div className="assistant-tab-stage">
          {tab === 'browser' && (
            <div
              className="muse-browser-preview-card"
              onClick={() => setLiveWorkspaceOpen(true, 'browser')}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  setLiveWorkspaceOpen(true, 'browser')
                }
              }}
            >
              <div className="muse-browser-brand">
                <span>Telos · 本机浏览器</span>
                {isBrowserActive && (
                  <span className={`muse-preview-pill${isUserTakeover ? ' is-user' : ''}`}>
                    {isUserTakeover ? '🖐 你已接管' : '● 画面运行中'}
                  </span>
                )}
              </div>

              <div className="muse-mock-window">
                <div className="muse-mock-titlebar">
                  <span className="tl tl-red" />
                  <span className="tl tl-yellow" />
                  <span className="tl tl-green" />
                  {isBrowserActive && liveBrowser?.url && (
                    <span className="muse-mock-url mono">{liveBrowser.url}</span>
                  )}
                </div>
                <div className="muse-mock-body">
                  {isBrowserActive ? (
                    <img
                      src={`/api/live/browser/frame?seq=${liveBrowser?.frameSeq ?? 0}`}
                      alt={liveBrowser?.title || '实时浏览器预览'}
                      className="muse-mock-live-img"
                    />
                  ) : (
                    <div className="muse-mock-idle">
                      <TelosOrb size={46} />
                      <div className="muse-mock-bar" />
                    </div>
                  )}
                </div>
              </div>

              <button
                type="button"
                className="muse-open-browser-btn"
                onClick={(e) => {
                  e.stopPropagation()
                  setLiveWorkspaceOpen(true, 'browser')
                }}
              >
                <span>{isUserTakeover ? '继续接管浏览器' : '打开浏览器'}</span>
                <IconExpandDiag size={13} />
              </button>
            </div>
          )}

          {tab === 'tasks' && (
            <div className="assistant-sub-card">
              <div className="assistant-sub-head">
                <strong>当前事务与动作</strong>
                <button type="button" className="link" onClick={() => setActiveSpace('goals')}>  
                  查看全部 →
                </button>
              </div>
              {allTasks.length === 0 ? (
                <p className="assistant-empty-note">当前没有进行中的复杂事务，直接在对话里交代目标即可。</p>
              ) : (
                <div className="assistant-mini-list">
                  {allTasks.map((t) => (
                    <div key={t.id} className="assistant-mini-row">
                      <span className={`phase-dot phase-dot-${t.phase}`} />
                      <div className="assistant-mini-main">
                        <strong>{t.title}</strong>
                        <span>{t.objective}</span>
                      </div>
                      <em className="mono">{clock(t.updatedAt)}</em>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'guard' && (
            <div className="assistant-sub-card">
              <div className="assistant-sub-head">
                <strong>算力预算与操作护栏</strong>
                <button type="button" className="link" onClick={() => setActiveSpace('memory')}>  
                  编辑灵魂与提示词 →
                </button>
              </div>
              <div className="assistant-guard-block">
                <span>默认资源档位</span>
                <div className="segmented">
                  {BUDGET_ITEMS.map((b) => (
                    <button
                      key={b.value}
                      type="button"
                      className={`seg${currentPreset === b.value ? ' seg-on' : ''}`}
                      onClick={() => void updateGuardrail({ budgetPreset: b.value })}
                      disabled={busy}
                    >
                      {b.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="assistant-guard-block">
                <span>本机写文件与命令权限</span>
                <div className="segmented">
                  <button
                    type="button"
                    className={`seg${currentApproval === 'ask' ? ' seg-on' : ''}`}
                    onClick={() => void updateGuardrail({ approval: 'ask' })}
                    disabled={busy}
                  >
                    改动前先问我
                  </button>
                  <button
                    type="button"
                    className={`seg${currentApproval === 'auto' ? ' seg-on' : ''}`}
                    onClick={() => void updateGuardrail({ approval: 'auto' })}
                    disabled={busy}
                  >
                    自动放行
                  </button>
                </div>
              </div>
              {pendingApprovalList.length > 0 && (
                <p className="assistant-attn-note">
                  当前有 {pendingApprovalList.length} 项操作正在等待你在聊天框中确认。
                </p>
              )}
            </div>
          )}

          {tab === 'schedules' && (
            <div className="assistant-sub-card">
              <div className="assistant-sub-head">
                <strong>后台定时自动化</strong>
                <button type="button" className="link" onClick={() => setActiveSpace('automations')}>  
                  管理定时 →
                </button>
              </div>
              {allSchedules.length === 0 ? (
                <p className="assistant-empty-note">还没有创建定时任务。可以在对话里说「每天早上 9 点帮我汇总待办」。</p>
              ) : (
                <div className="assistant-mini-list">
                  {allSchedules.map((sc) => (
                    <div key={sc.id} className="assistant-mini-row">
                      <div className="assistant-mini-main">
                        <strong>{sc.name}</strong>
                        <span className="mono">{sc.cron}</span>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={sc.enabled}
                        className={`magpie-switch${sc.enabled ? ' is-on' : ''}`}
                        onClick={() => void toggleSchedule(sc)}
                      >
                        <span className="magpie-switch-thumb" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'identity' && (
            <div className="assistant-sub-card">
              <div className="assistant-sub-head">
                <strong>已连接终端（{devices.filter((d) => d.online).length} 台在线）</strong>
                <button type="button" className="link" onClick={() => openSettings('mobile')}>  
                  扫码配对与管理 →
                </button>
              </div>
              {devices.length === 0 ? (
                <p className="assistant-empty-note">正在读取已连接设备…</p>
              ) : (
                <div className="assistant-mini-list">
                  {devices.slice(0, 5).map((dev) => (
                    <div key={dev.id} className="assistant-mini-row">
                      <i className={`magpie-status-dot${dev.online ? ' is-ok' : ''}`} />
                      <div className="assistant-mini-main">
                        <strong>
                          {dev.name} {dev.isCurrent ? '（当前）' : ''}
                        </strong>
                        <span className="mono">{dev.ip}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  )
}
