import { useState } from 'react'
import type {
  Approval,
  GenerativeUIAction,
  GenerativeUIPayload,
  GenerativeUITaskSnapshot,
  TaskPhase,
} from '../../shared/protocol'
import { api } from '../api'
import { useStore } from '../store'
import {
  IconAffair,
  IconArrowUpRight,
  IconChat,
  IconCheck,
  IconChevron,
  IconClock,
  IconHand,
  IconLock,
  IconPlay,
  IconSpaces,
  IconSpinner,
  TelosSemanticIcon,
} from './Icons'

export function humanReadableCron(cron: string): string {
  const parts = cron.trim().split(/\s+/)
  if (parts.length !== 5) return cron
  const [min, hour, dom, mon, dow] = parts
  if (min?.startsWith('*/') && hour === '*' && dom === '*' && mon === '*' && dow === '*') {
    return `每 ${min.slice(2)} 分钟`
  }
  if (min === '0' && hour?.startsWith('*/') && dom === '*' && mon === '*' && dow === '*') {
    return `每 ${hour.slice(2)} 小时`
  }
  const hh = hour && /^\d+$/.test(hour) ? hour.padStart(2, '0') : null
  const mm = min && /^\d+$/.test(min) ? min.padStart(2, '0') : null
  if (hh && mm && dom === '*' && mon === '*') {
    if (dow === '*') return `每天 ${hh}:${mm}`
    if (dow === '1-5') return `工作日 ${hh}:${mm}`
    if (dow === '0,6' || dow === '6,0') return `周末 ${hh}:${mm}`
    const weekMap: Record<string, string> = {
      '0': '周日',
      '1': '周一',
      '2': '周二',
      '3': '周三',
      '4': '周四',
      '5': '周五',
      '6': '周六',
      '7': '周日',
    }
    if (dow && weekMap[dow]) return `每${weekMap[dow]} ${hh}:${mm}`
  }
  return cron
}

