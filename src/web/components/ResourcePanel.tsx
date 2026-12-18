import { useMemo, useState } from 'react'
import type { CostTier, Resource, ResourceKind, WorkerProfile } from '../../shared/protocol'
import { api } from '../api'
import { resourceList, useStore } from '../store'
import { IconLock, IconPlus, IconResource, IconX } from './Icons'

const DEV_KIND_LABEL: Record<ResourceKind, string> = {
  model: '模型脑力',
  agent: '执行者',
  tool: '工具',
  skill: '技能',
  mcp: 'MCP 服务',
  device: '设备',
}

const ASSISTANT_KIND_LABEL: Record<ResourceKind, string> = {
  model: '思考脑力',
  agent: '执行助手',
  tool: '内置工具',
  skill: '已学会的流程',
  mcp: '外部服务',
  device: '我的设备',
}

const PROFILE_LABEL: Record<WorkerProfile, string> = {
  bash: '极简 Bash',
  general: '通用',
  coder: '编码',
  researcher: '调研',
}

const COST_LABEL: Record<CostTier, string> = {
  free: '免费',
  low: '省钱',
  medium: '均衡',
  high: '高算力',
}

const KINDS: ResourceKind[] = ['agent', 'tool', 'skill', 'mcp', 'device']
const PROFILES: WorkerProfile[] = ['bash', 'general', 'coder', 'researcher']

export function ResourcePanel() {
  const resources = useStore((s) => s.resources)
  const viewMode = useStore((s) => s.viewMode)
  const [adding, setAdding] = useState(false)
  const isDev = viewMode === 'developer'
  const kindLabels = isDev ? DEV_KIND_LABEL : ASSISTANT_KIND_LABEL

  const all = useMemo(() => resourceList(resources), [resources])
  const online = all.filter((r) => r.online).length

  const groups = useMemo(() => {
    const map = new Map<ResourceKind, Resource[]>()
    for (const r of all) {
      const list = map.get(r.kind) ?? []
      list.push(r)
      map.set(r.kind, list)
    }
    return [...map.entries()]
  }, [all])

  return (
    <div className="panel-body">
      <div className="panel-toolbar">
        <span className="toolbar-note">
          <strong>{online}</strong> / {all.length} {isDev ? '在线' : '项能力可用'}
        </span>
        <button className="mini" onClick={() => setAdding((v) => !v)}>
          {adding ? <IconX size={12} /> : <IconPlus size={12} />}
          {adding ? '收起' : '添加'}
        </button>
      </div>

      {adding && <ResourceForm onDone={() => setAdding(false)} kindLabels={kindLabels} />}

      <div className="card-list">
        {all.length === 0 && (
          <div className="panel-empty">
            <IconResource size={18} />
            <p>还没有可用能力。添加模型或执行助手后，系统会自动为你调度。</p>
          </div>
        )}
        {groups.map(([kind, list]) => (
          <div key={kind} className="resource-group">
            <div className="group-label">
              {kindLabels[kind]}
              <span>{list.length}</span>
            </div>
            {list.map((r) => (
              <ResourceCard key={r.id} resource={r} isDev={isDev} />
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

function ResourceCard({ resource, isDev }: { resource: Resource; isDev: boolean }) {
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const notify = useStore((s) => s.notify)
  const openSettings = useStore((s) => s.openSettings)

  async function toggle() {
    setBusy(true)
    try {
      await api(`/api/resources/${resource.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ online: !resource.online }),
      })
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '更新状态失败')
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
      await api(`/api/resources/${resource.id}`, { method: 'DELETE' })
      setConfirming(false)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '删除失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={`res-card${resource.online ? '' : ' is-offline'}`}>
      <div className="res-head">
        <span className={`dot ${resource.online ? 'dot-on' : 'dot-off'}`} />
        <span className="res-name">{resource.name}</span>
        {resource.profile && <span className="profile-tag">{PROFILE_LABEL[resource.profile]}</span>}
        {resource.costTier && <span className="profile-tag">{COST_LABEL[resource.costTier]}</span>}
        {resource.needsApproval && (
          <span className="lock" title="涉及改动前会先征求你的同意">
            <IconLock size={11} />
          </span>
        )}
        {isDev && <span className="res-id mono">{resource.id}</span>}
      </div>
      <p className="res-desc">{resource.description}</p>
      {resource.tags.length > 0 && (
        <div className="tags">
          {resource.tags.map((t) => (
            <span key={t} className="tag">
              {t}
            </span>
          ))}
        </div>
      )}
      <div className="res-foot">
        {resource.kind === 'model' ? (
          <button className="link-btn" onClick={() => openSettings('models')}>
            管理模型
          </button>
        ) : (
          <>
            <button className="link-btn" onClick={() => void toggle()} disabled={busy}>
              {resource.online ? '暂停使用' : '重新启用'}
            </button>
            <button
              className={`link-btn danger${confirming ? ' is-confirming' : ''}`}
              onClick={() => void remove()}
              onBlur={() => setConfirming(false)}
              disabled={busy}
              title={confirming ? '再点一次确认删除' : '删除'}
            >
              {confirming ? '确认删除' : '删除'}
            </button>
            {confirming && (
              <button
                className="link-btn"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setConfirming(false)}
              >
                取消
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}

function ResourceForm({
  onDone,
  kindLabels,
}: {
  onDone: () => void
  kindLabels: Record<ResourceKind, string>
}) {
  const [kind, setKind] = useState<ResourceKind>('agent')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [tags, setTags] = useState('')
  const [profile, setProfile] = useState<WorkerProfile>('bash')
  const [error, setError] = useState('')

  async function submit() {
    setError('')
    try {
      await api('/api/resources', {
        method: 'POST',
        body: JSON.stringify({
          kind,
          name,
          description,
          tags: tags
            .split(/[,，\s]+/)
            .map((t) => t.trim())
            .filter(Boolean),
          profile: kind === 'agent' ? profile : null,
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
        <label>类型</label>
        <select value={kind} onChange={(e) => setKind(e.target.value as ResourceKind)}>
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {kindLabels[k]}
            </option>
          ))}
        </select>
      </div>
      <div className="form-row">
        <label>名称</label>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：文件整理助手" />
      </div>
      <div className="form-row">
        <label>能力</label>
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={2}
          placeholder="一句话说明它擅长做什么，助手会自动按需调用它"
        />
      </div>
      <div className="form-row">
        <label>标签</label>
        <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="bash, 脚本, 整理" />
      </div>
      {kind === 'agent' && (
        <div className="form-row">
          <label>执行方式</label>
          <select value={profile} onChange={(e) => setProfile(e.target.value as WorkerProfile)}>
            {PROFILES.map((p) => (
              <option key={p} value={p}>
                {PROFILE_LABEL[p]}（
                {p === 'bash'
                  ? '仅单一 bash'
                  : p === 'general'
                    ? '文件+bash+网页'
                    : p === 'coder'
                      ? '文件+bash'
                      : '只读文件+网页'}
                ）
              </option>
            ))}
          </select>
        </div>
      )}
      {error && <div className="form-error">{error}</div>}
      <button className="submit" onClick={() => void submit()} disabled={!name.trim() || !description.trim()}>
        添加能力
      </button>
    </div>
  )
}
