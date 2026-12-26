import { useEffect, useState } from 'react'
import type { TaskPhase } from '../../shared/protocol'
import { api, timeAgo } from '../api'
import { useStore, type ActiveSpace, type CapGroupKey, type MemSubKey, type SettingsSubKey } from '../store'
import { AffairsView } from './AffairsView'
import {
  IconAlert,
  IconBell,
  IconCheckCircle,
  IconChevron,
  IconChevronLeft,
  IconCpu,
  IconEqualMenu,
  IconGlobe,
  IconInfo,
  IconLock,
  IconMinusCircle,
  IconMonitor,
  IconPlug,
  IconResource,
  IconShieldCheck,
  IconSpinner,
  IconTextSize,
} from './Icons'
import { MemoryPanel, MEM_SUB_TITLE } from './MemoryPanel'
import { CAP_GROUP_META, ResourcePanel } from './ResourcePanel'
import { loadDesktopNoticePrefs } from './SettingsExtras'
import { SettingsSubView } from './SettingsSubView'
import { SpacesView } from './SpacesView'

const PHASE_LABEL: Record<TaskPhase, string> = {
  pending: '排队中',
  running: '执行中',
  blocked: '待介入',
  completed: '已完成',
  cancelled: '已取消',
}

/**
 * 独立渲染二级推入页（窄屏/移动端右滑返回动画零跳变）。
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
            <button type="button" className="icon-btn" onClick={() => setCapGroup(null)} aria-label="返回">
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
            <button type="button" className="icon-btn" onClick={() => setMemSub(null)} aria-label="返回">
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
            <button type="button" className="icon-btn" onClick={() => openGoalDetail(null)} aria-label="返回事务">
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
                  返回事务列表
                </button>
              </div>
            </div>
          </div>
        </main>
      )
    }

    const resName = goal.resourceId ? (resources[goal.resourceId]?.name ?? goal.resourceId) : '自动调度'
    const totalTokens = (goal.usage?.tokenIn ?? 0) + (goal.usage?.tokenOut ?? 0)

    async function patchGoal(phase: TaskPhase) {
      if (goalBusy || !goal) return
      setGoalBusy(true)
      try {
        await api(`/api/tasks/${goal.id}`, { method: 'PATCH', body: JSON.stringify({ phase }) })
        notify('info', phase === 'completed' ? '已标记完成' : '已更新状态')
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
            <button type="button" className="icon-btn" onClick={() => openGoalDetail(null)} aria-label="返回事务">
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
            </div>

            {goal.blockerNote && (
              <div className="blocker">
                <IconAlert size={20} />
                <span>{goal.blockerNote}</span>
              </div>
            )}

            <h3 className="section-label">执行用量</h3>
            <div className="od-group kv">
              <div className="od-row row-static">
                <span className="kv-label">执行资源</span>
                <span className="kv-value">{resName}</span>
              </div>
              <div className="od-row row-static">
                <span className="kv-label">累计步数</span>
                <span className="kv-value">{goal.usage?.steps ?? 0} 步</span>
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
          </div>
        </div>

        <footer className="action-bar cols-2">
          {goal.sessionId && (
            <button type="button" className="btn-secondary" onClick={() => setActive(goal.sessionId)}>
              进入所属对话
            </button>
          )}
          {goal.phase !== 'completed' ? (
            <button
              type="button"
              className="btn-primary"
              disabled={goalBusy}
              onClick={() => void patchGoal('completed')}
            >
              标记已完成
            </button>
          ) : (
            <button
              type="button"
              className="btn-secondary"
              disabled={goalBusy}
              onClick={() => void patchGoal('pending')}
            >
              重新跟进
            </button>
          )}
        </footer>
      </main>
    )
  }

  return null
}

function useIsWideDesktop(): boolean {
  const [wide, setWide] = useState(() => (typeof window !== 'undefined' ? window.innerWidth > 860 : true))
  useEffect(() => {
    const onResize = () => setWide(window.innerWidth > 860)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  return wide
}

/**
 * 渲染一级根空间（事务 / 空间 / 设置）。
 * 桌面宽屏下，「设置」自动采用 macOS System Settings / iPadOS 左右双栏分屏；窄屏下采用 iOS Push Stack。
 */
