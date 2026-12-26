import { useMemo, useState } from 'react'
import type {
  ExternalServerInput,
  ExternalServerProbeResult,
  ExternalServerView,
  Resource,
  SettingsState,
} from '../../shared/protocol'
import { api } from '../api'
import { MAIN_CHAT_APPEARANCE, resourceList, useStore } from '../store'
import { getThemePref, setThemePref, type ThemePref } from '../theme'
import { TelosCompanion } from './Companion'
import {
  IconBell,
  IconBolt,
  IconBook,
  IconCheck,
  IconChevron,
  IconGlobe,
  IconLock,
  IconMonitor,
  IconPlug,
  IconPlus,
  IconSearch,
  IconTerminal,
  IconX,
  TelosSemanticIcon,
} from './Icons'
import { WebPushSettings } from './WebPushSettings'

/* ==========================================================================
   1. 连接器目录 (1:1 对齐 iOS SettingsTabView -> ConnectorsDirectorySubView)
   ========================================================================== */

export interface ConnectorPresetSpec {
  id: string
  name: string
  subtitle: string
  category: 'featured' | 'productivity' | 'developer'
  defaultUrl: string
  requiresToken: boolean
  tokenHint: string
  badgeText?: string
  iconKind?: 'book' | 'code' | 'globe' | 'arrow' | 'cloud' | 'bolt' | 'wave'
  gradient: string
  needsApprovalByDefault: boolean
}

export const CONNECTOR_CATALOG: ConnectorPresetSpec[] = [
  // 精选 (Featured)
  {
    id: 'preset-deepwiki',
    name: 'DeepWiki',
    subtitle: '免密钥直连任意 GitHub 开源项目架构维基、源码脉络与深度技术问答',
    category: 'featured',
    defaultUrl: 'https://mcp.deepwiki.com/mcp',
    requiresToken: false,
    tokenHint: '公开免密钥服务，点击下方连接即可立即启用',
    iconKind: 'book',
    gradient: 'linear-gradient(135deg, #2985f5 0%, #1747b8 100%)',
    needsApprovalByDefault: false,
  },
  {
    id: 'preset-github',
    name: 'GitHub',
    subtitle: '查看与管理代码仓库、Issue 跟进、Pull Request 审查及 Actions 工作流状态',
    category: 'featured',
    defaultUrl: 'https://api.githubcopilot.com/mcp/',
    requiresToken: true,
    tokenHint: '填入 GitHub Personal Access Token',
    iconKind: 'code',
    gradient: 'linear-gradient(135deg, #2e3340 0%, #14171f 100%)',
    needsApprovalByDefault: true,
  },
  {
    id: 'preset-context7',
    name: 'Context7 实时文档',
    subtitle: '免密钥拉取最新框架与 SDK 官方文档（SwiftUI、React、Node、Python 等），告别过期代码',
    category: 'featured',
    defaultUrl: 'https://mcp.context7.com/mcp',
    requiresToken: false,
    tokenHint: '免密钥即可直接连接（可选填 API Key 提升配额）',
    badgeText: 'C7',
    gradient: 'linear-gradient(135deg, #14ad75 0%, #0a7052 100%)',
    needsApprovalByDefault: false,
  },
  // 效率提升 (Productivity)
  {
    id: 'preset-notion',
    name: 'Notion',
    subtitle: '检索、阅读与整理你的 Notion 页面、个人知识库与数据库记录',
    category: 'productivity',
    defaultUrl: 'https://mcp.notion.com/mcp',
    requiresToken: true,
    tokenHint: '填入 Notion Internal Integration Secret',
    badgeText: 'N',
    gradient: 'linear-gradient(135deg, #38383d 0%, #1a1a1f 100%)',
    needsApprovalByDefault: true,
  },
  {
    id: 'preset-exa',
    name: 'Exa 联网深搜',
    subtitle: '高质量全网语义搜索、网页正文提取、论文与最新行业动态检索',
    category: 'productivity',
    defaultUrl: 'https://mcp.exa.ai/mcp',
    requiresToken: true,
    tokenHint: '填入 Exa API Key',
    iconKind: 'globe',
    gradient: 'linear-gradient(135deg, #3d5cf0 0%, #6b2ed6 100%)',
    needsApprovalByDefault: false,
  },
  {
    id: 'preset-linear',
    name: 'Linear',
    subtitle: '查询与更新团队研发任务、项目里程碑、周期看板与缺陷单',
    category: 'productivity',
    defaultUrl: 'https://mcp.linear.app/mcp',
    requiresToken: true,
    tokenHint: '填入 Linear Personal API Key',
    badgeText: 'Ln',
    gradient: 'linear-gradient(135deg, #5c61eb 0%, #383ba8 100%)',
    needsApprovalByDefault: true,
  },
  {
    id: 'preset-figma',
    name: 'Figma',
    subtitle: '读取设计稿图层结构、组件规范与视觉变量，辅助还原界面代码',
    category: 'productivity',
    defaultUrl: 'https://mcp.figma.com/mcp',
    requiresToken: true,
    tokenHint: '填入 Figma Personal Access Token',
    badgeText: 'F',
    gradient: 'linear-gradient(135deg, #f24f2e 0%, #a338e0 100%)',
    needsApprovalByDefault: false,
  },
  // 开发与云服务 (Developer)
  {
    id: 'preset-huggingface',
    name: 'Hugging Face',
    subtitle: '检索开源大模型、数据集、Spaces 应用与最新 AI 论文前沿动态',
    category: 'developer',
    defaultUrl: 'https://huggingface.co/mcp',
    requiresToken: false,
    tokenHint: '支持免密钥检索公开模型与论文（也可填入 HF Token 访问私有库）',
    badgeText: 'HF',
    gradient: 'linear-gradient(135deg, #fab81f 0%, #eb7a14 100%)',
    needsApprovalByDefault: false,
  },
  {
    id: 'preset-cloudflare',
    name: 'Cloudflare',
    subtitle: '查看与管理域名 DNS、Workers 服务、KV 存储及网络状态',
    category: 'developer',
    defaultUrl: 'https://bindings.mcp.cloudflare.com/mcp',
    requiresToken: true,
    tokenHint: '填入 Cloudflare API Token',
    badgeText: 'CF',
    gradient: 'linear-gradient(135deg, #f5821f 0%, #e0540f 100%)',
    needsApprovalByDefault: true,
  },
  {
    id: 'preset-supabase',
    name: 'Supabase',
    subtitle: '查询 Postgres 表结构、执行数据分析与管理后端项目状态',
    category: 'developer',
    defaultUrl: 'https://mcp.supabase.com/mcp',
    requiresToken: true,
    tokenHint: '填入 Supabase Personal Access Token',
    iconKind: 'bolt',
    gradient: 'linear-gradient(135deg, #29c785 0%, #127a52 100%)',
    needsApprovalByDefault: true,
  },
  {
    id: 'preset-sentry',
    name: 'Sentry',
    subtitle: '追踪线上应用崩溃堆栈、高频异常告警与版本稳定性指标',
    category: 'developer',
    defaultUrl: 'https://mcp.sentry.dev/mcp',
    requiresToken: true,
    tokenHint: '填入 Sentry User Auth Token',
    badgeText: 'S',
    gradient: 'linear-gradient(135deg, #7342c7 0%, #3d2475 100%)',
    needsApprovalByDefault: false,
  },
]

