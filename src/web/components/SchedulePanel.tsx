import { useEffect, useMemo, useState } from 'react'
import type { BudgetPreset, Schedule } from '../../shared/protocol'
import { api, timeAgo } from '../api'
import { scheduleList, useStore } from '../store'
import { IconClock, IconPlus, IconTrash, IconX } from './Icons'

const CRON_PRESETS = [
  { label: '每天早 8 点', cron: '0 8 * * *' },
  { label: '工作日早 9 点', cron: '0 9 * * MON-FRI' },
  { label: '每 2 小时', cron: '0 */2 * * *' },
  { label: '每 30 分钟', cron: '*/30 * * * *' },
]

function formatNext(ts: number | null): string {
  if (!ts) return '已暂停'
  return new Date(ts).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function SchedulePanel({ openAddSignal = 0 }: { openAddSignal?: number }) {
  const schedules = useStore((s) => s.schedules)
  const setActive = useStore((s) => s.setActive)
  const notify = useStore((s) => s.notify)

  const [adding, setAdding] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  useEffect(() => {
    if (openAddSignal > 0) setAdding(true)
  }, [openAddSignal])

  const all = useMemo(() => scheduleList(schedules), [schedules])
  const selected = selectedId ? schedules[selectedId] ?? null : null

  async function toggle(sc: Schedule) {
    if (busyId) return
    setBusyId(sc.id)
    try {
      await api(`/api/schedules/${sc.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !sc.enabled }),
      })
      notify('info', !sc.enabled ? `已启用「${sc.name}」` : `已暂停「${sc.name}」`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '切换失败')
    } finally {
      setBusyId(null)
    }
  }

  async function runNow(sc: Schedule) {
    if (busyId) return
    setBusyId(sc.id)
    try {
      const res = await api<{ sessionId: string }>(`/api/schedules/${sc.id}/run`, { method: 'POST' })
      notify('info', `已手动运行「${sc.name}」`)
      setSelectedId(null)
      if (res.sessionId) setActive(res.sessionId)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '触发失败')
    } finally {
      setBusyId(null)
    }
  }

  async function remove(sc: Schedule) {
    if (busyId) return
    setBusyId(sc.id)
    try {
      await api(`/api/schedules/${sc.id}`, { method: 'DELETE' })
      setSelectedId(null)
      notify('info', '已删除定时任务')
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '删除失败')
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="panel-body">
      {adding && <ScheduleForm onDone={() => setAdding(false)} />}

      {all.length === 0 && !adding ? (
        <div className="empty-sm">
          <span className="empty-ico">
            <IconClock size={28} />
          </span>
          <p className="empty-title">还没有定时任务</p>
          <p className="empty-text">关掉应用也会在后台按周期唤醒执行。点下方按钮或在聊天里直接交代即可。</p>
          <button type="button" className="btn-primary" style={{ marginTop: 8 }} onClick={() => setAdding(true)}>
            <IconPlus size={16} /> 新建定时任务
          </button>
        </div>
      ) : (
        all.length > 0 && (
          <div className="od-group list-top">
            {all.map((sc) => (
              <div key={sc.id} className={`od-row row-static${sc.enabled ? '' : ' row-off'}`}>
                <button
                  type="button"
                  className="row-main row-hit"
                  onClick={() => setSelectedId(selectedId === sc.id ? null : sc.id)}
                >
                  <span className="row-title is-strong od-truncate">{sc.name}</span>
                  <span className="row-sub od-truncate">
                    {sc.cron} · {sc.enabled ? `下次 ${formatNext(sc.nextRunAt)}` : '已暂停'}
                  </span>
                </button>
                <span className="row-trail">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={sc.enabled}
                    aria-label={sc.name}
                    className="od-switch"
                    disabled={busyId === sc.id}
                    onClick={() => void toggle(sc)}
                  >
                    <span className="switch-track">
                      <span className="switch-knob" />
                    </span>
                  </button>
                </span>
              </div>
            ))}
          </div>
        )
      )}

      {selected && (
        <div className="detail-card">
          <div className="detail-card-head">
            <strong>{selected.name}</strong>
            <button type="button" className="icon-btn" onClick={() => setSelectedId(null)} aria-label="收起详情">
              <IconX size={18} />
            </button>
          </div>
          <p className="sheet-text">{selected.prompt}</p>
          <div className="od-group kv">
            <div className="od-row row-static">
              <span className="kv-label">Cron 表达式</span>
              <span className="kv-value mono">{selected.cron}</span>
            </div>
            <div className="od-row row-static">
              <span className="kv-label">下次运行</span>
              <span className="kv-value">{selected.enabled ? formatNext(selected.nextRunAt) : '已暂停'}</span>
            </div>
            <div className="od-row row-static">
              <span className="kv-label">累计运行</span>
              <span className="kv-value">
                {selected.runCount} 次{selected.lastRunAt ? ` · 上次 ${timeAgo(selected.lastRunAt)}` : ''}
              </span>
            </div>
          </div>
          {selected.lastError && <p className="form-error">{selected.lastError}</p>}
          <div className="detail-card-actions">
            <button
              type="button"
              className="btn-danger"
              disabled={busyId === selected.id}
              onClick={() => void remove(selected)}
            >
              <IconTrash size={15} /> 删除
            </button>
            <button
              type="button"
              className="btn-primary"
              disabled={busyId === selected.id}
              onClick={() => void runNow(selected)}
            >
              立即运行一次
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function ScheduleForm({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState('')
  const [cron, setCron] = useState('0 8 * * *')
  const [prompt, setPrompt] = useState('')
  const [budgetPreset, setBudgetPreset] = useState<BudgetPreset>('balanced')
  const [busy, setBusy] = useState(false)
  const notify = useStore((s) => s.notify)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!name.trim() || !cron.trim() || !prompt.trim() || busy) return
    setBusy(true)
    try {
      await api('/api/schedules', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          cron: cron.trim(),
          prompt: prompt.trim(),
          budgetPreset,
          enabled: true,
        }),
      })
      notify('info', `已新建「${name.trim()}」`)
      onDone()
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '创建失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="detail-card form-stack" onSubmit={(e) => void submit(e)}>
      <div className="detail-card-head">
        <strong>新建定时任务</strong>
        <button type="button" className="icon-btn" onClick={onDone} aria-label="取消">
          <IconX size={18} />
        </button>
      </div>

      <label className="field">
        <span className="field-label">名称</span>
        <input
          className="input-text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="例如：每天早报"
          required
        />
      </label>

      <div className="field">
        <span className="field-label">运行周期（Cron）</span>
        <div className="chip-row">
          {CRON_PRESETS.map((p) => (
            <button
              key={p.cron}
              type="button"
              aria-pressed={cron === p.cron}
              className={`od-chip${cron === p.cron ? ' is-on' : ''}`}
              onClick={() => setCron(p.cron)}
            >
              {p.label}
            </button>
          ))}
        </div>
        <input
          className="input-text mono"
          value={cron}
          onChange={(e) => setCron(e.target.value)}
          placeholder="0 8 * * *"
          required
        />
      </div>

      <label className="field">
        <span className="field-label">到点要做的事</span>
        <textarea
          className="input-text"
          rows={3}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="例如：汇总昨天的目标进展，生成一份简明早报"
          required
        />
      </label>

      <label className="field">
        <span className="field-label">资源档位</span>
        <select
          className="input-text"
          value={budgetPreset}
          onChange={(e) => setBudgetPreset(e.target.value as BudgetPreset)}
        >
          <option value="saver">省钱档</option>
          <option value="balanced">均衡档</option>
          <option value="max">全力档</option>
        </select>
      </label>

      <div className="detail-card-actions">
        <button type="button" className="btn-secondary" onClick={onDone}>
          取消
        </button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? '保存中…' : '保存'}
        </button>
      </div>
    </form>
  )
}