export function SpaceCanvas({ space: spaceProp }: { space?: ActiveSpace }) {
  const storeSpace = useStore((s) => s.activeSpace)
  const activeSpace = spaceProp ?? storeSpace
  const openSettings = useStore((s) => s.openSettings)
  const settingsSubKey = useStore((s) => s.settingsSubKey)
  const toggleMobileDrawer = useStore((s) => s.toggleMobileDrawer)
  const toggleSidebarCollapsed = useStore((s) => s.toggleSidebarCollapsed)
  const settings = useStore((s) => s.settings)
  const meta = useStore((s) => s.meta)
  const resources = useStore((s) => s.resources)
  const mainChatFontSize = useStore((s) => s.mainChatFontSize)

  const isWideDesktop = useIsWideDesktop()
  const [desktopCategory, setDesktopCategory] = useState<SettingsSubKey>('models')

  useEffect(() => {
    if (settingsSubKey) setDesktopCategory(settingsSubKey)
  }, [settingsSubKey])

  if (activeSpace === 'chat') return null

  if (activeSpace === 'goals' || activeSpace === 'automations') {
    return <AffairsView />
  }

  if (activeSpace === 'spaces') {
    return <SpacesView />
  }

  function handleMenuClick() {
    if (window.innerWidth <= 860) toggleMobileDrawer('sidebar')
    else toggleSidebarCollapsed()
  }

  function selectCategory(key: SettingsSubKey) {
    setDesktopCategory(key)
    if (!isWideDesktop) {
      openSettings(key)
    } else if (settingsSubKey) {
      useStore.setState({ settingsSubKey: null, settingsReturnSpace: null })
    }
  }

  const defaultModelObj = settings?.models?.find((m) => m.id === settings.defaultModelId) ?? settings?.models?.[0]
  const modelVal = defaultModelObj
    ? defaultModelObj.model || defaultModelObj.name
    : meta?.ready
      ? meta.model
      : '未配置'
  const extCount = settings?.externalServers?.length ?? 0
  const resCount = Object.keys(resources).length
  const hostStatus = settings?.relay?.connected
    ? '远程中继'
    : settings?.publicUrl
      ? '公网隧道'
      : settings?.lanEnabled
        ? '局域网直连'
        : '本机守护进程'
  const browserStatus =
    settings?.browser?.supported === false
      ? '不支持'
      : settings?.browser?.available
        ? '已就绪'
        : '查看状态'
  const noticePrefs = loadDesktopNoticePrefs()
  const approvalLabel = (settings?.approval ?? meta?.approval) === 'auto' ? '自动' : '需审批'
  const activeKey: SettingsSubKey = settingsSubKey ?? desktopCategory

  const groups: Array<
    Array<{
      key: SettingsSubKey
      title: string
      value: string
      color: string
      icon: React.ReactNode
    }>
  > = [
    [
      {
        key: 'mobile',
        title: '主机与连接',
        value: hostStatus,
        color: '#0071e3',
        icon: <IconMonitor size={16} />,
      },
    ],
    [
      {
        key: 'models',
        title: '模型接口',
        value: modelVal,
        color: '#5856d6',
        icon: <IconCpu size={16} />,
      },
      {
        key: 'external',
        title: '连接器',
        value: extCount > 0 ? `${extCount} 个已连接` : '可连接',
        color: '#f97316',
        icon: <IconPlug size={16} />,
      },
      {
        key: 'resources',
        title: '已沉淀资源',
        value: resCount > 0 ? `${resCount} 项` : '管理',
        color: '#06b6d4',
        icon: <IconResource size={16} />,
      },
    ],
    [
      {
        key: 'browser',
        title: '浏览器',
        value: browserStatus,
        color: '#2563eb',
        icon: <IconGlobe size={16} />,
      },
      {
        key: 'notifications',
        title: '通知',
        value: noticePrefs.enabled ? '已开启' : '未开启',
        color: '#ef4444',
        icon: <IconBell size={16} />,
      },
      {
        key: 'appearance',
        title: '外观',
        value: `主聊字号 ${mainChatFontSize}`,
        color: '#9333ea',
        icon: <IconTextSize size={16} />,
      },
      {
        key: 'workspace',
        title: '审批与安全',
        value: approvalLabel,
        color: '#16a34a',
        icon: <IconShieldCheck size={16} />,
      },
      {
        key: 'about',
        title: '关于',
        value: `v${settings?.version ?? meta?.version ?? '0.1.0'}`,
        color: '#64748b',
        icon: <IconInfo size={16} />,
      },
    ],
  ]

  const categoryMenu = (
    <div className="ios-settings-menu-list">
      {groups.map((grp, gIdx) => (
        <div key={gIdx} className="od-group ios-settings-group">
          {grp.map((item) => {
            const isSelected = isWideDesktop && activeKey === item.key
            return (
              <button
                key={item.key}
                type="button"
                className={`od-row row-button ios-settings-row${isSelected ? ' is-selected' : ''}`}
                onClick={() => selectCategory(item.key)}
              >
                <span className="ios-settings-squircle" style={{ background: item.color }}>
                  {item.icon}
                </span>
                <span className="row-main">
                  <span className="row-title">{item.title}</span>
                </span>
                <span className="row-trail">
                  <span className="row-value od-truncate" style={{ maxWidth: 112 }}>
                    {item.value}
                  </span>
                  {!isWideDesktop && <IconChevron size={15} />}
                </span>
              </button>
            )
          })}
        </div>
      ))}
      <p className="ios-settings-version-foot">Telos v{settings?.version ?? meta?.version ?? '0.1.0'}</p>
    </div>
  )

  if (isWideDesktop) {
    return (
      <div className="desktop-settings-split liquid-ambient-stage">
        <aside className="desktop-settings-rail" aria-label="设置分类">
          <div className="desktop-settings-rail-head">
            <h1>设置</h1>
          </div>
          <div className="desktop-settings-rail-scroll">{categoryMenu}</div>
        </aside>
        <div className="desktop-settings-detail">
          <SettingsSubView key={activeKey} subKey={activeKey} embedded />
        </div>
      </div>
    )
  }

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
            <h1 className="navbar-title">设置</h1>
          </div>
        </div>
      </header>
      <div className="space-scroll">
        <div className="space-inner">{categoryMenu}</div>
      </div>
    </main>
  )
}