export function formatShortDateTime(ts: number | null | undefined): string {
  if (!ts) return '未安排'
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const ACCENT_HEX: Record<string, string> = {
  blue: '#0071e3',
  cyan: '#06b6d4',
  indigo: '#6366f1',
  purple: '#9333ea',
  green: '#16a34a',
  amber: '#ea580c',
  orange: '#ea580c',
  rose: '#e11d48',
  pink: '#e11d48',
}

export function resolveAccentHex(accent?: string | null): string {
  return ACCENT_HEX[(accent ?? 'blue').toLowerCase()] ?? ACCENT_HEX.blue!
}

const TASK_PHASE_TEXT: Record<TaskPhase, string> = {
  running: '执行中',
  blocked: '待介入',
  pending: '排队中',
  completed: '已完成',
  cancelled: '已取消',
}

export function ResourceProposalApprovalCard({
  approval,
  busy,
  onDecide,
}: {
  approval: Approval
  busy: boolean
  onDecide: (decision: 'approved' | 'denied') => void
}) {
  const res = approval.ui?.resource
  const fields = res?.fields ? Object.entries(res.fields) : []

  return (
    <div className="genui-card is-cyan">
      <div className="genui-head">
        <span className="genui-icon-badge" style={{ '--genui-accent': '#06b6d4' } as React.CSSProperties}>
          <TelosSemanticIcon name={res?.icon ?? res?.kind ?? 'resource'} size={19} />
        </span>
        <div className="genui-title-col">
          <div className="genui-kicker-row">
            <span className="genui-kicker">询问是否沉淀为资源</span>
            {res?.categoryLabel && <span className="genui-pill">{res.categoryLabel}</span>}
          </div>
          <strong className="genui-title">{res?.name || approval.title}</strong>
        </div>
      </div>

      {(res?.description || approval.detail) && (
        <p className="genui-desc">{res?.description || approval.detail}</p>
      )}

      {(res?.envName || res?.hasSecret) && (
        <div className="genui-tag-row">
          {res?.envName && <span className="genui-mono-tag">${res.envName}</span>}
          {res?.hasSecret && (
            <span className="genui-secret-tag">
              <IconLock size={12} />
              <span>密钥 · 保险箱加密</span>
            </span>
          )}
        </div>
      )}

      {fields.length > 0 && (
        <div className="genui-kv-box">
          {fields.map(([k, v]) => (
            <div key={k} className="genui-kv-row">
              <span className="genui-kv-k">{k}</span>
              <span className="genui-kv-v mono">{v}</span>
            </div>
          ))}
        </div>
      )}

      {res?.contentPreview && <pre className="genui-code-preview">{res.contentPreview}</pre>}

      <div className="genui-actions-row">
        <button type="button" className="btn-secondary genui-btn" disabled={busy} onClick={() => onDecide('denied')}>
          暂不创建
        </button>
        <button type="button" className="btn-primary genui-btn" disabled={busy} onClick={() => onDecide('approved')}>
          确认创建
        </button>
      </div>
    </div>
  )
}

export function InlineApprovalCard({ approval }: { approval: Approval }) {
  const [busy, setBusy] = useState(false)
  const notify = useStore((s) => s.notify)

  async function decide(decision: 'approved' | 'denied') {
    if (busy) return
    setBusy(true)
    try {
      await api(`/api/approvals/${approval.id}`, { method: 'POST', body: JSON.stringify({ decision }) })
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '审批提交失败')
    } finally {
      setBusy(false)
    }
  }

  if (approval.tool === 'resource_create' || approval.ui?.kind === 'resource_card') {
    return <ResourceProposalApprovalCard approval={approval} busy={busy} onDecide={(d) => void decide(d)} />
  }

  return (
    <div className="genui-card is-amber approval-glass-card">
      <div className="genui-head">
        <span className="genui-icon-badge" style={{ '--genui-accent': '#ea580c' } as React.CSSProperties}>
          <IconHand size={18} />
        </span>
        <div className="genui-title-col">
          <div className="genui-kicker-row">
            <span className="genui-kicker" style={{ color: '#ea580c' }}>
              需要你批准
            </span>
            <span className="genui-mono-tag">工具：{approval.tool}</span>
          </div>
          <strong className="genui-title">{approval.title}</strong>
        </div>
      </div>

      {approval.detail && <pre className="genui-code-preview">{approval.detail}</pre>}

      <div className="genui-actions-row">
        <button type="button" className="btn-secondary genui-btn is-danger-outline" disabled={busy} onClick={() => void decide('denied')}>
          拒绝
        </button>
        <button type="button" className="btn-primary genui-btn" disabled={busy} onClick={() => void decide('approved')}>
          批准执行
        </button>
      </div>
    </div>
  )
}

export function GenerativeUICardView({ payload, sessionId }: { payload: GenerativeUIPayload; sessionId?: string | null }) {
  switch (payload.kind) {
    case 'resource_card':
      return <InlineResourceGenUICard payload={payload} />
    case 'task_card':
      return <InlineTaskGenUICard payload={payload} />
    case 'schedule_card':
      return <InlineScheduleGenUICard payload={payload} />
    case 'space_card':
      return <InlineSpaceGenUICard payload={payload} />
    case 'side_chat_card':
      return <InlineSideChatGenUICard payload={payload} />
    case 'custom_card':
      return <InlineCustomGenUICard payload={payload} sessionId={sessionId} />
    default:
      return null
  }
}

