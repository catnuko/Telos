import { useMemo, useState } from 'react'
import type { CostTier, Resource, ResourceKind } from '../../shared/protocol'
import { api } from '../api'
import { resourceList, useStore } from '../store'
import {
  IconAlert,
  IconBook,
  IconCheckCircle,
  IconChevron,
  IconCpu,
  IconInfo,
  IconLock,
  IconPlug,
  IconPlus,
  IconResource,
  IconSmartphone,
  IconSpark,
  IconX,
} from './Icons'

export type CapGroupKey = 'model' | 'agent' | 'tool' | 'external' | 'skill'

export const CAP_GROUP_META: Record<CapGroupKey, { label: string; icon: typeof IconSpark }> = {
  model: { label: '模型', icon: IconSpark },
  agent: { label: '执行者', icon: IconCpu },
  tool: { label: '内置工具', icon: IconResource },
  external: { label: '外部连接', icon: IconPlug },
  skill: { label: '已学会的流程', icon: IconBook },
}

const COST_LABEL: Record<CostTier, string> = {
  free: '免费',
  low: '省钱档',
  medium: '均衡档',
  high: '强力档',
}

const CAP_GROUPS: CapGroupKey[] = ['model', 'agent', 'tool', 'external', 'skill']

function matchGroup(kind: ResourceKind, group: CapGroupKey): boolean {
  if (group === 'external') {
    return kind !== 'model' && kind !== 'agent' && kind !== 'tool' && kind !== 'skill'
  }
  return kind === group
}

function groupStatusText(items: Resource[], group: CapGroupKey): string {
  if (items.length === 0) return group === 'model' ? '点击连接大脑' : '还没有添加'
  const off = items.filter((r) => !r.online).length
  return off > 0 ? `${off} 项离线` : '全部可用'
}

