import { useMemo, useState } from 'react'
import type { BudgetPreset, Schedule } from '../../shared/protocol'
import { api, timeAgo } from '../api'
import { scheduleList, useStore } from '../store'
import { IconPlus, IconSpark, IconX } from './Icons'

const CRON_PRESETS = [
  { label: '每天早 8 点', cron: '0 8 * * *' },
  { label: '工作日早 9 点', cron: '0 9 * * MON-FRI' },
  { label: '每小时', cron: '0 * * * *' },
  { label: '每 30 分钟', cron: '*/30 * * * *' },
]

const STATUS_LABEL: Record<Schedule['lastStatus'], string> = {
  idle: '待触发',
  running: '运行中',
  ok: '上次成功',
  error: '上次异常',
}

function formatNext(ts: number | null): string {
  if (!ts) return '已暂停'
  return new Date(ts).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function SchedulePanel() {
  const schedules = useStore((s) => s.schedules)
  const [adding, setAdding] = useState(false)
  const all = useMemo(() => scheduleList(schedules), [schedules])
  const activeCount = all.filter((s) => s.enabled).length

  return (
    <div className="panel-body">
      <div className="panel-toolbar">
        <span className="toolbar-note">
          <strong>{activeCount}</strong> / {all.length} 条启用中
        </span>
        <button className="mini" onClick={() => setAdding((v) => !v)}>
          {adding ? <IconX size={12} /> : <IconPlus size={12} />}
          {adding ? '收起' : '新建'}
        </button>
      </div>

      {adding && <ScheduleForm onDone={() => setAdding(false)} />}

      <div className="card-list">
        {all.length === 0 && (
          <div className="panel-empty">
            <IconSpark size={18} />
            <p>还没有后台定时任务。可以点上方「新建」，或者直接在对话里说“每天早 8 点帮我巡检一次工作区”。</p>
          </div>
        )}
        {all.map((sc) => (
          <ScheduleCard key={sc.id} schedule={sc} />
        ))}
      </div>
    </div>
  )
}

function ScheduleCard({ schedule }: { schedule: Schedule }) {
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const setActive = useStore((s) => s.setActive)
  const notify = useStore((s) => s.notify)

  async function toggle() {
    setBusy(true)
    try {
      await api(`/api/schedules/${schedule.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !schedule.enabled }),
      })
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '更新定时任务失败')
    } finally {
      setBusy(false)
    }
  }

  async function runNow() {
    setBusy(true)
    try {
      const res = await api<{ sessionId: string }>(`/api/schedules/${schedule.id}/run`, { method: 'POST' })
      notify('info', `已立即触发「${schedule.name}」`)
      if (res.sessionId) setActive(res.sessionId)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '触发失败')
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    if (!confirming) {
      setConfirming(true)
      return
    }
    setBusy(true)
    try {
      await api(`/api/schedules/${schedule.id}`, { method: 'DELETE' })
      setConfirming(false)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '删除失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={`res-card${schedule.enabled ? '' : ' is-offline'}`}>
      <div className="res-head">
        <span className={`dot ${schedule.enabled ? 'dot-on' : 'dot-off'}`} />
        <span className="res-name">{schedule.name}</span>
        <span className="profile-tag mono">{schedule.cron}</span>
      </div>
      <p className="res-desc">{schedule.prompt}</p>
      <div className="tags">
        <span className="tag">下次 {formatNext(schedule.nextRunAt)}</span>
        <span className="tag">{STATUS_LABEL[schedule.lastStatus]}</span>
        <span className="tag">已跑 {schedule.runCount} 次</span>
        {schedule.lastRunAt && <span className="tag">上次 {timeAgo(schedule.lastRunAt)}</span>}
      </div>
      {schedule.lastError && <p className="form-error">{schedule.lastError}</p>}
      <div className="res-foot">
        <button className="link-btn" onClick={() => void runNow()} disabled={busy}>
          立即运行
        </button>
        <button className="link-btn" onClick={() => void toggle()} disabled={busy}>
          {schedule.enabled ? '暂停' : '启用'}
        </button>
        {schedule.sessionId && (
          <button className="link-btn" onClick={() => setActive(schedule.sessionId!)}>
            看记录 ↗
          </button>
        )}
        <button
          className={`link-btn danger${confirming ? ' is-confirming' : ''}`}
          onClick={() => void remove()}
          onBlur={() => setConfirming(false)}
          disabled={busy}
        >
          {confirming ? '确认删除' : '删除'}
        </button>
      </div>
    </div>
  )
}

function ScheduleForm({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState('')
  const [cron, setCron] = useState('0 8 * * *')
  const [prompt, setPrompt] = useState('')
  const [budgetPreset, setBudgetPreset] = useState<BudgetPreset | ''>('')
  const [error, setError] = useState('')

  async function submit() {
    setError('')
    try {
      await api('/api/schedules', {
        method: 'POST',
        body: JSON.stringify({
          name,
          cron,
          prompt,
          budgetPreset: budgetPreset || null,
        }),
      })
      onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div className="res-form">
      <div className="form-row">
        <label>名称</label>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：每日晨间简报" />
      </div>
      <div className="form-row">
        <label>频率</label>
        <input className="mono" value={cron} onChange={(e) => setCron(e.target.value)} placeholder="0 8 * * *" />
        <div className="quick-templates" style={{ margin: '6px 0 0' }}>
          {CRON_PRESETS.map((p) => (
            <button key={p.cron} type="button" className="chip" onClick={() => setCron(p.cron)}>
              {p.label}
            </button>
          ))}
        </div>
      </div>
      <div className="form-row">
        <label>指令</label>
        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          rows={3}
          placeholder="写清楚每次触发时希望助手做什么，例如：检查工作区最近更新并总结 3 条重点。"
        />
      </div>
      <div className="form-row">
        <label>预算</label>
        <select value={budgetPreset} onChange={(e) => setBudgetPreset(e.target.value as BudgetPreset | '')}>
          <option value="">跟随全局档位</option>
          <option value="saver">省钱</option>
          <option value="balanced">均衡</option>
          <option value="max">全力</option>
        </select>
      </div>
      {error && <div className="form-error">{error}</div>}
      <button className="submit" onClick={() => void submit()} disabled={!name.trim() || !cron.trim() || !prompt.trim()}>
        创建后台定时任务
      </button>
    </div>
  )
}