function InlineResourceGenUICard({ payload }: { payload: GenerativeUIPayload }) {
  const snap = payload.resource
  const live = useStore((s) => (snap?.id ? s.resources[snap.id] : undefined))
  const setInspectingResourceId = useStore((s) => s.setInspectingResourceId)
  const notify = useStore((s) => s.notify)
  const [toggling, setToggling] = useState(false)

  if (!snap) return null
  const isDeleted = payload.action === 'deleted' || (Boolean(snap.id) && !live && payload.action !== 'proposed')
  const name = live?.name ?? snap.name
  const desc = live?.description ?? snap.description
  const category = live?.categoryLabel ?? snap.categoryLabel ?? snap.kind
  const online = live ? live.online : (snap.online ?? true)
  const fields = Object.entries(live?.fields ?? snap.fields ?? {}).slice(0, 4)
  const envName = live?.envName ?? snap.envName
  const hasSecret = live?.hasSecret ?? snap.hasSecret
  const secretMask = live?.secretMask ?? snap.secretMask

  async function toggleOnline() {
    if (!live || toggling) return
    setToggling(true)
    try {
      await api(`/api/resources/${live.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ online: !online }),
      })
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '更新资源状态失败')
    } finally {
      setToggling(false)
    }
  }

  return (
    <div className="genui-card is-cyan">
      <div className="genui-head">
        <span className="genui-icon-badge" style={{ '--genui-accent': '#06b6d4' } as React.CSSProperties}>
          <TelosSemanticIcon name={live?.icon ?? snap.icon ?? snap.kind} size={18} />
        </span>
        <div className="genui-title-col">
          <div className="genui-kicker-row">
            <span className="genui-kicker">
              {isDeleted ? '已移除资源' : payload.action === 'updated' ? '已更新资源' : '已沉淀资源'}
            </span>
            {category && <span className="genui-pill">{category}</span>}
          </div>
          <strong className="genui-title">{name}</strong>
        </div>
        {live && !isDeleted && (
          <button
            type="button"
            role="switch"
            aria-checked={online}
            aria-label="启用资源"
            disabled={toggling}
            className="od-switch is-sm"
            onClick={() => void toggleOnline()}
          >
            <span className="od-switch-knob" />
          </button>
        )}
      </div>

      {desc && <p className="genui-desc">{desc}</p>}

      {(envName || hasSecret) && (
        <div className="genui-tag-row">
          {envName && <span className="genui-mono-tag">${envName}</span>}
          {hasSecret && (
            <span className="genui-secret-tag">
              <IconLock size={12} />
              <span>{secretMask || '已加密保存'}</span>
            </span>
          )}
        </div>
      )}

      {fields.length > 0 && (
        <div className="genui-kv-box">
          {fields.map(([k, v]) => (
            <div key={k} className="genui-kv-row">
              <span className="genui-kv-k">{k}</span>
              <span className="genui-kv-v mono">{v}</span>
            </div>
          ))}
        </div>
      )}

      {live && !isDeleted && (
        <div className="genui-foot-link-row">
          <button
            type="button"
            className="genui-link-btn"
            onClick={() => setInspectingResourceId(live.id)}
          >
            <span>详情与修改</span>
            <IconChevron size={14} />
          </button>
        </div>
      )}
    </div>
  )
}

function InlineTaskGenUICard({ payload }: { payload: GenerativeUIPayload }) {
  const storeTasks = useStore((s) => s.tasks)
  const setActiveSpace = useStore((s) => s.setActiveSpace)
  const notify = useStore((s) => s.notify)
  const [busyId, setBusyId] = useState<string | null>(null)

  const snapshots: GenerativeUITaskSnapshot[] = payload.tasks ?? []
  if (snapshots.length === 0) return null

  async function toggleTask(id: string, currentPhase: TaskPhase) {
    if (busyId) return
    setBusyId(id)
    const nextPhase: TaskPhase = currentPhase === 'completed' ? 'pending' : 'completed'
    try {
      await api(`/api/tasks/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ phase: nextPhase }),
      })
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '更新事务状态失败')
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="genui-card is-blue">
      <div className="genui-head">
        <span className="genui-icon-badge" style={{ '--genui-accent': '#0071e3' } as React.CSSProperties}>
          <IconAffair size={18} />
        </span>
        <div className="genui-title-col">
          <span className="genui-kicker">{payload.title || '跟进事务'}</span>
          <strong className="genui-title">
            {snapshots.length === 1 ? (storeTasks[snapshots[0]!.id]?.title ?? snapshots[0]!.title) : `${snapshots.length} 项跟进事务`}
          </strong>
        </div>
        <button
          type="button"
          className="icon-btn genui-corner-btn"
          title="前往事务列表"
          aria-label="前往事务列表"
          onClick={() => setActiveSpace('goals')}
        >
          <IconArrowUpRight size={17} />
        </button>
      </div>

      <div className="genui-task-list">
        {snapshots.map((snap) => {
          const live = storeTasks[snap.id]
          const phase = live?.phase ?? snap.phase
          const done = phase === 'completed'
          const title = live?.title ?? snap.title
          const objective = live?.objective ?? snap.objective
          return (
            <div key={snap.id} className={`genui-task-item${done ? ' is-done' : ''}`}>
              <button
                type="button"
                className={`affair-checkbox${done ? ' is-checked' : ''}`}
                disabled={busyId === snap.id || !live}
                onClick={() => void toggleTask(snap.id, phase)}
                aria-label={done ? '标记为未完成' : '标记为已完成'}
              >
                {done && <IconCheck size={13} />}
              </button>
              <div className="genui-task-body">
                <div className="genui-task-title-row">
                  <span className="genui-task-name">{title}</span>
                  <span className={`phase-pill is-${phase}`}>事务 · {TASK_PHASE_TEXT[phase]}</span>
                </div>
                {objective && <p className="genui-task-obj">{objective}</p>}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function InlineScheduleGenUICard({ payload }: { payload: GenerativeUIPayload }) {
  const snap = payload.schedule
  const live = useStore((s) => (snap?.id ? s.schedules[snap.id] : undefined))
  const notify = useStore((s) => s.notify)
  const [busy, setBusy] = useState(false)
  const [runningNow, setRunningNow] = useState(false)

  if (!snap) return null
  const enabled = live ? live.enabled : snap.enabled
  const cron = live?.cron ?? snap.cron
  const nextRunAt = live ? live.nextRunAt : snap.nextRunAt
  const name = live?.name ?? snap.name

  async function toggleEnabled() {
    if (!live || busy) return
    setBusy(true)
    try {
      await api(`/api/schedules/${live.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !enabled }),
      })
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '更新定时状态失败')
    } finally {
      setBusy(false)
    }
  }

  async function runOnce() {
    const targetId = live?.id ?? snap?.id
    if (!targetId || runningNow) return
    setRunningNow(true)
    try {
      await api(`/api/schedules/${targetId}/run`, { method: 'POST' })
      notify('info', `已触发「${name}」立即执行`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '触发失败')
    } finally {
      setRunningNow(false)
    }
  }

  return (
    <div className="genui-card is-purple">
      <div className="genui-head">
        <span className="genui-icon-badge" style={{ '--genui-accent': '#9333ea' } as React.CSSProperties}>
          <IconClock size={18} />
        </span>
        <div className="genui-title-col">
          <span className="genui-kicker">定时任务</span>
          <strong className="genui-title">{name}</strong>
        </div>
        {live && (
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            aria-label="启用定时任务"
            disabled={busy}
            className="od-switch is-sm"
            onClick={() => void toggleEnabled()}
          >
            <span className="od-switch-knob" />
          </button>
        )}
      </div>

      <div className="genui-tag-row">
        <span className="genui-pill is-purple">{humanReadableCron(cron)}</span>
        <span className="genui-meta-text">
          {enabled ? `下次：${formatShortDateTime(nextRunAt)}` : '已暂停'}
        </span>
      </div>

      {live && (
        <div className="genui-foot-link-row">
          <button
            type="button"
            className="genui-mini-action is-purple"
            disabled={runningNow}
            onClick={() => void runOnce()}
          >
            {runningNow ? <IconSpinner size={12} className="spin" /> : <IconPlay size={12} />}
            <span>{runningNow ? '运行中…' : '跑一次'}</span>
          </button>
        </div>
      )}
    </div>
  )
}

function InlineSpaceGenUICard({ payload }: { payload: GenerativeUIPayload }) {
  const snap = payload.space
  const live = useStore((s) => (snap?.id ? s.spaces[snap.id] : undefined))
  const openSpaceApp = useStore((s) => s.openSpaceApp)

  if (!snap) return null
  const accentHex = resolveAccentHex(live?.accent ?? snap.accent ?? payload.accent)
  const name = live?.name ?? snap.name
  const version = live?.version ?? snap.version ?? 1
  const summary = live?.summary ?? snap.summary ?? live?.description ?? snap.description ?? ''
  const badge = live?.badge ?? snap.badge

  return (
    <div className="genui-card" style={{ '--genui-accent': accentHex } as React.CSSProperties}>
      <div className="genui-head">
        <span className="genui-icon-badge" style={{ '--genui-accent': accentHex } as React.CSSProperties}>
          <TelosSemanticIcon name={live?.icon ?? snap.icon ?? 'space'} size={18} />
        </span>
        <div className="genui-title-col">
          <div className="genui-kicker-row">
            <span className="genui-kicker" style={{ color: accentHex }}>
              {payload.action === 'updated' ? '已更新空间' : '已创建空间'}
            </span>
            <span className="genui-mono-tag">v{version}</span>
            {badge && <span className="genui-pill">{badge}</span>}
          </div>
          <strong className="genui-title">{name}</strong>
        </div>
      </div>

      {summary && <p className="genui-desc">{summary}</p>}

      <button
        type="button"
        className="genui-prominent-btn"
        style={{ background: accentHex }}
        onClick={() => openSpaceApp(snap.id)}
      >
        <IconSpaces size={16} />
        <span>打开空间</span>
      </button>
    </div>
  )
}

function InlineSideChatGenUICard({ payload }: { payload: GenerativeUIPayload }) {
  const snap = payload.sideChat
  const sessions = useStore((s) => s.sessions)
  const messages = useStore((s) => s.messages)
  const activeSessionId = useStore((s) => s.activeSessionId)
  const setActive = useStore((s) => s.setActive)

  if (!snap) return null
  const liveSession = sessions.find((s) => s.id === snap.id)
  const isDeleted = payload.action === 'deleted' || !liveSession
  const isCurrent = activeSessionId === snap.id

  const latestPreview = (() => {
    const list = Object.values(messages)
      .filter((m) => m.sessionId === snap.id && !m.intermediate && m.text.trim())
      .sort((a, b) => b.seq - a.seq)
    return list[0]?.text.replace(/\s+/g, ' ').trim().slice(0, 90) || snap.preview || ''
  })()

  return (
    <div className="genui-card is-indigo">
      <div className="genui-head">
        <span className="genui-icon-badge" style={{ '--genui-accent': '#6366f1' } as React.CSSProperties}>
          <IconChat size={18} />
        </span>
        <div className="genui-title-col">
          <div className="genui-kicker-row">
            <span className="genui-kicker" style={{ color: '#6366f1' }}>
              {isDeleted ? '旁聊已删除' : '已创建旁聊'}
            </span>
            <span className="genui-pill">平行对话</span>
          </div>
          <strong className="genui-title">{liveSession?.title ?? snap.title}</strong>
        </div>
      </div>

      {latestPreview && <p className="genui-desc">{latestPreview}</p>}

      {!isDeleted && (
        <button
          type="button"
          className="genui-prominent-btn"
          style={{ background: isCurrent ? 'var(--fill-quiet-strong)' : '#6366f1', color: isCurrent ? 'var(--fg)' : '#fff' }}
          disabled={isCurrent}
          onClick={() => setActive(snap.id)}
        >
          <IconChat size={15} />
          <span>{isCurrent ? '当前正在此旁聊' : '进入旁聊'}</span>
        </button>
      )}
    </div>
  )
}

export function InlineCustomGenUICard({
  payload,
  sessionId,
}: {
  payload: GenerativeUIPayload
  sessionId?: string | null
}) {
  const activeSessionId = useStore((s) => s.activeSessionId)
  const notify = useStore((s) => s.notify)
  const [sentIdx, setSentIdx] = useState<number | null>(null)
  const [busyIdx, setBusyIdx] = useState<number | null>(null)

  const accentHex = resolveAccentHex(payload.accent)
  const targetSession = sessionId ?? activeSessionId

  async function triggerAction(act: GenerativeUIAction, idx: number) {
    if (!act.prompt?.trim() || !targetSession || busyIdx !== null) return
    setBusyIdx(idx)
    try {
      await api(`/api/sessions/${targetSession}/messages`, {
        method: 'POST',
        body: JSON.stringify({ text: act.prompt.trim() }),
      })
      setSentIdx(idx)
      window.setTimeout(() => setSentIdx((cur) => (cur === idx ? null : cur)), 2000)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '发送指令失败')
    } finally {
      setBusyIdx(null)
    }
  }

  return (
    <div className="genui-card" style={{ '--genui-accent': accentHex } as React.CSSProperties}>
      {(payload.title || payload.subtitle || payload.badge) && (
        <div className="genui-head">
          <span className="genui-icon-badge" style={{ '--genui-accent': accentHex } as React.CSSProperties}>
            <TelosSemanticIcon name={payload.icon ?? 'spark'} size={18} />
          </span>
          <div className="genui-title-col">
            {payload.subtitle && (
              <div className="genui-kicker-row">
                <span className="genui-kicker" style={{ color: accentHex }}>
                  {payload.subtitle}
                </span>
                {payload.badge && <span className="genui-pill">{payload.badge}</span>}
              </div>
            )}
            {payload.title && (
              <div className="genui-kicker-row">
                <strong className="genui-title">{payload.title}</strong>
                {!payload.subtitle && payload.badge && <span className="genui-pill">{payload.badge}</span>}
              </div>
            )}
          </div>
        </div>
      )}

      {payload.metrics && payload.metrics.length > 0 && (
        <div className="genui-metrics-grid">
          {payload.metrics.map((m, idx) => (
            <div key={`${m.label}-${idx}`} className="genui-metric-cell">
              <span className="genui-metric-label">{m.label}</span>
              <strong className="genui-metric-value">{m.value}</strong>
              {m.trend && <span className="genui-metric-trend">{m.trend}</span>}
            </div>
          ))}
        </div>
      )}

      {payload.items && payload.items.length > 0 && (
        <div className="genui-kv-box">
          {payload.items.map((it, idx) => (
            <div key={`${it.label}-${idx}`} className="genui-item-row">
              <div className="genui-item-main">
                <span className="genui-kv-k">{it.label}</span>
                {it.hint && <span className="genui-item-hint">{it.hint}</span>}
              </div>
              <span className="genui-kv-v">{it.value}</span>
            </div>
          ))}
        </div>
      )}

      {payload.body && <p className="genui-desc">{payload.body}</p>}

      {payload.actions && payload.actions.length > 0 && (
        <div className="genui-actions-wrap">
          {payload.actions.map((act, idx) => {
            const isPrimary = act.style === 'primary' || (idx === 0 && !act.style)
            const isDestructive = act.style === 'destructive'
            return (
              <button
                key={`${act.label}-${idx}`}
                type="button"
                disabled={busyIdx !== null}
                onClick={() => void triggerAction(act, idx)}
                className={`genui-action-chip${isPrimary ? ' is-primary' : ''}${isDestructive ? ' is-destructive' : ''}`}
                style={isPrimary ? { background: accentHex, color: '#fff' } : undefined}
              >
                {sentIdx === idx ? <IconCheck size={13} /> : null}
                <span>{act.label}</span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