export function ResourcePanel({
  subGroup,
  onSelectGroup,
}: {
  subGroup?: CapGroupKey | null
  onSelectGroup?: (g: CapGroupKey) => void
}) {
  const resources = useStore((s) => s.resources)
  const openSettings = useStore((s) => s.openSettings)
  const notify = useStore((s) => s.notify)

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [skillInfoOpen, setSkillInfoOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  const all = useMemo(() => resourceList(resources), [resources])
  const selected = selectedId ? resources[selectedId] ?? null : null

  async function toggleApproval(res: Resource) {
    if (busy) return
    setBusy(true)
    try {
      await api(`/api/resources/${res.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ needsApproval: !res.needsApproval }),
      })
      notify('info', !res.needsApproval ? '已开启调用前确认' : '已设为自动放行')
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '更新失败')
    } finally {
      setBusy(false)
    }
  }

  // 一级入口行（严格对齐 Open Design renderCaps：一级只有名称、数量和状态，点进去才看条目）
  if (!subGroup) {
    return (
      <div className="panel-body">
        <div className="od-group list-top">
          {CAP_GROUPS.map((g) => {
            const meta = CAP_GROUP_META[g]
            const Icon = meta.icon
            const items = all.filter((r) => matchGroup(r.kind, g))
            const val =
              g === 'model'
                ? items.length === 1
                  ? items[0]!.name
                  : items.length > 1
                    ? `${items.length} 个`
                    : '未连接'
                : `${items.length} 个`
            return (
              <button
                key={g}
                type="button"
                className="od-row row-button entry-row"
                onClick={() => onSelectGroup?.(g)}
              >
                <span className="row-lead">
                  <Icon size={20} />
                </span>
                <span className="row-main">
                  <span className="row-title">{meta.label}</span>
                  <span className="row-sub od-truncate">{groupStatusText(items, g)}</span>
                </span>
                <span className="row-trail">
                  <span className="row-value">{val}</span>
                  <IconChevron size={16} />
                </span>
              </button>
            )
          })}
        </div>
      </div>
    )
  }

  // 二级列表页（严格对齐 Open Design renderSubCaps）
  const items = all.filter((r) => matchGroup(r.kind, subGroup))
  const meta = CAP_GROUP_META[subGroup]
  const Icon = meta.icon
  const onlineModels = items.filter((r) => r.online)

  return (
    <div className="panel-body">
      {subGroup === 'model' && (
        <div className={`detail-hero list-top${onlineModels.length > 0 ? '' : ' is-needs'}`}>
          <div className="detail-status">
            {onlineModels.length > 0 ? <IconCheckCircle size={20} /> : <IconAlert size={20} />}
            <span>{onlineModels.length > 0 ? `已连接 ${onlineModels.length} 个模型` : '等待接入大脑'}</span>
          </div>
          <p className="detail-meta">
            支持 OpenAI 兼容接口、Anthropic 兼容接口和本地 Ollama。密钥保存在你自己的电脑上，只用来连接模型服务。
          </p>
        </div>
      )}

      {subGroup === 'skill' && (
        <p className="lead-text list-top">同类任务成功两次后，Telos 会把流程固化成技能，派发时注入执行者上下文。</p>
      )}

      <h3 className="section-label">
        <span>{subGroup === 'external' ? '连接与设备' : meta.label}</span>
        <span className="section-count">{items.length}</span>
      </h3>

      <div className="od-group">
        {items.map((r) => {
          const ItemIcon = r.kind === 'device' ? IconSmartphone : Icon
          return (
            <button
              key={r.id}
              type="button"
              className={`od-row row-button${r.online ? '' : ' row-off'}`}
              onClick={() => setSelectedId(r.id)}
            >
              <span className="row-lead">
                <ItemIcon size={20} />
              </span>
              <span className="row-main">
                <span className="row-title od-truncate">{r.name}</span>
                <span className="row-sub od-truncate">{r.description}</span>
              </span>
              <span className="row-trail">
                {r.needsApproval && <IconLock size={15} />}
                <span className={`dot ${r.online ? 'dot-ok' : 'dot-off'}`} />
                <IconChevron size={16} />
              </span>
            </button>
          )
        })}

        {subGroup === 'model' && (
          <button type="button" className="od-row row-button" onClick={() => openSettings('models', 'openai')}>
            <span className="row-lead is-accent">
              <IconPlus size={20} />
            </span>
            <span className="row-main">
              <span className="row-title">添加模型</span>
              <span className="row-sub od-truncate">OpenAI 兼容 · Anthropic 兼容 · 本地 Ollama</span>
            </span>
            <span className="row-trail">
              <IconChevron size={16} />
            </span>
          </button>
        )}

        {subGroup === 'external' && (
          <button type="button" className="od-row row-button" onClick={() => openSettings('external')}>
            <span className="row-lead is-accent">
              <IconPlus size={20} />
            </span>
            <span className="row-main">
              <span className="row-title">添加连接或设备</span>
              <span className="row-sub od-truncate">接入 MCP 服务，或把任务派到另一台电脑</span>
            </span>
            <span className="row-trail">
              <IconChevron size={16} />
            </span>
          </button>
        )}

        {subGroup === 'skill' && (
          <button type="button" className="od-row row-button" onClick={() => setSkillInfoOpen(true)}>
            <span className="row-lead">
              <IconInfo size={20} />
            </span>
            <span className="row-main">
              <span className="row-title">技能从哪里来</span>
              <span className="row-sub od-truncate">不用手动添加，同类任务成功两次后自动固化</span>
            </span>
            <span className="row-trail">
              <IconChevron size={16} />
            </span>
          </button>
        )}
      </div>

      {/* 能力详情底弹层 */}
      {selected && (
        <div className="od-sheet-mask" onClick={() => setSelectedId(null)}>
          <section className="od-sheet-card" onClick={(e) => e.stopPropagation()} aria-label="能力详情">
            <div className="sheet-grip" aria-hidden="true" />
            <div className="od-sheet-head">
              <h2 className="od-sheet-title">{selected.name}</h2>
              <button type="button" className="icon-btn" onClick={() => setSelectedId(null)} aria-label="关闭">
                <IconX size={20} />
              </button>
            </div>
            <div className="od-sheet-body form-stack">
              <p className="sheet-text">{selected.description}</p>
              <div className="od-group kv">
                <div className="od-row row-static">
                  <span className="kv-label">类别</span>
                  <span className="kv-value">{meta.label}</span>
                </div>
                <div className="od-row row-static">
                  <span className="kv-label">状态</span>
                  <span className="kv-value">{selected.online ? '在线可用' : '离线'}</span>
                </div>
                {selected.costTier && (
                  <div className="od-row row-static">
                    <span className="kv-label">成本档位</span>
                    <span className="kv-value">{COST_LABEL[selected.costTier]}</span>
                  </div>
                )}
                <div className="od-row row-static">
                  <span className="row-main">
                    <span className="row-title">调用前先问我</span>
                    <span className="row-sub">开启后每次使用该能力前先等你确认</span>
                  </span>
                  <span className="row-trail">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={selected.needsApproval}
                      aria-label="调用前先问我"
                      className="od-switch"
                      disabled={busy}
                      onClick={() => void toggleApproval(selected)}
                    >
                      <span className="switch-track">
                        <span className="switch-knob" />
                      </span>
                    </button>
                  </span>
                </div>
              </div>
            </div>
          </section>
        </div>
      )}

      {skillInfoOpen && (
        <div className="od-sheet-mask" onClick={() => setSkillInfoOpen(false)}>
          <section className="od-sheet-card" onClick={(e) => e.stopPropagation()} aria-label="技能说明">
            <div className="sheet-grip" aria-hidden="true" />
            <div className="od-sheet-head">
              <h2 className="od-sheet-title">技能从哪里来</h2>
              <button type="button" className="icon-btn" onClick={() => setSkillInfoOpen(false)} aria-label="关闭">
                <IconX size={20} />
              </button>
            </div>
            <div className="od-sheet-body">
              <p className="sheet-text">
                技能不用手动添加：同类任务成功两次后，Telos 会自动把有效步骤固化成一份 Markdown 流程文件，后续遇到相似目标会自动调入执行者上下文。
              </p>
            </div>
          </section>
        </div>
      )}
    </div>
  )
}
