import { useMemo } from 'react'
import { api } from '../api'
import { useStore } from '../store'
import { IconCheck, IconClock, IconMenu, IconResource, IconSettings, IconSpark, IconTask, IconX } from './Icons'
import { MemoryPanel } from './MemoryPanel'
import { ResourcePanel } from './ResourcePanel'
import { SchedulePanel } from './SchedulePanel'
import { TaskPanel } from './TaskPanel'

const SPACE_META = {
  goals: {
    title: '目标与事务',
    subtitle: '把事情交给 Telos 后，所有拆解进度、动态分配的算力与待确认操作都在这里一目了然。',
    icon: IconTask,
  },
  automations: {
    title: '后台定时追踪',
    subtitle: '关掉应用也会在后台持续按周期推进与巡检，有结果再向你汇报。',
    icon: IconClock,
  },
  capabilities: {
    title: '能力与连接',
    subtitle: '一切皆资源：模型脑力、本机命令行、无头浏览器、外部 MCP 服务与远程设备由主控统一调度。',
    icon: IconResource,
  },
  memory: {
    title: '记忆与工作流',
    subtitle: '助手从过往协作中沉淀出的你的偏好、事实与可复用工作流程。',
    icon: IconSpark,
  },
} as const

export function SpaceCanvas() {
  const activeSpace = useStore((s) => s.activeSpace)
  const approvals = useStore((s) => s.approvals)
  const openSettings = useStore((s) => s.openSettings)
  const toggleMobileDrawer = useStore((s) => s.toggleMobileDrawer)
  const notify = useStore((s) => s.notify)

  const pendingApprovals = useMemo(
    () => Object.values(approvals).filter((a) => a.status === 'pending').sort((a, b) => b.createdAt - a.createdAt),
    [approvals],
  )

  if (activeSpace === 'chat') return null
  const meta = SPACE_META[activeSpace]
  const Icon = meta.icon

  async function decideApproval(id: string, decision: 'approved' | 'denied') {
    try {
      await api(`/api/approvals/${id}`, { method: 'POST', body: JSON.stringify({ decision }) })
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '提交审批失败')
    }
  }

  return (
    <main className="main space-canvas">
      <header className="main-head space-head">
        <button
          className="mobile-nav-btn mobile-nav-left"
          onClick={() => toggleMobileDrawer('sidebar')}
          title="打开导航与对话"
          aria-label="打开导航与对话"
        >
          <IconMenu size={16} />
        </button>
        <div className="main-title">
          <h1 className="space-h1">
            <span className="space-icon-badge">
              <Icon size={16} />
            </span>
            {meta.title}
          </h1>
          <div className="main-sub">
            <span className="space-sub-text">{meta.subtitle}</span>
          </div>
        </div>
        <div className="main-head-actions">
          {activeSpace === 'capabilities' && (
            <button className="pill-action" onClick={() => openSettings('models')}>
              + 连接模型 / MCP
            </button>
          )}
          <button className="icon-circle-btn" onClick={() => openSettings('models')} title="设置" aria-label="设置">
            <IconSettings size={16} />
          </button>
        </div>
      </header>

      <div className="space-scroll">
        <div className="space-inner">
          {activeSpace === 'goals' && pendingApprovals.length > 0 && (
            <section className="approval-queue">
              <div className="approval-queue-head">
                <span className="badge badge-warn">待你确认 · {pendingApprovals.length}</span>
                <p>敏感操作与超预算升级算力前，Telos 会主动停下来征求你的同意。</p>
              </div>
              <div className="approval-queue-list">
                {pendingApprovals.map((a) => (
                  <div key={a.id} className="approval">
                    <div className="approval-head">
                      <span className="approval-badge">需要确认</span>
                      <strong>{a.title}</strong>
                    </div>
                    {a.detail && <p className="approval-hint">{a.detail}</p>}
                    <div className="approval-actions">
                      <button className="approve" onClick={() => void decideApproval(a.id, 'approved')}>
                        <IconCheck size={13} /> 批准执行
                      </button>
                      <button className="deny" onClick={() => void decideApproval(a.id, 'denied')}>
                        <IconX size={13} /> 拒绝
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {activeSpace === 'goals' && <TaskPanel />}
          {activeSpace === 'automations' && <SchedulePanel />}
          {activeSpace === 'capabilities' && <ResourcePanel />}
          {activeSpace === 'memory' && <MemoryPanel />}
        </div>
      </div>
    </main>
  )
}
