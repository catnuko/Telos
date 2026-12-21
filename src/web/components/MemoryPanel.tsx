import { useCallback, useEffect, useState } from 'react'
import type { PersonaFileView, PersonaSnapshot, RelationshipEntry } from '../../shared/protocol'
import { api } from '../api'
import { useStore } from '../store'
import {
  IconBook,
  IconCheckCircle,
  IconChevron,
  IconClock,
  IconInfo,
  IconMinusCircle,
  IconPlus,
  IconSpark,
  IconTrash,
  IconUser,
  IconX,
} from './Icons'

export type MemSubKey = 'mem-persona' | 'mem-relations' | 'mem-skills' | 'mem-facts' | 'mem-episodes'

export const MEM_SUB_TITLE: Record<MemSubKey, string> = {
  'mem-persona': '核心灵魂与人设',
  'mem-relations': '人物与圈子档案',
  'mem-skills': '技能',
  'mem-facts': '事实',
  'mem-episodes': '最近经验',
}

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
  persona?: PersonaSnapshot
}

export function MemoryPanel({
  subKey,
  onSelectSub,
}: {
  subKey?: MemSubKey | null
  onSelectSub?: (k: MemSubKey) => void
}) {
  const notify = useStore((s) => s.notify)
  const setAssistantName = useStore((s) => s.setAssistantName)

  const [data, setData] = useState<Snapshot | null>(null)
  const [editingTarget, setEditingTarget] = useState<{ target: string; title: string; isRelation?: boolean } | null>(null)
  const [draftContent, setDraftContent] = useState('')
  const [selectedSkill, setSelectedSkill] = useState<Skill | null>(null)
  const [saving, setSaving] = useState(false)

  const [addingRel, setAddingRel] = useState(false)
  const [relKind, setRelKind] = useState<'people' | 'groups'>('people')
  const [relSlug, setRelSlug] = useState('')
  const [relContent, setRelContent] = useState('')

  const refresh = useCallback(() => {
    void api<Snapshot>('/api/memory')
      .then((res) => setData(res))
      .catch(() => setData({ skills: [], facts: [], episodes: [] }))
  }, [])

  useEffect(refresh, [refresh])

  async function saveTarget(target: string, content: string) {
    setSaving(true)
    try {
      const nextPersona = await api<PersonaSnapshot>('/api/persona', {
        method: 'PUT',
        body: JSON.stringify({ target, content, mode: 'replace' }),
      })
      setData((prev) => (prev ? { ...prev, persona: nextPersona } : prev))
      if (nextPersona.assistantName) setAssistantName(nextPersona.assistantName)
      setEditingTarget(null)
      notify('info', `已保存 ${target}`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  async function createRelationship(e: React.FormEvent) {
    e.preventDefault()
    const slug = relSlug.trim()
    if (!slug) return
    const target = `${relKind}/${slug}.md`
    const body = relContent.trim() || `# ${slug}\n\n- **关系：** \n- **备注：** \n`
    await saveTarget(target, body)
    setRelSlug('')
    setRelContent('')
    setAddingRel(false)
  }

  async function removeRelationship(target: string) {
    setSaving(true)
    try {
      const nextPersona = await api<PersonaSnapshot>(`/api/persona?target=${encodeURIComponent(target)}`, {
        method: 'DELETE',
      })
      setData((prev) => (prev ? { ...prev, persona: nextPersona } : prev))
      setEditingTarget(null)
      notify('info', `已移除 ${target}`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '移除失败')
    } finally {
      setSaving(false)
    }
  }

  if (!data) {
    return (
      <div className="panel-body">
        <div className="skeleton skeleton-card" />
        <div className="skeleton skeleton-card" />
      </div>
    )
  }

  const personaFiles: PersonaFileView[] = data.persona?.files ?? []
  const relationships: RelationshipEntry[] = data.persona?.relationships ?? []

  // 一级入口行（严格对齐 Open Design renderCaps 记忆分段）
  if (!subKey) {
    return (
      <div className="panel-body">
        <p className="lead-text list-top">
          Telos 会从做过的事里积累灵魂人设、习惯与流程。所有档案和技能都是普通的 Markdown 文件，你可以随时查看和修改。
        </p>

        <div className="od-group">
          <button type="button" className="od-row row-button entry-row" onClick={() => onSelectSub?.('mem-persona')}>
            <span className="row-lead">
              <IconSpark size={20} />
            </span>
            <span className="row-main">
              <span className="row-title">核心灵魂与人设</span>
              <span className="row-sub od-truncate">SOUL.md · IDENTITY.md · USER.md</span>
            </span>
            <span className="row-trail">
              <span className="row-value">{personaFiles.length} 份</span>
              <IconChevron size={16} />
            </span>
          </button>

          <button type="button" className="od-row row-button entry-row" onClick={() => onSelectSub?.('mem-relations')}>
            <span className="row-lead">
              <IconUser size={20} />
            </span>
            <span className="row-main">
              <span className="row-title">人物与圈子档案</span>
              <span className="row-sub od-truncate">对话提到对应人名或团队时自动调入上下文</span>
            </span>
            <span className="row-trail">
              <span className="row-value">{relationships.length} 份</span>
              <IconChevron size={16} />
            </span>
          </button>

          <button type="button" className="od-row row-button entry-row" onClick={() => onSelectSub?.('mem-skills')}>
            <span className="row-lead">
              <IconBook size={20} />
            </span>
            <span className="row-main">
              <span className="row-title">技能</span>
              <span className="row-sub od-truncate">固化下来的 Markdown 流程</span>
            </span>
            <span className="row-trail">
              <span className="row-value">{data.skills.length} 个</span>
              <IconChevron size={16} />
            </span>
          </button>

          <button type="button" className="od-row row-button entry-row" onClick={() => onSelectSub?.('mem-facts')}>
            <span className="row-lead">
              <IconInfo size={20} />
            </span>
            <span className="row-main">
              <span className="row-title">事实</span>
              <span className="row-sub od-truncate">观察到的习惯与约定</span>
            </span>
            <span className="row-trail">
              <span className="row-value">{data.facts.length} 条</span>
              <IconChevron size={16} />
            </span>
          </button>

          <button type="button" className="od-row row-button entry-row" onClick={() => onSelectSub?.('mem-episodes')}>
            <span className="row-lead">
              <IconClock size={20} />
            </span>
            <span className="row-main">
              <span className="row-title">最近经验</span>
              <span className="row-sub od-truncate">每次执行留下的记录</span>
            </span>
            <span className="row-trail">
              <span className="row-value">{data.episodes.length} 次</span>
              <IconChevron size={16} />
            </span>
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="panel-body">
      {/* 二级页 1：核心灵魂与人设 */}
      {subKey === 'mem-persona' && (
        <>
          <h3 className="section-label list-top">
            <span>Markdown 档案</span>
            <span className="section-count">{personaFiles.length}</span>
          </h3>
          <div className="od-group">
            {personaFiles.map((file) => (
              <button
                key={file.key}
                type="button"
                className="od-row row-button"
                onClick={() => {
                  setEditingTarget({ target: file.key, title: file.title })
                  setDraftContent(file.content)
                }}
              >
                <span className="row-lead">
                  <IconSpark size={20} />
                </span>
                <span className="row-main">
                  <span className="row-title od-truncate">{file.title}</span>
                  <span className="row-sub od-truncate">{file.subtitle}</span>
                </span>
                <span className="row-trail">
                  <span className="row-value mono">{file.key}</span>
                  <IconChevron size={16} />
                </span>
              </button>
            ))}
          </div>
        </>
      )}

      {/* 二级页 2：人物与圈子档案 */}
      {subKey === 'mem-relations' && (
        <>
          <h3 className="section-label list-top">
            <span>人物与圈子</span>
            <span className="section-count">{relationships.length}</span>
          </h3>
          <div className="od-group">
            {relationships.map((rel) => (
              <button
                key={rel.target}
                type="button"
                className="od-row row-button"
                onClick={() => {
                  setEditingTarget({ target: rel.target, title: rel.title, isRelation: true })
                  setDraftContent(rel.content)
                }}
              >
                <span className="row-lead">
                  <IconUser size={20} />
                </span>
                <span className="row-main">
                  <span className="row-title od-truncate">{rel.title}</span>
                  <span className="row-sub od-truncate">{rel.summary}</span>
                </span>
                <span className="row-trail">
                  <span className="row-value mono">{rel.slug}</span>
                  <IconChevron size={16} />
                </span>
              </button>
            ))}

            <button type="button" className="od-row row-button" onClick={() => setAddingRel(true)}>
              <span className="row-lead is-accent">
                <IconPlus size={20} />
              </span>
              <span className="row-main">
                <span className="row-title">新增人物或圈子档案</span>
                <span className="row-sub">记录称呼、协作关系或沟通习惯</span>
              </span>
              <span className="row-trail">
                <IconChevron size={16} />
              </span>
            </button>
          </div>
        </>
      )}

      {/* 二级页 3：技能 */}
      {subKey === 'mem-skills' && (
        <>
          <h3 className="section-label list-top">
            <span>技能</span>
            <span className="section-count">{data.skills.length}</span>
          </h3>
          {data.skills.length === 0 ? (
            <div className="empty-sm">
              <span className="empty-ico">
                <IconBook size={28} />
              </span>
              <p className="empty-title">还没有固化的技能</p>
              <p className="empty-text">不用手动添加，同类任务成功两次后会自动固化成 Markdown 流程。</p>
            </div>
          ) : (
            <div className="od-group">
              {data.skills.map((s) => (
                <button key={s.id} type="button" className="od-row row-button" onClick={() => setSelectedSkill(s)}>
                  <span className="row-lead">
                    <IconBook size={20} />
                  </span>
                  <span className="row-main">
                    <span className="row-title od-truncate">{s.name}</span>
                    <span className="row-sub od-truncate">
                      {s.profile} 画像 · 用过 {s.hits} 次
                    </span>
                  </span>
                  <span className="row-trail">
                    <IconChevron size={16} />
                  </span>
                </button>
              ))}
            </div>
          )}
        </>
      )}

      {/* 二级页 4：事实 */}
      {subKey === 'mem-facts' && (
        <>
          <h3 className="section-label list-top">
            <span>事实</span>
            <span className="section-count">{data.facts.length}</span>
          </h3>
          {data.facts.length === 0 ? (
            <div className="empty-sm">
              <span className="empty-ico">
                <IconInfo size={28} />
              </span>
              <p className="empty-title">还没有事实</p>
              <p className="empty-text">Telos 会在执行任务时记下你的习惯和约定。</p>
            </div>
          ) : (
            <div className="od-group">
              {data.facts.map((f) => (
                <div key={f.key} className="od-row row-static">
                  <span className="row-main">
                    <span className="row-title">{f.label}</span>
                    <span className="row-sub">观察到 {f.hits} 次</span>
                  </span>
                  <span className="row-trail">
                    <span className="row-value">{f.value}</span>
                  </span>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {/* 二级页 5：最近经验 */}
      {subKey === 'mem-episodes' && (
        <>
          <h3 className="section-label list-top">
            <span>最近经验</span>
            <span className="section-count">{data.episodes.length}</span>
          </h3>
          {data.episodes.length === 0 ? (
            <div className="empty-sm">
              <span className="empty-ico">
                <IconClock size={28} />
              </span>
              <p className="empty-title">还没有经验</p>
              <p className="empty-text">任务完成后，每次执行会记在这里。</p>
            </div>
          ) : (
            <div className="od-group">
              {data.episodes.map((e) => (
                <div key={e.id} className="od-row row-static">
                  <span className={`status-ico ${e.outcome === 'completed' ? 'is-ok' : 'is-bad'}`}>
                    {e.outcome === 'completed' ? <IconCheckCircle size={20} /> : <IconMinusCircle size={20} />}
                  </span>
                  <span className="row-main">
                    <span className="row-title od-truncate">{e.title}</span>
                    <span className="row-sub od-truncate">
                      {e.kindLabel} · {e.resourceName} · {Math.max(1, Math.round(e.durationMs / 1000))} 秒
                    </span>
                  </span>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {/* 底弹层：编辑 Markdown 灵魂 / 关系档案 */}
      {editingTarget && (
        <div className="od-sheet-mask" onClick={() => !saving && setEditingTarget(null)}>
          <section className="od-sheet-card" onClick={(e) => e.stopPropagation()} aria-label="编辑档案">
            <div className="sheet-grip" aria-hidden="true" />
            <div className="od-sheet-head">
              <h2 className="od-sheet-title">{editingTarget.title}</h2>
              <button type="button" className="icon-btn" onClick={() => setEditingTarget(null)} aria-label="关闭">
                <IconX size={20} />
              </button>
            </div>
            <div className="od-sheet-body form-stack">
              <label className="field">
                <span className="field-label mono">~/.telos/{editingTarget.target}</span>
                <textarea
                  className="input-text mono"
                  rows={10}
                  value={draftContent}
                  onChange={(e) => setDraftContent(e.target.value)}
                  spellCheck={false}
                />
              </label>
              {editingTarget.isRelation && (
                <button
                  type="button"
                  className="chip-btn is-danger-text"
                  style={{ alignSelf: 'flex-start' }}
                  disabled={saving}
                  onClick={() => void removeRelationship(editingTarget.target)}
                >
                  <IconTrash size={14} /> 删除这份档案
                </button>
              )}
            </div>
            <div className="od-sheet-foot cols-2">
              <button type="button" className="btn-secondary" disabled={saving} onClick={() => setEditingTarget(null)}>
                取消
              </button>
              <button
                type="button"
                className="btn-primary"
                disabled={saving}
                onClick={() => void saveTarget(editingTarget.target, draftContent)}
              >
                {saving ? '保存中…' : '保存生效'}
              </button>
            </div>
          </section>
        </div>
      )}

      {/* 底弹层：新增人物或圈子 */}
      {addingRel && (
        <div className="od-sheet-mask" onClick={() => !saving && setAddingRel(false)}>
          <section className="od-sheet-card" onClick={(e) => e.stopPropagation()} aria-label="新增档案">
            <div className="sheet-grip" aria-hidden="true" />
            <div className="od-sheet-head">
              <h2 className="od-sheet-title">新增人物或圈子</h2>
              <button type="button" className="icon-btn" onClick={() => setAddingRel(false)} aria-label="关闭">
                <IconX size={20} />
              </button>
            </div>
            <form className="od-sheet-form" onSubmit={(e) => void createRelationship(e)}>
              <div className="od-sheet-body form-stack">
                <label className="field">
                  <span className="field-label">类型</span>
                  <select
                    className="input-text"
                    value={relKind}
                    onChange={(e) => setRelKind(e.target.value as 'people' | 'groups')}
                  >
                    <option value="people">人物（people/）</option>
                    <option value="groups">群组（groups/）</option>
                  </select>
                </label>
                <label className="field">
                  <span className="field-label">名称</span>
                  <input
                    className="input-text"
                    value={relSlug}
                    onChange={(e) => setRelSlug(e.target.value)}
                    placeholder="例如：家人、项目组"
                    required
                  />
                </label>
                <label className="field">
                  <span className="field-label">备注内容（Markdown）</span>
                  <textarea
                    className="input-text mono"
                    rows={5}
                    value={relContent}
                    onChange={(e) => setRelContent(e.target.value)}
                    placeholder="称呼、关系或沟通注意点…"
                  />
                </label>
              </div>
              <div className="od-sheet-foot cols-2">
                <button type="button" className="btn-secondary" onClick={() => setAddingRel(false)}>
                  取消
                </button>
                <button type="submit" className="btn-primary" disabled={saving}>
                  创建
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {/* 底弹层：查看固化技能详情 */}
      {selectedSkill && (
        <div className="od-sheet-mask" onClick={() => setSelectedSkill(null)}>
          <section className="od-sheet-card" onClick={(e) => e.stopPropagation()} aria-label="技能详情">
            <div className="sheet-grip" aria-hidden="true" />
            <div className="od-sheet-head">
              <h2 className="od-sheet-title">{selectedSkill.name}</h2>
              <button type="button" className="icon-btn" onClick={() => setSelectedSkill(null)} aria-label="关闭">
                <IconX size={20} />
              </button>
            </div>
            <div className="od-sheet-body form-stack">
              <div className="od-group kv">
                <div className="od-row row-static">
                  <span className="kv-label">执行画像</span>
                  <span className="kv-value">{selectedSkill.profile}</span>
                </div>
                <div className="od-row row-static">
                  <span className="kv-label">调用次数</span>
                  <span className="kv-value">{selectedSkill.hits} 次</span>
                </div>
                <div className="od-row row-static">
                  <span className="kv-label">成功率</span>
                  <span className="kv-value">
                    {selectedSkill.success} / {selectedSkill.attempts}
                  </span>
                </div>
              </div>
              <div className="field">
                <span className="field-label">流程正文（Markdown）</span>
                <pre className="sop">{selectedSkill.body}</pre>
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  )
}
