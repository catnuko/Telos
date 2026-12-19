import { useMemo, useState } from 'react'
import type { CostTier, Resource, ResourceKind } from '../../shared/protocol'
import { api } from '../api'
import { resourceList, useStore } from '../store'
import { IconLock, IconResource } from './Icons'

const KIND_LABEL: Record<ResourceKind, string> = {
  model: '思考脑力（由系统自动路由）',
  device: '物理设备（本机与远程电脑/服务器）',
  mcp: '外部 MCP 服务',
  tool: '内置核心能力',
  skill: '已沉淀流程（SOP）',
  agent: '自定义节点',
}

const COST_LABEL: Record<CostTier, string> = {
  free: '免费',
  low: '省钱',
  medium: '均衡',
  high: '高算力',
}

export function ResourcePanel() {
  const resources = useStore((s) => s.resources)
  const openSettings = useStore((s) => s.openSettings)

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
          <strong>{online}</strong> / {all.length} 项能力与设备在线
        </span>
        <div style={{ display: 'flex', gap: 6 }}>
          <button className="mini" onClick={() => openSettings('external')}>
            接入远程设备 / MCP
          </button>
          <button className="mini" onClick={() => openSettings('models')}>
            模型池
          </button>
        </div>
      </div>

      <div className="persona-intro-banner">
        <p>
          <strong>本机能力由主助手直连秒调，算力档位由系统自动路由</strong>；接入公司电脑、云服务器等远程设备后，助手可随时跨设备为你执行任务。
        </p>
      </div>

      <div className="card-list">
        {all.length === 0 && (
          <div className="panel-empty">
            <IconResource size={18} />
            <p>还没有可用能力。前往设置添加模型或远程设备即可开始使用。</p>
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
  const openSettings = useStore((s) => s.openSettings)

  const isCoreBuiltin =
    resource.id === 'res-device-local' || resource.id === 'res-browser' || resource.id === 'res-scheduler'
  const isManagedExternal = Boolean(resource.meta?.managedExternal)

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
        {resource.costTier && <span className="profile-tag">{COST_LABEL[resource.costTier]}</span>}
        {resource.needsApproval && (
          <span className="lock" title="涉及改动前会先征求你的同意">
            <IconLock size={11} />
          </span>
        )}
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
        ) : isManagedExternal ? (
          <button className="link-btn" onClick={() => openSettings('external')}>
            配置连接与探测
          </button>
        ) : isCoreBuiltin ? (
          <span className="card-meta">主助手内置直连</span>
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