function ConnectorBrandIcon({
  spec,
  size = 40,
  radius = 11,
}: {
  spec: ConnectorPresetSpec
  size?: number
  radius?: number
}) {
  return (
    <span
      className="connector-brand-squircle"
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        background: spec.gradient,
      }}
    >
      {spec.badgeText ? (
        <strong style={{ fontSize: Math.round(size * 0.36) }}>{spec.badgeText}</strong>
      ) : spec.iconKind === 'book' ? (
        <IconBook size={Math.round(size * 0.44)} />
      ) : spec.iconKind === 'code' ? (
        <IconTerminal size={Math.round(size * 0.44)} />
      ) : spec.iconKind === 'globe' ? (
        <IconGlobe size={Math.round(size * 0.44)} />
      ) : spec.iconKind === 'bolt' ? (
        <IconBolt size={Math.round(size * 0.44)} />
      ) : (
        <IconPlug size={Math.round(size * 0.44)} />
      )}
    </span>
  )
}

function normalizeUrl(u: string): string {
  return u.trim().replace(/\/+$/, '').toLowerCase()
}

export function ConnectorsDirectoryPanel({
  state,
  onStateUpdated,
  onEditServer,
  onAddCustomServer,
}: {
  state: SettingsState
  onStateUpdated: (next: SettingsState) => void
  onEditServer: (srv: ExternalServerView) => void
  onAddCustomServer: () => void
}) {
  const notify = useStore((s) => s.notify)
  const [filterTab, setFilterTab] = useState<'available' | 'connected'>('available')
  const [searchText, setSearchText] = useState('')
  const [quickPreset, setQuickPreset] = useState<ConnectorPresetSpec | null>(null)
  const [endpointUrl, setEndpointUrl] = useState('')
  const [bearerToken, setBearerToken] = useState('')
  const [needsApproval, setNeedsApproval] = useState(true)
  const [connecting, setConnecting] = useState(false)
  const [connectError, setConnectError] = useState('')

  const servers = state.externalServers ?? []

  function findMatchedServer(preset: ConnectorPresetSpec): ExternalServerView | undefined {
    const cleanPreset = normalizeUrl(preset.defaultUrl)
    return servers.find(
      (s) =>
        s.id === preset.id ||
        normalizeUrl(s.url) === cleanPreset ||
        s.name.toLowerCase() === preset.name.toLowerCase(),
    )
  }

  function findMatchedPreset(srv: ExternalServerView): ConnectorPresetSpec | undefined {
    const cleanSrv = normalizeUrl(srv.url)
    return CONNECTOR_CATALOG.find(
      (p) =>
        p.id === srv.id ||
        normalizeUrl(p.defaultUrl) === cleanSrv ||
        p.name.toLowerCase() === srv.name.toLowerCase(),
    )
  }

  const q = searchText.trim().toLowerCase()
  const filteredCatalog = useMemo(() => {
    if (!q) return CONNECTOR_CATALOG
    return CONNECTOR_CATALOG.filter(
      (c) => c.name.toLowerCase().includes(q) || c.subtitle.toLowerCase().includes(q),
    )
  }, [q])

  const filteredConnected = useMemo(() => {
    if (!q) return servers
    return servers.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.url.toLowerCase().includes(q),
    )
  }, [servers, q])

  const featured = filteredCatalog.filter((c) => c.category === 'featured')
  const productivity = filteredCatalog.filter((c) => c.category === 'productivity')
  const developer = filteredCatalog.filter((c) => c.category === 'developer')

  function openQuickConnect(preset: ConnectorPresetSpec) {
    setQuickPreset(preset)
    setEndpointUrl(preset.defaultUrl)
    setBearerToken('')
    setNeedsApproval(preset.needsApprovalByDefault)
    setConnectError('')
  }

  async function submitQuickConnect() {
    if (!quickPreset || connecting) return
    setConnecting(true)
    setConnectError('')
    try {
      const cleanUrl = endpointUrl.trim()
      const cleanToken = bearerToken.trim()

      const list: ExternalServerInput[] = servers.map((s) => ({
        id: s.id,
        kind: s.kind,
        name: s.name,
        description: s.description,
        url: s.url,
        costTier: s.costTier,
        needsApproval: s.needsApproval,
        enabled: s.enabled,
      }))

      const newEntry: ExternalServerInput = {
        id: quickPreset.id,
        kind: 'mcp',
        name: quickPreset.name,
        description: quickPreset.subtitle,
        url: cleanUrl,
        ...(cleanToken ? { bearerToken: cleanToken } : {}),
        costTier: 'low',
        needsApproval,
        enabled: true,
      }

      const idx = list.findIndex((x) => x.id === quickPreset.id || normalizeUrl(x.url) === normalizeUrl(cleanUrl))
      if (idx >= 0) list[idx] = newEntry
      else list.push(newEntry)

      await api<SettingsState>('/api/settings', {
        method: 'POST',
        body: JSON.stringify({ externalServers: list }),
      })

      const probe = await api<ExternalServerProbeResult>('/api/settings/external/probe', {
        method: 'POST',
        body: JSON.stringify({
          serverId: quickPreset.id,
          url: cleanUrl,
          ...(cleanToken ? { bearerToken: cleanToken } : {}),
        }),
      })

      const refreshed = await api<SettingsState>('/api/settings')
      onStateUpdated(refreshed)

      if (probe.ok) {
        notify('info', `已连接 ${quickPreset.name}（同步 ${probe.tools.length} 个工具）`)
        setQuickPreset(null)
      } else {
        setConnectError(`已保存配置，但工具探测未通过：${probe.error || '请检查网络或访问令牌'}`)
      }
    } catch (err) {
      setConnectError(err instanceof Error ? err.message : '连接失败')
    } finally {
      setConnecting(false)
    }
  }

  return (
    <div className="connectors-directory">
      {/* 顶栏：[🔍 搜索连接器] + [+] 手动添加 */}
      <div className="connectors-top-row">
        <div className="telos-glass-capsule connectors-search-pill">
          <IconSearch size={15} className="glass-search-ico" />
          <input
            type="search"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="搜索连接器"
            className="glass-search-input"
          />
          {searchText && (
            <button type="button" className="glass-search-clear" onClick={() => setSearchText('')} aria-label="清空">
              <IconX size={13} />
            </button>
          )}
        </div>
        <button
          type="button"
          className="glass-circle-btn is-42"
          onClick={onAddCustomServer}
          title="手动添加自定义连接器或远程设备节点"
          aria-label="手动添加自定义连接器"
        >
          <IconPlus size={19} />
        </button>
      </div>

      {/* 分段胶囊：可连接 | 已连接 */}
      <div className="od-seg connectors-seg" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={filterTab === 'available'}
          className="od-seg-item"
          onClick={() => setFilterTab('available')}
        >
          可连接
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={filterTab === 'connected'}
          className="od-seg-item"
          onClick={() => setFilterTab('connected')}
        >
          <span>已连接</span>
          {servers.length > 0 && <em className="seg-count-pill">{servers.length}</em>}
        </button>
      </div>

      {filterTab === 'available' ? (
        featured.length === 0 && productivity.length === 0 && developer.length === 0 ? (
          <div className="telos-glass-card affairs-empty-card">
            <strong>未找到匹配的内置连接器</strong>
            <p>你可以点击搜索框右侧的 + 按钮，手动输入任意 Streamable HTTP MCP 或跨机节点地址接入。</p>
          </div>
        ) : (
          <div className="connectors-sections">
            {featured.length > 0 && (
              <div>
                <h3 className="section-label">精选</h3>
                <div className="telos-glass-card connector-group-card">
                  {featured.map((item) => {
                    const existing = findMatchedServer(item)
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className="connector-featured-row"
                        onClick={() => (existing ? onEditServer(existing) : openQuickConnect(item))}
                      >
                        <div className="connector-featured-info">
                          <div className="connector-name-line">
                            <strong>{item.name}</strong>
                            {existing ? (
                              <span className="connector-tag is-connected">已连接</span>
                            ) : !item.requiresToken ? (
                              <span className="connector-tag is-free">免密钥</span>
                            ) : null}
                          </div>
                          <p>{item.subtitle}</p>
                        </div>
                        <ConnectorBrandIcon spec={item} size={56} radius={15} />
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            {[
              { title: '效率提升', items: productivity },
              { title: '开发与云服务', items: developer },
            ].map((sec) =>
              sec.items.length > 0 ? (
                <div key={sec.title}>
                  <h3 className="section-label">{sec.title}</h3>
                  <div className="telos-glass-card connector-group-card">
                    {sec.items.map((item) => {
                      const existing = findMatchedServer(item)
                      return (
                        <button
                          key={item.id}
                          type="button"
                          className="connector-compact-row"
                          onClick={() => (existing ? onEditServer(existing) : openQuickConnect(item))}
                        >
                          <ConnectorBrandIcon spec={item} size={38} radius={10} />
                          <div className="connector-compact-main">
                            <strong>{item.name}</strong>
                            <span className="od-truncate">{item.subtitle}</span>
                          </div>
                          <span className="connector-action-label">{existing ? '查看' : '连接'}</span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              ) : null,
            )}
          </div>
        )
      ) : filteredConnected.length === 0 ? (
        <div className="telos-glass-card affairs-empty-card">
          <strong>{q ? '没有匹配的已连接项' : '尚未连接任何连接器'}</strong>
          <p>在「可连接」中一键启用常用连接器，或点搜索框右侧 + 手动添加。</p>
        </div>
      ) : (
        <div className="telos-glass-card connector-group-card">
          {filteredConnected.map((srv) => {
            const preset = findMatchedPreset(srv)
            return (
              <button
                key={srv.id}
                type="button"
                className="connector-compact-row"
                onClick={() => onEditServer(srv)}
              >
                {preset ? (
                  <ConnectorBrandIcon spec={preset} size={40} radius={10} />
                ) : (
                  <span
                    className="connector-brand-squircle"
                    style={{
                      width: 40,
                      height: 40,
                      borderRadius: 10,
                      background: 'linear-gradient(135deg, #f97316 0%, #ec4899 100%)',
                    }}
                  >
                    {srv.kind === 'device' ? <IconMonitor size={18} /> : <IconPlug size={18} />}
                  </span>
                )}
                <div className="connector-compact-main">
                  <div className="connector-name-line">
                    <strong>{srv.name}</strong>
                    <span className={`companion-conn-dot${srv.enabled ? ' is-on' : ''}`} />
                  </div>
                  <span className="od-truncate">
                    {srv.tools.length > 0 ? `已同步 ${srv.tools.length} 个工具 · ${srv.url}` : srv.url}
                  </span>
                </div>
                <span className="connector-action-label">查看</span>
              </button>
            )
          })}
        </div>
      )}

      {/* 一键连接内置连接器弹窗 */}
      {quickPreset && (
        <div className="od-sheet-mask" onClick={() => !connecting && setQuickPreset(null)}>
          <div className="od-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="od-sheet-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <ConnectorBrandIcon spec={quickPreset} size={46} radius={12} />
                <div>
                  <h3 className="od-sheet-title">连接 {quickPreset.name}</h3>
                  <p className="od-sheet-sub">{quickPreset.subtitle}</p>
                </div>
              </div>
              <button
                type="button"
                className="icon-btn"
                disabled={connecting}
                onClick={() => setQuickPreset(null)}
                aria-label="关闭"
              >
                <IconX size={19} />
              </button>
            </div>

            <div className="od-sheet-body">
              <label className="field-block">
                <span className="field-label">
                  {quickPreset.requiresToken ? '访问令牌 (Bearer Token / API Key)' : '访问令牌（可选，免密钥可直接留空）'}
                </span>
                <input
                  type="password"
                  className="od-input mono"
                  autoFocus={quickPreset.requiresToken}
                  value={bearerToken}
                  onChange={(e) => setBearerToken(e.target.value)}
                  placeholder={quickPreset.tokenHint}
                />
                <span className="field-hint">{quickPreset.tokenHint}</span>
              </label>

              <label className="field-block">
                <span className="field-label">服务地址</span>
                <input
                  type="url"
                  className="od-input mono"
                  value={endpointUrl}
                  onChange={(e) => setEndpointUrl(e.target.value)}
                />
              </label>

              <div className="od-group">
                <div className="od-row">
                  <div className="row-main">
                    <span className="row-title">助手调用前需我批准</span>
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

              {connectError && (
                <div className="blocker" style={{ marginTop: 12 }}>
                  <span>{connectError}</span>
                </div>
              )}
            </div>

            <div className="od-sheet-foot">
              <button
                type="button"
                className="btn-secondary"
                disabled={connecting}
                onClick={() => setQuickPreset(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="btn-primary"
                disabled={connecting || !endpointUrl.trim() || (quickPreset.requiresToken && !bearerToken.trim())}
                onClick={() => void submitQuickConnect()}
              >
                {connecting ? '正在连接并同步工具…' : `连接 ${quickPreset.name}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/* ==========================================================================
   2. 外观设置 (1:1 对齐 iOS AppearanceSettingsView：主题 + 主聊头像与字号实时预览)
   ========================================================================== */

export function AppearanceSettingsPanel() {
  const [themePref, setThemePrefState] = useState<ThemePref>(() => getThemePref())
  const assistantName = useStore((s) => s.assistantName)
  const connected = useStore((s) => s.connected)
  const avatarDiameter = useStore((s) => s.mainChatAvatarDiameter)
  const fontSize = useStore((s) => s.mainChatFontSize)
  const setAvatarDiameter = useStore((s) => s.setMainChatAvatarDiameter)
  const setFontSize = useStore((s) => s.setMainChatFontSize)

  const scaledNameFont = Math.round(((12.5 * avatarDiameter) / MAIN_CHAT_APPEARANCE.defaultAvatarDiameter) * 10) / 10

  return (
    <div className="appearance-settings-panel">
      <h3 className="section-label list-top">色彩模式</h3>
      <div className="od-group" role="radiogroup" aria-label="色彩模式">
        {(
          [
            ['auto', '跟随系统', '随当前操作系统浅色或深色外观自动切换'],
            ['light', '浅色', '清透柔和的浅色玻璃质感界面'],
            ['dark', '深色', '沉浸护眼的深色玻璃光晕界面'],
          ] as const
        ).map(([key, label, sub]) => (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={themePref === key}
            className="od-row row-button"
            onClick={() => {
              setThemePref(key)
              setThemePrefState(key)
            }}
          >
            <span className="row-main">
              <span className="row-title">{label}</span>
              <span className="row-sub">{sub}</span>
            </span>
            {themePref === key && (
              <span className="row-trail is-accent">
                <IconCheck size={18} />
              </span>
            )}
          </button>
        ))}
      </div>

      <h3 className="section-label">主聊头像</h3>
      <div className="telos-glass-card appearance-preview-card">
        <div className="appearance-avatar-preview" style={{ minHeight: avatarDiameter + 44 }}>
          <TelosCompanion mood="idle" size={avatarDiameter} />
          <span className="companion-name-glass">
            <span className="companion-pill-line1">
              <span className={`companion-conn-dot${connected ? ' is-on' : ''}`} />
              <span className="companion-pill-name" style={{ fontSize: `${Math.max(11, Math.min(18, scaledNameFont))}px` }}>
                {assistantName}
              </span>
            </span>
          </span>
        </div>

        <div className="appearance-slider-row">
          <div className="appearance-slider-head">
            <span>头像与名字大小</span>
            <strong className="mono">{avatarDiameter} px</strong>
          </div>
          <input
            type="range"
            min={MAIN_CHAT_APPEARANCE.minAvatarDiameter}
            max={MAIN_CHAT_APPEARANCE.maxAvatarDiameter}
            step={2}
            value={avatarDiameter}
            onChange={(e) => setAvatarDiameter(Number(e.target.value))}
            className="ios-slider"
          />
          {avatarDiameter !== MAIN_CHAT_APPEARANCE.defaultAvatarDiameter && (
            <button
              type="button"
              className="text-action-btn"
              onClick={() => setAvatarDiameter(MAIN_CHAT_APPEARANCE.defaultAvatarDiameter)}
            >
              恢复默认头像大小
            </button>
          )}
        </div>
      </div>

      <h3 className="section-label">主聊文字预览</h3>
      <div className="telos-glass-card appearance-preview-card">
        <div className="appearance-bubbles-sample" style={{ '--chat-font-size': `${fontSize}px` } as React.CSSProperties}>
          <div className="msg msg-user ios-user-bubble" style={{ alignSelf: 'flex-end' }}>
            <p className="plain">今天有什么安排？</p>
          </div>
          <div className="msg msg-assistant ios-assistant-bubble" style={{ alignSelf: 'flex-start' }}>
            <div className="msg-body">
              <p style={{ margin: 0 }}>上午开会，下午留点时间去散步。</p>
            </div>
          </div>
        </div>

        <div className="appearance-slider-row">
          <div className="appearance-slider-head">
            <span>主聊字号</span>
            <strong className="mono">{fontSize} px</strong>
          </div>
          <input
            type="range"
            min={MAIN_CHAT_APPEARANCE.minFontSize}
            max={MAIN_CHAT_APPEARANCE.maxFontSize}
            step={1}
            value={fontSize}
            onChange={(e) => setFontSize(Number(e.target.value))}
            className="ios-slider"
          />
          {fontSize !== MAIN_CHAT_APPEARANCE.defaultFontSize && (
            <button
              type="button"
              className="text-action-btn"
              onClick={() => setFontSize(MAIN_CHAT_APPEARANCE.defaultFontSize)}
            >
              恢复默认字号
            </button>
          )}
        </div>
      </div>
      <p className="field-hint" style={{ marginTop: 8, paddingInline: 4 }}>
        头像大小和字号仅对本机主聊生效，旁聊保持默认大小。
      </p>
    </div>
  )
}

/* ==========================================================================
   3. 通知设置 (1:1 对齐 iOS NoticeSettingsView + 桌面原生通知 & Web Push)
   ========================================================================== */

export interface DesktopNoticePrefs {
  enabled: boolean
  mainChatReply: boolean
  sideChatReply: boolean
  scheduleDone: boolean
  scheduleFailed: boolean
  approvalRequested: boolean
  showPreview: boolean
  quietHours: boolean
  quietStart: number
  quietEnd: number
}

const NOTICE_PREFS_KEY = 'telos.desktop.notices'

const DEFAULT_NOTICE_PREFS: DesktopNoticePrefs = {
  enabled: true,
  mainChatReply: true,
  sideChatReply: true,
  scheduleDone: true,
  scheduleFailed: true,
  approvalRequested: true,
  showPreview: false,
  quietHours: true,
  quietStart: 22,
  quietEnd: 8,
}

export function loadDesktopNoticePrefs(): DesktopNoticePrefs {
  try {
    const raw = localStorage.getItem(NOTICE_PREFS_KEY)
    if (!raw) return DEFAULT_NOTICE_PREFS
    return { ...DEFAULT_NOTICE_PREFS, ...(JSON.parse(raw) as Partial<DesktopNoticePrefs>) }
  } catch {
    return DEFAULT_NOTICE_PREFS
  }
}

export function saveDesktopNoticePrefs(next: DesktopNoticePrefs): void {
  try {
    localStorage.setItem(NOTICE_PREFS_KEY, JSON.stringify(next))
  } catch {
    // ignore
  }
}

export function isInQuietHours(prefs: DesktopNoticePrefs, now = new Date()): boolean {
  if (!prefs.quietHours) return false
  const h = now.getHours()
  if (prefs.quietStart > prefs.quietEnd) {
    return h >= prefs.quietStart || h < prefs.quietEnd
  }
  return h >= prefs.quietStart && h < prefs.quietEnd
}

export function DesktopNotificationsSettingsPanel() {
  const notify = useStore((s) => s.notify)
  const [prefs, setPrefs] = useState<DesktopNoticePrefs>(() => loadDesktopNoticePrefs())
  const [perm, setPerm] = useState<NotificationPermission>(() =>
    typeof Notification !== 'undefined' ? Notification.permission : 'default',
  )

  function updatePref<K extends keyof DesktopNoticePrefs>(key: K, val: DesktopNoticePrefs[K]) {
    const next = { ...prefs, [key]: val }
    setPrefs(next)
    saveDesktopNoticePrefs(next)
  }

  async function requestPerm() {
    if (typeof Notification === 'undefined') {
      notify('warn', '当前运行环境不支持系统桌面通知')
      return
    }
    const res = await Notification.requestPermission()
    setPerm(res)
    if (res === 'granted') notify('info', '已开启系统桌面通知权限')
  }

  async function sendTestNotice() {
    if (typeof Notification === 'undefined') {
      notify('warn', '当前运行环境不支持系统通知')
      return
    }
    let current = Notification.permission
    if (current === 'default') {
      current = await Notification.requestPermission()
      setPerm(current)
    }
    if (current !== 'granted') {
      notify('warn', '请在系统设置中允许 Telos 发送通知')
      return
    }
    new Notification('Telos 测试通知', {
      body: '桌面后台通知已就绪，长任务完成或需要你确认时会第一时间提醒你。',
      silent: isInQuietHours(prefs),
    })
    notify('info', '已发送系统测试通知')
  }

  return (
    <div className="notice-settings-panel">
      <h3 className="section-label list-top">桌面系统通知</h3>
      <div className="od-group">
        <div className="od-row">
          <span className="row-lead is-accent">
            <IconBell size={19} />
          </span>
          <div className="row-main">
            <span className="row-title">允许桌面通知</span>
            <span className="row-sub">
              系统权限：{perm === 'granted' ? '已授权' : perm === 'denied' ? '已被系统拦截' : '待授权'}
            </span>
          </div>
          {perm !== 'granted' ? (
            <button type="button" className="btn-secondary is-compact" onClick={() => void requestPerm()}>
              开启权限
            </button>
          ) : (
            <button
              type="button"
              role="switch"
              aria-checked={prefs.enabled}
              className="od-switch"
              onClick={() => updatePref('enabled', !prefs.enabled)}
            >
              <span className="od-switch-knob" />
            </button>
          )}
        </div>

        <button type="button" className="od-row row-button" onClick={() => void sendTestNotice()}>
          <span className="row-main">
            <span className="row-title" style={{ color: 'var(--accent)' }}>
              发送本机测试通知
            </span>
          </span>
          <IconChevron size={15} />
        </button>
      </div>

      <h3 className="section-label">通知内容</h3>
      <div className="od-group">
        {(
          [
            ['mainChatReply', '主聊新回复', '窗口在后台时提醒主聊新消息'],
            ['sideChatReply', '旁聊新回复', '后台旁聊完成任务或回复时提醒'],
            ['scheduleDone', '定时任务完成', '周期定时汇报完成时推送提醒'],
            ['scheduleFailed', '定时任务失败', '周期任务执行异常时告警'],
            ['approvalRequested', '待审批操作', '敏感命令或写操作等待确认时提醒'],
          ] as const
        ).map(([k, title, sub]) => (
          <div key={k} className="od-row">
            <div className="row-main">
              <span className="row-title">{title}</span>
              <span className="row-sub">{sub}</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={prefs[k]}
              className="od-switch"
              onClick={() => updatePref(k, !prefs[k])}
            >
              <span className="od-switch-knob" />
            </button>
          </div>
        ))}
      </div>

      <h3 className="section-label">隐私与定时静音</h3>
      <div className="od-group">
        <div className="od-row">
          <div className="row-main">
            <span className="row-title">显示内容预览</span>
            <span className="row-sub">关闭后横幅仅提示有新消息，避免投屏或锁屏泄露隐私（审批始终隐藏详情）</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={prefs.showPreview}
            className="od-switch"
            onClick={() => updatePref('showPreview', !prefs.showPreview)}
          >
            <span className="od-switch-knob" />
          </button>
        </div>

        <div className="od-row">
          <div className="row-main">
            <span className="row-title">定时静音（{prefs.quietStart}:00 – 0{prefs.quietEnd}:00）</span>
            <span className="row-sub">夜间静音时段内仅静默送达，不发出提示音</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={prefs.quietHours}
            className="od-switch"
            onClick={() => updatePref('quietHours', !prefs.quietHours)}
          >
            <span className="od-switch-knob" />
          </button>
        </div>
      </div>

      <WebPushSettings />
    </div>
  )
}

/* ==========================================================================
   4. 已沉淀资源管理 (动态资源 / 加密密钥保险箱 / SOP 工作流)
   ========================================================================== */

export function ResourcesDirectoryPanel() {
  const resourcesMap = useStore((s) => s.resources)
  const setInspectingResourceId = useStore((s) => s.setInspectingResourceId)
  const notify = useStore((s) => s.notify)
  const [searchText, setSearchText] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)

  const allResources = useMemo(() => resourceList(resourcesMap), [resourcesMap])

  const filtered = useMemo(() => {
    const q = searchText.trim().toLowerCase()
    if (!q) return allResources
    return allResources.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.description.toLowerCase().includes(q) ||
        (r.categoryLabel?.toLowerCase().includes(q) ?? false) ||
        r.kind.toLowerCase().includes(q),
    )
  }, [allResources, searchText])

  const grouped = useMemo(() => {
    const map = new Map<string, Resource[]>()
    for (const r of filtered) {
      const cat =
        r.categoryLabel ||
        (r.kind === 'model'
          ? '模型资源'
          : r.kind === 'mcp'
            ? '连接器工具'
            : r.kind === 'device'
              ? '远程设备'
              : r.kind === 'skill'
                ? '工作流技能'
                : r.kind === 'api_key'
                  ? 'API 密钥与凭据'
                  : '内置能力与资源')
      const arr = map.get(cat) ?? []
      arr.push(r)
      map.set(cat, arr)
    }
    return Array.from(map.entries())
  }, [filtered])

  async function toggleOnline(r: Resource) {
    if (busyId) return
    setBusyId(r.id)
    try {
      await api(`/api/resources/${r.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ online: !r.online }),
      })
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '更新状态失败')
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="resources-directory">
      <div className="connectors-top-row">
        <div className="telos-glass-capsule connectors-search-pill">
          <IconSearch size={15} className="glass-search-ico" />
          <input
            type="search"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="搜索已沉淀的资源、密钥或技能…"
            className="glass-search-input"
          />
          {searchText && (
            <button type="button" className="glass-search-clear" onClick={() => setSearchText('')}>
              <IconX size={13} />
            </button>
          )}
        </div>
        <button
          type="button"
          className="glass-circle-btn is-42 is-accent"
          onClick={() => setInspectingResourceId('__new__')}
          title="新建资源或加密凭据"
          aria-label="新建资源或加密凭据"
        >
          <IconPlus size={19} />
        </button>
      </div>

      {grouped.length === 0 ? (
        <div className="telos-glass-card affairs-empty-card" style={{ marginTop: 14 }}>
          <strong>暂无匹配资源</strong>
          <p>你可以在对话中直接让助手帮你保存服务器信息、API Key 或工作流 SOP，也可以点右上角 + 手动登记。</p>
        </div>
      ) : (
        grouped.map(([category, items]) => (
          <div key={category} style={{ marginTop: 16 }}>
            <h3 className="section-label">
              <span>{category}</span>
              <span className="section-count">{items.length}</span>
            </h3>
            <div className="od-group">
              {items.map((r) => (
                <div key={r.id} className="od-row row-static">
                  <button
                    type="button"
                    className="row-hit"
                    onClick={() => setInspectingResourceId(r.id)}
                  >
                    <span className="row-lead is-accent">
                      <TelosSemanticIcon name={r.icon ?? r.kind} size={19} />
                    </span>
                    <span className="row-main">
                      <span className="row-title od-truncate">
                        {r.name}
                        {r.envName ? ` · $${r.envName}` : ''}
                      </span>
                      <span className="row-sub od-truncate">
                        {r.hasSecret ? (
                          <>
                            <IconLock size={11} className="inline-state-ico" />
                            {r.secretMask || '已加密'} ·{' '}
                          </>
                        ) : null}
                        {r.description}
                      </span>
                    </span>
                  </button>
                  <span className="row-trail">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={r.online}
                      disabled={busyId === r.id}
                      className="od-switch is-sm"
                      onClick={() => void toggleOnline(r)}
                      aria-label={`启用 ${r.name}`}
                    >
                      <span className="od-switch-knob" />
                    </button>
                  </span>
                </div>
              ))}
            </div>
          </div>
        ))
      )}
    </div>
  )
}
