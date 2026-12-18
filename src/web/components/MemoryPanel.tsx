import { useCallback, useEffect, useState } from 'react'
import { api } from '../api'
import { IconSpark } from './Icons'

interface Skill {
  id: string
  name: string
  kind: string
  trigger: string[]
  profile: string
  body: string
  success: number
  attempts: number
  hits: number
}

interface Fact {
  key: string
  label: string
  value: string
  hits: number
}

interface Episode {
  id: string
  at: number
  title: string
  kindLabel: string
  resourceName: string
  outcome: 'completed' | 'blocked'
  durationMs: number
}

interface Snapshot {
  skills: Skill[]
  facts: Fact[]
  episodes: Episode[]
}

/** 进化面板：技能树不是配置项，是跑出来的。这里只做展示，不给「手动新建技能」的口子。 */
export function MemoryPanel() {
  const [data, setData] = useState<Snapshot | null>(null)
  const [open, setOpen] = useState<string | null>(null)

  const refresh = useCallback(() => {
    void api<Snapshot>('/api/memory')
      .then(setData)
      .catch(() => setData({ skills: [], facts: [], episodes: [] }))
  }, [])

  useEffect(refresh, [refresh])

  if (!data) {
    return (
      <div className="panel-body">
        <div className="panel-toolbar">
          <span className="skeleton skeleton-line w-40" />
          <span className="skeleton skeleton-pill" />
        </div>
        <div className="card-list">
          <div className="skeleton skeleton-card" />
          <div className="skeleton skeleton-card" />
        </div>
      </div>
    )
  }

  return (
    <div className="panel-body">
      <div className="panel-toolbar">
        <span className="toolbar-note">
          <strong>{data.skills.length}</strong> 个技能 · {data.episodes.length} 条经验
        </span>
        <button className="mini" onClick={refresh}>
          刷新
        </button>
      </div>

      <div className="card-list">
        {data.skills.length === 0 && (
          <div className="panel-empty">
            <IconSpark size={18} />
            <p>还没有技能。同类任务成功两次后，会自动固化成 SOP 并注册成资源。</p>
          </div>
        )}

        {data.skills.map((s) => {
          const expanded = open === s.id
          return (
            <div key={s.id} className="card mem-skill">
              <div className="card-head">
                <span className="card-title">{s.name}</span>
                <span className="mem-rate ok">
                  {s.success}/{s.attempts}
                </span>
              </div>
              <div className="card-meta">
                触发 {s.trigger.join('、') || s.kind} · 命中 {s.hits} 次
              </div>
              <button className="mem-toggle" onClick={() => setOpen(expanded ? null : s.id)}>
                {expanded ? '收起 SOP' : '查看 SOP'}
              </button>
              {expanded && <pre className="mem-body">{s.body}</pre>}
            </div>
          )
        })}
      </div>

      {data.facts.length > 0 && (
        <>
          <div className="panel-sub">习惯</div>
          <div className="card-list">
            {data.facts.map((f) => (
              <div key={f.key} className="mem-fact">
                <span>{f.label}</span>
                <em>{f.value}</em>
              </div>
            ))}
          </div>
        </>
      )}

      {data.episodes.length > 0 && (
        <>
          <div className="panel-sub">最近的经验</div>
          <div className="card-list">
            {data.episodes.slice(0, 8).map((e) => (
              <div key={e.id} className="mem-episode">
                <span className={`mem-dot ${e.outcome === 'completed' ? 'ok' : 'err'}`} />
                <span className="mem-ep-title">{e.title}</span>
                <em>{e.kindLabel}</em>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
