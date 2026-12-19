import { useCallback, useEffect, useState } from 'react'
import type { PersonaFileView, PersonaSnapshot, RelationshipEntry } from '../../shared/protocol'
import { api } from '../api'
import { useStore } from '../store'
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
  persona?: PersonaSnapshot
}

type MemoryTab = 'persona' | 'skills'

export function MemoryPanel() {
  const notify = useStore((s) => s.notify)
  const setAssistantName = useStore((s) => s.setAssistantName)

  const [data, setData] = useState<Snapshot | null>(null)
  const [tab, setTab] = useState<MemoryTab>('persona')
  const [openSkill, setOpenSkill] = useState<string | null>(null)
  const [openFile, setOpenFile] = useState<string | null>('SOUL.md')
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [savingTarget, setSavingTarget] = useState<string | null>(null)

  const [addingRel, setAddingRel] = useState(false)
  const [relKind, setRelKind] = useState<'people' | 'groups'>('people')
  const [relSlug, setRelSlug] = useState('')
  const [relContent, setRelContent] = useState('')

  const refresh = useCallback(() => {
    void api<Snapshot>('/api/memory')
      .then((res) => {
        setData(res)
        if (res.persona) {
          const nextDrafts: Record<string, string> = {}
          for (const f of res.persona.files) nextDrafts[f.key] = f.content
          for (const r of res.persona.relationships) nextDrafts[r.target] = r.content
          setDrafts(nextDrafts)
        }
      })
      .catch(() => setData({ skills: [], facts: [], episodes: [] }))
  }, [])

  useEffect(refresh, [refresh])

  async function saveTarget(target: string, content: string) {
    setSavingTarget(target)
    try {
      const nextPersona = await api<PersonaSnapshot>('/api/persona', {
        method: 'PUT',
        body: JSON.stringify({ target, content, mode: 'replace' }),
      })
      setData((prev) => (prev ? { ...prev, persona: nextPersona } : prev))
      if (nextPersona.assistantName) {
        setAssistantName(nextPersona.assistantName)
      }
      notify('info', `已保存 ${target}，下一轮对话起立即生效`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '保存失败')
    } finally {
      setSavingTarget(null)
    }
  }

  async function createRelationship(e: React.FormEvent) {
    e.preventDefault()
    const slug = relSlug.trim()
    if (!slug) return
    const target = `${relKind}/${slug}.md`
    const body =
      relContent.trim() ||
      `# ${slug}\n\n- **关系：** \n- **备注：** \n`
    await saveTarget(target, body)
    setRelSlug('')
    setRelContent('')
    setAddingRel(false)
    setDrafts((prev) => ({ ...prev, [target]: body }))
    setOpenFile(target)
  }

  async function removeRelationship(target: string) {
    setSavingTarget(target)
    try {
      const nextPersona = await api<PersonaSnapshot>(`/api/persona?target=${encodeURIComponent(target)}`, {
        method: 'DELETE',
      })
      setData((prev) => (prev ? { ...prev, persona: nextPersona } : prev))
      notify('info', `已移除 ${target}`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '移除失败')
    } finally {
      setSavingTarget(null)
    }
  }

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

  const personaFiles: PersonaFileView[] = data.persona?.files ?? []
  const relationships: RelationshipEntry[] = data.persona?.relationships ?? []

  return (
    <div className="panel-body">
      <div className="panel-toolbar">
        <div className="segmented">
          <button
            type="button"
            className={`seg${tab === 'persona' ? ' seg-on' : ''}`}
            onClick={() => setTab('persona')}
          >
            灵魂与个人提示词
          </button>
          <button
            type="button"
            className={`seg${tab === 'skills' ? ' seg-on' : ''}`}
            onClick={() => setTab('skills')}
          >
            固化技能（{data.skills.length}）
          </button>
        </div>
        <button className="mini" onClick={refresh}>
          刷新
        </button>
      </div>

      {tab === 'persona' && (
        <>
          <div className="persona-intro-banner">
            <p>
              已接入 <strong>Muse 同款灵魂与记忆演化体系 × Telos 一切皆资源自主调度提示词</strong>。
              这些文件助手会在日常对话中主动维护，你也可以随时点开直接编辑；实时合并后的完整提示词镜像保存在工作区{' '}
              <code className="mono">system/system_prompt.md</code>。
            </p>
          </div>

          <div className="card-list">
            {personaFiles.map((file) => {
              const expanded = openFile === file.key
              const currentDraft = drafts[file.key] ?? file.content
              const dirty = currentDraft !== file.content
              return (
                <div key={file.key} className={`card persona-file-card${expanded ? ' is-open' : ''}`}>
                  <div
                    className="persona-file-head"
                    role="button"
                    tabIndex={0}
                    onClick={() => setOpenFile(expanded ? null : file.key)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        setOpenFile(expanded ? null : file.key)
                      }
                    }}
                  >
                    <div className="persona-file-meta">
                      <span className="card-title">{file.title}</span>
                      <span className="card-meta">{file.subtitle}</span>
                    </div>
                    <span className="persona-file-badge mono">
                      {dirty ? '未保存' : `${file.size}B`} {expanded ? '▾' : '›'}
                    </span>
                  </div>

                  {expanded && (
                    <div className="persona-editor-wrap">
                      <textarea
                        className="persona-textarea mono"
                        rows={9}
                        value={currentDraft}
                        onChange={(e) => setDrafts((prev) => ({ ...prev, [file.key]: e.target.value }))}
                        spellCheck={false}
                      />
                      <div className="persona-editor-actions">
                        <span className="card-meta">存放于 ~/.telos/{file.key}</span>
                        <div style={{ display: 'flex', gap: 8 }}>
                          {dirty && (
                            <button
                              type="button"
                              className="mini"
                              onClick={() => setDrafts((prev) => ({ ...prev, [file.key]: file.content }))}
                            >
                              还原
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn-primary mini-primary"
                            disabled={savingTarget === file.key}
                            onClick={() => void saveTarget(file.key, currentDraft)}
                          >
                            {savingTarget === file.key ? '保存中…' : '保存生效'}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>

          <div className="panel-sub" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>人脉与圈子图谱（people / groups · {relationships.length}）</span>
            <button type="button" className="mini" onClick={() => setAddingRel((v) => !v)}>
              {addingRel ? '取消' : '+ 新增档案'}
            </button>
          </div>

          {addingRel && (
            <form className="card persona-add-form" onSubmit={(e) => void createRelationship(e)}>
              <div className="persona-add-row">
                <select value={relKind} onChange={(e) => setRelKind(e.target.value as 'people' | 'groups')}>  
                  <option value="people">人物（people/）</option>
                  <option value="groups">群组/团队（groups/）</option>
                </select>
                <input
                  value={relSlug}
                  onChange={(e) => setRelSlug(e.target.value)}
                  placeholder="姓名或圈子名，如：家人、王工、项目组"
                  required
                />
              </div>
              <textarea
                className="persona-textarea mono"
                rows={4}
                value={relContent}
                onChange={(e) => setRelContent(e.target.value)}
                placeholder="可选：写下他的称呼、与你的关系、喜好或沟通注意点…"
              />
              <div className="persona-editor-actions">
                <span className="card-meta">对话提到该人物或群组时，助手会自动读取这份档案</span>
                <button type="submit" className="btn-primary mini-primary">
                  创建档案
                </button>
              </div>
            </form>
          )}

          {relationships.length === 0 ? (
            <div className="panel-empty">
              <p>还没有人物或群组档案。在聊天中自然聊起家人、朋友或团队时，助手会自动为你建档记住。</p>
            </div>
          ) : (
            <div className="card-list">
              {relationships.map((rel) => {
                const expanded = openFile === rel.target
                const currentDraft = drafts[rel.target] ?? rel.content
                return (
                  <div key={rel.target} className="card persona-file-card">
                    <div
                      className="persona-file-head"
                      role="button"
                      tabIndex={0}
                      onClick={() => setOpenFile(expanded ? null : rel.target)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          setOpenFile(expanded ? null : rel.target)
                        }
                      }}
                    >
                      <div className="persona-file-meta">
                        <span className="card-title">
                          {rel.kind === 'person' ? '👤' : '👥'} {rel.title}
                        </span>
                        <span className="card-meta">{rel.summary}</span>
                      </div>
                      <span className="persona-file-badge mono">
                        {rel.target} {expanded ? '▾' : '›'}
                      </span>
                    </div>
                    {expanded && (
                      <div className="persona-editor-wrap">
                        <textarea
                          className="persona-textarea mono"
                          rows={6}
                          value={currentDraft}
                          onChange={(e) => setDrafts((prev) => ({ ...prev, [rel.target]: e.target.value }))}
                          spellCheck={false}
                        />
                        <div className="persona-editor-actions">
                          <button
                            type="button"
                            className="mini"
                            disabled={savingTarget === rel.target}
                            onClick={() => void removeRelationship(rel.target)}
                          >
                            删除档案
                          </button>
                          <button
                            type="button"
                            className="btn-primary mini-primary"
                            disabled={savingTarget === rel.target}
                            onClick={() => void saveTarget(rel.target, currentDraft)}
                          >
                            {savingTarget === rel.target ? '保存中…' : '保存修改'}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </>
      )}

      {tab === 'skills' && (
        <>
          <div className="card-list">
            {data.skills.length === 0 && (
              <div className="panel-empty">
                <IconSpark size={18} />
                <p>还没有自动固化技能。同类任务成功两次后，会自动固化成 SOP 并注册进统一资源池。</p>
              </div>
            )}

            {data.skills.map((s) => {
              const expanded = openSkill === s.id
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
                  <button className="mem-toggle" onClick={() => setOpenSkill(expanded ? null : s.id)}>
                    {expanded ? '收起 SOP' : '查看 SOP'}
                  </button>
                  {expanded && <pre className="mem-body">{s.body}</pre>}
                </div>
              )
            })}
          </div>

          {data.facts.length > 0 && (
            <>
              <div className="panel-sub">资源调度习惯</div>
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
              <div className="panel-sub">最近的执行经验</div>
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
        </>
      )}
    </div>
  )
}
