import { useEffect, useState } from 'react'
import type { Resource } from '../../shared/protocol'
import { api } from '../api'
import { useStore } from '../store'
import { IconLock, IconPlus, IconTrash, IconX, TelosSemanticIcon } from './Icons'

export function ResourceEditorModal() {
  const inspectingId = useStore((s) => s.inspectingResourceId)
  const resources = useStore((s) => s.resources)
  const setInspectingId = useStore((s) => s.setInspectingResourceId)
  const notify = useStore((s) => s.notify)

  const isCreating = inspectingId === '__new__'
  const existing: Resource | null = inspectingId && !isCreating ? (resources[inspectingId] ?? null) : null

  const [name, setName] = useState('')
  const [kind, setKind] = useState('tool')
  const [categoryLabel, setCategoryLabel] = useState('')
  const [description, setDescription] = useState('')
  const [content, setContent] = useState('')
  const [envName, setEnvName] = useState('')
  const [secret, setSecret] = useState('')
  const [clearSecret, setClearSecret] = useState(false)
  const [online, setOnline] = useState(true)
  const [needsApproval, setNeedsApproval] = useState(false)
  const [fields, setFields] = useState<Array<{ key: string; value: string }>>([])
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)

  useEffect(() => {
    if (!inspectingId) return
    setConfirmDelete(false)
    setSecret('')
    setClearSecret(false)
    if (existing) {
      setName(existing.name)
      setKind(existing.kind)
      setCategoryLabel(existing.categoryLabel ?? '')
      setDescription(existing.description)
      setContent(existing.content ?? '')
      setEnvName(existing.envName ?? '')
      setOnline(existing.online)
      setNeedsApproval(existing.needsApproval)
      setFields(
        Object.entries(existing.fields ?? {}).map(([key, value]) => ({ key, value })),
      )
    } else if (isCreating) {
      setName('')
      setKind('api_key')
      setCategoryLabel('凭据与资源')
      setDescription('')
      setContent('')
      setEnvName('')
      setOnline(true)
      setNeedsApproval(false)
      setFields([])
    }
  }, [inspectingId, existing, isCreating])

  if (!inspectingId || (!isCreating && !existing)) return null

  const isBuiltinProtected = Boolean(
    existing && (existing.id.startsWith('builtin-') || existing.id.startsWith('model-') || existing.id.startsWith('ext-')),
  )

  async function save() {
    if (!name.trim() || !description.trim() || saving) return
    setSaving(true)
    const fieldMap: Record<string, string> = {}
    for (const f of fields) {
      if (f.key.trim()) fieldMap[f.key.trim()] = f.value
    }

    try {
      if (isCreating) {
        await api('/api/resources', {
          method: 'POST',
          body: JSON.stringify({
            kind: kind.trim() || 'custom',
            categoryLabel: categoryLabel.trim() || undefined,
            name: name.trim(),
            description: description.trim(),
            content: content.trim() || undefined,
            envName: envName.trim() || undefined,
            ...(secret.trim() ? { secret: secret.trim() } : {}),
            fields: Object.keys(fieldMap).length > 0 ? fieldMap : undefined,
            needsApproval,
          }),
        })
        notify('info', `已添加资源「${name.trim()}」`)
      } else if (existing) {
        await api(`/api/resources/${existing.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            categoryLabel: categoryLabel.trim() || undefined,
            name: name.trim(),
            description: description.trim(),
            content,
            envName: envName.trim(),
            ...(clearSecret ? { secret: '' } : secret.trim() ? { secret: secret.trim() } : {}),
            fields: fieldMap,
            online,
            needsApproval,
          }),
        })
        notify('info', '已保存资源修改')
      }
      setInspectingId(null)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '保存资源失败')
    } finally {
      setSaving(false)
    }
  }

  async function remove() {
    if (!existing || saving) return
    setSaving(true)
    try {
      await api(`/api/resources/${existing.id}`, { method: 'DELETE' })
      notify('info', `已移除资源「${existing.name}」`)
      setInspectingId(null)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '删除资源失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="od-sheet-mask" onClick={() => setInspectingId(null)}>
      <div className="od-sheet resource-editor-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="od-sheet-head">
          <div className="resource-sheet-title-wrap">
            <span className="genui-icon-badge" style={{ '--genui-accent': '#06b6d4' } as React.CSSProperties}>
              <TelosSemanticIcon name={existing?.icon ?? kind} size={18} />
            </span>
            <div>
              <h3 className="od-sheet-title">{isCreating ? '新建资源' : '资源详情与修改'}</h3>
              <p className="od-sheet-sub">{existing ? existing.id : '自定义配置、结构化键值或加密密钥'}</p>
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={() => setInspectingId(null)} aria-label="关闭">
            <IconX size={19} />
          </button>
        </div>

        <div className="od-sheet-body resource-editor-body">
          <label className="field-block">
            <span className="field-label">名称</span>
            <input
              type="text"
              className="od-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：生产数据库只读连接 / DeepSeek 备用密钥"
            />
          </label>

          <div className="field-grid-2">
            <label className="field-block">
              <span className="field-label">分类标签</span>
              <input
                type="text"
                className="od-input"
                value={categoryLabel}
                onChange={(e) => setCategoryLabel(e.target.value)}
                placeholder="如 API Key / 数据库 / SOP"
              />
            </label>
            {isCreating && (
              <label className="field-block">
                <span className="field-label">类型标识</span>
                <input
                  type="text"
                  className="od-input mono"
                  value={kind}
                  onChange={(e) => setKind(e.target.value)}
                  placeholder="api_key / skill / database"
                />
              </label>
            )}
          </div>

          <label className="field-block">
            <span className="field-label">用途摘要</span>
            <textarea
              className="od-textarea"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="供助手调度时判断何时使用该资源…"
            />
          </label>

          <div className="od-group">
            {!isCreating && (
              <div className="od-row">
                <div className="row-main">
                  <span className="row-title">启用状态</span>
                  <span className="row-sub">关闭后助手将不再自动调度该资源</span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={online}
                  className="od-switch"
                  onClick={() => setOnline((v) => !v)}
                >
                  <span className="od-switch-knob" />
                </button>
              </div>
            )}
            <div className="od-row">
              <div className="row-main">
                <span className="row-title">调用前需我批准</span>
                <span className="row-sub">开启后每次使用前弹出人工审批卡片</span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={needsApproval}
                className="od-switch"
                onClick={() => setNeedsApproval((v) => !v)}
              >
                <span className="od-switch-knob" />
              </button>
            </div>
          </div>

          <div className="field-block">
            <div className="field-head-row">
              <span className="field-label">结构化键值属性</span>
              <button
                type="button"
                className="text-action-btn"
                onClick={() => setFields((prev) => [...prev, { key: '', value: '' }])}
              >
                <IconPlus size={13} />
                <span>添加字段</span>
              </button>
            </div>
            {fields.length > 0 && (
              <div className="kv-edit-list">
                {fields.map((item, idx) => (
                  <div key={idx} className="kv-edit-row">
                    <input
                      type="text"
                      className="od-input"
                      placeholder="字段名"
                      value={item.key}
                      onChange={(e) =>
                        setFields((prev) => prev.map((x, i) => (i === idx ? { ...x, key: e.target.value } : x)))
                      }
                    />
                    <input
                      type="text"
                      className="od-input mono"
                      placeholder="值"
                      value={item.value}
                      onChange={(e) =>
                        setFields((prev) => prev.map((x, i) => (i === idx ? { ...x, value: e.target.value } : x)))
                      }
                    />
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => setFields((prev) => prev.filter((_, i) => i !== idx))}
                      aria-label="删除字段"
                    >
                      <IconX size={15} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="field-grid-2">
            <label className="field-block">
              <span className="field-label">注入环境变量名（可选）</span>
              <input
                type="text"
                className="od-input mono"
                value={envName}
                onChange={(e) => setEnvName(e.target.value)}
                placeholder="如 OPENAI_API_KEY"
              />
            </label>
            <label className="field-block">
              <span className="field-label">
                <IconLock size={12} /> 加密保险箱密钥（可选）
              </span>
              <input
                type="password"
                className="od-input mono"
                value={secret}
                onChange={(e) => {
                  setSecret(e.target.value)
                  if (e.target.value) setClearSecret(false)
                }}
                placeholder={
                  clearSecret
                    ? '保存后将清除已存密钥'
                    : existing?.hasSecret
                      ? `已存 ${existing.secretMask || '••••'}（留空保持不变）`
                      : '输入密钥，原文永不外露'
                }
              />
            </label>
          </div>

          {existing?.hasSecret && !clearSecret && (
            <button type="button" className="text-danger-link" onClick={() => setClearSecret(true)}>
              清除已保存的加密密钥
            </button>
          )}

          <label className="field-block">
            <span className="field-label">详细说明 / SOP 内容（Markdown）</span>
            <textarea
              className="od-textarea mono"
              rows={4}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="可选：工作流步骤、连接示例或注意事项…"
            />
          </label>
        </div>

        <div className="od-sheet-foot resource-sheet-foot">
          {existing && !isBuiltinProtected && (
            confirmDelete ? (
              <button type="button" className="btn-danger" disabled={saving} onClick={() => void remove()}>
                确认永久删除
              </button>
            ) : (
              <button type="button" className="btn-secondary is-danger-text" onClick={() => setConfirmDelete(true)}>
                <IconTrash size={14} />
                <span>删除资源</span>
              </button>
            )
          )}
          <div className="sheet-foot-right">
            <button type="button" className="btn-secondary" onClick={() => setInspectingId(null)}>
              取消
            </button>
            <button
              type="button"
              className="btn-primary"
              disabled={saving || !name.trim() || !description.trim()}
              onClick={() => void save()}
            >
              {saving ? '保存中…' : '保存'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
