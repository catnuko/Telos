import { useMemo, useState } from 'react'
import type { Resource, ResourceKind, WorkerProfile } from '../../shared/protocol'
import { api } from '../api'
import { resourceList, useStore } from '../store'
import { IconLock, IconPlus, IconResource, IconX } from './Icons'

const KIND_LABEL: Record<ResourceKind, string> = {
  agent: '执行者',
  skill: '技能',
  mcp: 'MCP 服务',
  device: '设备',
}

const PROFILE_LABEL: Record<WorkerProfile, string> = {
  general: '通用',
  coder: '编码',
  researcher: '调研',
}

const KINDS: ResourceKind[] = ['agent', 'skill', 'mcp', 'device']
const PROFILES: WorkerProfile[] = ['general', 'coder', 'researcher']

export function ResourcePanel() {
  const resources = useStore((s) => s.resources)
  const [adding, setAdding] = useState(false)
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
          <strong>{online}</strong> / {all.length} 在线
        </span>
        <button className="mini" onClick={() => setAdding((v) => !v)}>
          {adding ? <IconX size={12} /> : <IconPlus size={12} />}
          {adding ? '收起' : '添加'}
        </button>
      </div>

      {adding && <ResourceForm onDone={() => setAdding(false)} />}

      <div className="card-list">
        {all.length === 0 && (
          <div className="panel-empty">
            <IconResource size={18} />
            <p>没有资源。执行者是能被派活的能力单元，先加一个。</p>
          </div>
        )}
        {groups.map(([kind, list]) => (
          <div key={kind} className="resource-group">
            <div className="group-label">
              {KIND_LABEL[kind]}
              <span>{list.length}</span>
            </div>
            {list.map((r) => (
              <ResourceCard key={r.id} resource={r} />
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

function ResourceCard({ resource }: { resource: Resource }) {
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const notify = useStore((s) => s.notify)

  async function toggle() {
    setBusy(true)
    try {
      await api(`/api/resources/${resource.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ online: !resource.online }),
      })
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '更新资源状态失败')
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
      notify('error', err instanceof Error ? err.message : '删除资源失败')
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
        {resource.needsApproval && (
          <span className="lock" title="写操作需要人工批准">
            <IconLock size={11} />
          </span>
        )}
        <span className="res-id mono">{resource.id}</span>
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
        <button className="link-btn" onClick={() => void toggle()} disabled={busy}>
          {resource.online ? '停用' : '启用'}
        </button>
        <button
          className={`link-btn danger${confirming ? ' is-confirming' : ''}`}
          onClick={() => void remove()}
          onBlur={() => setConfirming(false)}
          disabled={busy}
          title={confirming ? '再点一次确认删除' : '删除资源'}
        >
          {confirming ? '确认删除' : '删除'}
        </button>
        {confirming && (
          <button className="link-btn" onMouseDown={(e) => e.preventDefault()} onClick={() => setConfirming(false)}>
            取消
          </button>
        )}
      </div>
    </div>
  )
}

function ResourceForm({ onDone }: { onDone: () => void }) {
  const [kind, setKind] = useState<ResourceKind>('agent')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [tags, setTags] = useState('')
  const [profile, setProfile] = useState<WorkerProfile>('general')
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
              {KIND_LABEL[k]}
            </option>
          ))}
        </select>
      </div>
      <div className="form-row">
        <label>名称</label>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：编码执行者" />
      </div>
      <div className="form-row">
        <label>能力</label>
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={2}
          placeholder="一句话说明它能做什么，主控靠这段描述做路由"
        />
      </div>
      <div className="form-row">
        <label>标签</label>
        <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="编码, 脚本, 重构" />
      </div>
      {kind === 'agent' && (
        <div className="form-row">
          <label>工具画像</label>
          <select value={profile} onChange={(e) => setProfile(e.target.value as WorkerProfile)}>
            {PROFILES.map((p) => (
              <option key={p} value={p}>
                {PROFILE_LABEL[p]}（{p === 'general' ? '文件+命令+网页' : p === 'coder' ? '文件+命令' : '文件+网页'}）
              </option>
            ))}
          </select>
        </div>
      )}
      {error && <div className="form-error">{error}</div>}
      <button className="submit" onClick={() => void submit()} disabled={!name.trim() || !description.trim()}>
        注册资源
      </button>
    </div>
  )
}
