import { useEffect, useState } from 'react'
import type {
  BudgetPreset,
  CostTier,
  ExternalServerInput,
  ExternalServerProbeResult,
  McpToolSummary,
  ModelEndpointInput,
  ModelProtocol,
  ModelTestResult,
  ModelTier,
  PairCodeResult,
  SettingsState,
  VaultBackend,
} from '../../shared/protocol'
import { api } from '../api'
import { useStore, type SettingsSection } from '../store'
import { IconCopy, IconPlus, IconQr, IconTerminal, IconTrash, IconX } from './Icons'
import { QrCode } from './QrCode'

const VAULT_LABELS: Record<VaultBackend, string> = {
  keychain: 'macOS 钥匙串 + AES-256-GCM',
  dpapi: 'Windows DPAPI + AES-256-GCM',
  env: '环境变量主密钥 + AES-256-GCM',
  file: '本机 0600 密钥文件 + AES-256-GCM',
}

type Section = SettingsSection

const SECTIONS: Array<{ id: Section; label: string; hint: string }> = [
  { id: 'models', label: '模型资源池', hint: 'OpenAI / Anthropic' },
  { id: 'external', label: '外部服务与设备', hint: 'MCP / 远程电脑' },
  { id: 'workspace', label: '预算与审批', hint: '资源分配护栏' },
  { id: 'about', label: '关于与视图', hint: '模式与路径' },
]

const PRESETS: Array<{ value: BudgetPreset; label: string; hint: string }> = [
  { value: 'saver', label: '省钱', hint: '优先快速低成本模型，默认最多 6 步；超额时先问你' },
  { value: 'balanced', label: '均衡', hint: '推荐：日常用均衡档，最多 12 步；申请强力模型时弹窗确认' },
  { value: 'max', label: '全力', hint: '允许模型按需直接动用强力档与最多 24 步' },
]

const TIER_OPTIONS: Array<{ value: ModelTier; label: string }> = [
  { value: 'fast', label: '快速 / 省钱' },
  { value: 'balanced', label: '均衡' },
  { value: 'strong', label: '强力 / 深度推理' },
]

const QUICK_TEMPLATES: Array<{
  label: string
  protocol: ModelProtocol
  name: string
  baseUrl: string
  model: string
  tier: ModelTier
}> = [
  {
    label: 'OpenAI',
    protocol: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    tier: 'balanced',
  },
  {
    label: 'DeepSeek',
    protocol: 'openai',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    tier: 'fast',
  },
  {
    label: '本地 Ollama',
    protocol: 'openai',
    name: '本地 Ollama',
    baseUrl: 'http://localhost:11434/v1',
    model: 'qwen2.5:14b',
    tier: 'fast',
  },
  {
    label: 'Claude 官方',
    protocol: 'anthropic',
    name: 'Claude',
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-sonnet-4-20250514',
    tier: 'strong',
  },
]

interface DraftModel extends ModelEndpointInput {
  keyId: string
  hasSavedKey?: boolean
  apiKeyMask?: string
}

interface DraftExternal extends ExternalServerInput {
  keyId: string
  hasSavedToken?: boolean
  tokenMask?: string
  tools?: McpToolSummary[]
  lastError?: string | null
}

function emptyDraft(protocol: ModelProtocol = 'openai'): DraftModel {
  return {
    keyId: `new-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: protocol === 'anthropic' ? 'Claude / Anthropic' : 'OpenAI 兼容',
    protocol,
    baseUrl: protocol === 'anthropic' ? 'https://api.anthropic.com' : 'https://api.openai.com/v1',
    apiKey: '',
    model: protocol === 'anthropic' ? 'claude-sonnet-4-20250514' : 'gpt-4o-mini',
    tier: protocol === 'anthropic' ? 'strong' : 'balanced',
    enabled: true,
    hasSavedKey: false,
    apiKeyMask: '',
  }
}

function emptyExternal(kind: 'mcp' | 'device'): DraftExternal {
  return {
    keyId: `ext-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    kind,
    name: kind === 'device' ? '远程电脑（MCP 网关）' : '外部 MCP 服务',
    description: kind === 'device' ? '连接另一台电脑的本地文件系统与终端命令' : '提供外部工具与数据查询能力',
    url: '',
    bearerToken: '',
    costTier: 'low',
    needsApproval: true,
    enabled: true,
    hasSavedToken: false,
    tokenMask: '',
    tools: [],
    lastError: null,
  }
}

export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const [state, setState] = useState<SettingsState | null>(null)
  const [section, setSection] = useState<Section>(useStore.getState().settingsSection)
  const [models, setModels] = useState<DraftModel[]>([])
  const [externalServers, setExternalServers] = useState<DraftExternal[]>([])
  const [defaultModelId, setDefaultModelId] = useState<string | null>(null)
  const [budgetPreset, setBudgetPreset] = useState<BudgetPreset>('balanced')
  const [approval, setApproval] = useState<'ask' | 'auto'>('ask')
  const [maxSteps, setMaxSteps] = useState<number>(12)
  const [accessTokenDraft, setAccessTokenDraft] = useState('')
  const [clearAccessToken, setClearAccessToken] = useState(false)
  const [pairInfo, setPairInfo] = useState<PairCodeResult | null>(null)
  const [pairIndex, setPairIndex] = useState(0)
  const [dirty, setDirty] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const viewMode = useStore((s) => s.viewMode)
  const setViewMode = useStore((s) => s.setViewMode)

  const syncFromState = (next: SettingsState, autoAdd?: ModelProtocol | null) => {
    setState(next)
    useStore.getState().setSettings(next)
    const mapped: DraftModel[] = next.models.map((m) => ({
      keyId: m.id,
      id: m.id,
      name: m.name,
      protocol: m.protocol,
      baseUrl: m.baseUrl,
      apiKey: '',
      model: m.model,
      tier: m.tier,
      enabled: m.enabled,
      hasSavedKey: m.hasApiKey,
      apiKeyMask: m.apiKeyMask,
    }))
    if (autoAdd) {
      mapped.push(emptyDraft(autoAdd))
      setDirty(true)
    } else {
      setDirty(false)
    }
    setModels(mapped)
    setExternalServers(
      (next.externalServers ?? []).map((s) => ({
        keyId: s.id,
        id: s.id,
        kind: s.kind,
        name: s.name,
        description: s.description,
        url: s.url,
        bearerToken: '',
        costTier: s.costTier,
        needsApproval: s.needsApproval,
        enabled: s.enabled,
        hasSavedToken: s.hasToken,
        tokenMask: s.tokenMask,
        tools: s.tools ?? [],
        lastError: s.lastError,
      })),
    )
    setDefaultModelId(next.defaultModelId)
    setBudgetPreset(next.budgetPreset)
    setApproval(next.approval)
    setMaxSteps(next.maxSteps)
    setAccessTokenDraft('')
    setClearAccessToken(false)
  }

  useEffect(() => {
    const pending = useStore.getState().pendingAddProtocol
    if (pending) useStore.getState().clearPendingAddProtocol()
    void api<SettingsState>('/api/settings')
      .then((next) => syncFromState(next, pending))
      .catch((err) => setNote(err instanceof Error ? err.message : String(err)))
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && busy === null) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  const updateModel = (keyId: string, patch: Partial<DraftModel>) => {
    setModels((prev) => prev.map((m) => (m.keyId === keyId ? { ...m, ...patch } : m)))
    setDirty(true)
  }

  const addModel = (protocol: ModelProtocol) => {
    const created = emptyDraft(protocol)
    setModels((prev) => [...prev, created])
    if (!defaultModelId) setDefaultModelId(created.id ?? null)
    setDirty(true)
  }

  const applyTemplate = (tpl: (typeof QUICK_TEMPLATES)[number]) => {
    const created: DraftModel = {
      keyId: `new-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: tpl.name,
      protocol: tpl.protocol,
      baseUrl: tpl.baseUrl,
      apiKey: '',
      model: tpl.model,
      tier: tpl.tier,
      enabled: true,
      hasSavedKey: false,
      apiKeyMask: '',
    }
    setModels((prev) => [...prev, created])
    setDirty(true)
  }

  const removeModel = (keyId: string) => {
    setModels((prev) => prev.filter((m) => m.keyId !== keyId))
    if (defaultModelId === keyId) setDefaultModelId(null)
    setDirty(true)
  }

  const updateExternal = (keyId: string, patch: Partial<DraftExternal>) => {
    setExternalServers((prev) => prev.map((s) => (s.keyId === keyId ? { ...s, ...patch } : s)))
    setDirty(true)
  }

  const addExternal = (kind: 'mcp' | 'device') => {
    setExternalServers((prev) => [...prev, emptyExternal(kind)])
    setDirty(true)
  }

  const removeExternal = (keyId: string) => {
    setExternalServers((prev) => prev.filter((s) => s.keyId !== keyId))
    setDirty(true)
  }

  const testEndpoint = async (item: DraftModel) => {
    setBusy(`test:${item.keyId}`)
    setNote(`正在测试 ${item.name}…`)
    try {
      const res = await api<ModelTestResult>('/api/settings/models/test', {
        method: 'POST',
        body: JSON.stringify({
          protocol: item.protocol,
          baseUrl: item.baseUrl,
          apiKey: item.apiKey?.trim() ? item.apiKey.trim() : undefined,
          endpointId: item.id,
          model: item.model,
        }),
      })
      if (res.ok) setNote(`连接成功（${res.latencyMs}ms）：${res.reply ?? 'OK'}`)
      else setNote(`测试失败：${res.error ?? '未知错误'}`)
    } catch (err) {
      setNote(`测试失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(null)
    }
  }

  const probeExternal = async (item: DraftExternal) => {
    setBusy(`probe:${item.keyId}`)
    setNote(`正在探测 ${item.name}…`)
    try {
      const res = await api<ExternalServerProbeResult>('/api/settings/external/probe', {
        method: 'POST',
        body: JSON.stringify({
          serverId: item.id,
          url: item.url,
          bearerToken: item.bearerToken?.trim() ? item.bearerToken.trim() : undefined,
        }),
      })
      if (res.ok) {
        setExternalServers((prev) =>
          prev.map((s) => (s.keyId === item.keyId ? { ...s, tools: res.tools, lastError: null } : s)),
        )
        setNote(`探测成功（${res.latencyMs}ms）：发现 ${res.tools.length} 个可用工具`)
      } else {
        setExternalServers((prev) =>
          prev.map((s) => (s.keyId === item.keyId ? { ...s, lastError: res.error ?? '探测失败' } : s)),
        )
        setNote(`探测失败：${res.error ?? '未知错误'}`)
      }
    } catch (err) {
      setNote(`探测失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(null)
    }
  }

  const toggleLanNow = async (nextLan: boolean, autoGeneratePasscode = false) => {
    setBusy('lan')
    setNote(nextLan ? '正在开启局域网监听…' : '正在切回仅本机访问…')
    try {
      let generatedPass = ''
      if (autoGeneratePasscode) {
        const bytes = new Uint8Array(6)
        crypto.getRandomValues(bytes)
        generatedPass = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
      }
      const next = await api<SettingsState>('/api/settings', {
        method: 'POST',
        body: JSON.stringify({
          lanEnabled: nextLan,
          ...(generatedPass ? { accessToken: generatedPass } : {}),
        }),
      })
      syncFromState(next, null)
      if (!nextLan) {
        setPairInfo(null)
        setNote('已切回仅本机回环监听（约 1 秒内自动重连）')
      } else {
        setNote(
          generatedPass
            ? `局域网已开启，已自动生成访问口令：${generatedPass}（已加密存入凭证库，可直接扫码配对）`
            : '局域网监听已开启，点击下方即可生成手机配对二维码',
        )
      }
    } catch (err) {
      setNote(`切换局域网失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(null)
    }
  }

  const generatePairQr = async () => {
    setBusy('pair')
    setNote('')
    try {
      const res = await api<PairCodeResult>('/api/auth/pair-code', { method: 'POST' })
      setPairInfo(res)
      setPairIndex(0)
      setNote('已生成 5 分钟单次有效配对二维码，请用 iPhone 相机扫码')
    } catch (err) {
      setNote(`生成二维码失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(null)
    }
  }

  const save = async () => {
    setBusy('save')
    setNote('')
    try {
      const payloadModels: ModelEndpointInput[] = models.map((m) => ({
        ...(m.id ? { id: m.id } : {}),
        name: m.name,
        protocol: m.protocol,
        baseUrl: m.baseUrl,
        ...(m.apiKey?.trim() ? { apiKey: m.apiKey.trim() } : m.id ? {} : { apiKey: '' }),
        model: m.model,
        tier: m.tier,
        enabled: m.enabled ?? true,
      }))
      const payloadExternal: ExternalServerInput[] = externalServers.map((s) => ({
        ...(s.id ? { id: s.id } : {}),
        kind: s.kind,
        name: s.name,
        description: s.description,
        url: s.url,
        ...(s.bearerToken?.trim() ? { bearerToken: s.bearerToken.trim() } : s.id ? {} : { bearerToken: '' }),
        costTier: s.costTier ?? 'low',
        needsApproval: s.needsApproval ?? true,
        enabled: s.enabled ?? true,
      }))
      const next = await api<SettingsState>('/api/settings', {
        method: 'POST',
        body: JSON.stringify({
          models: payloadModels,
          externalServers: payloadExternal,
          defaultModelId,
          budgetPreset,
          approval,
          maxSteps,
          ...(clearAccessToken
            ? { accessToken: '' }
            : accessTokenDraft.trim()
              ? { accessToken: accessTokenDraft.trim() }
              : {}),
        }),
      })
      syncFromState(next, null)
      const meta = useStore.getState().meta
      const primary = next.models.find((m) => m.id === next.defaultModelId) ?? next.models.find((m) => m.enabled)
      if (meta) {
        useStore.setState({
          meta: {
            ...meta,
            provider: primary?.protocol ?? 'unconfigured',
            model: primary?.model ?? '未配置',
            approval: next.approval,
            budgetPreset: next.budgetPreset,
            ready: next.ready,
          },
        })
      }
      setNote('已保存并同步到资源池')
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="settings-mask" onClick={onClose}>
      <div className="settings" onClick={(e) => e.stopPropagation()}>
        <header className="settings-head">
          <div className="settings-title">
            <h2>设置</h2>
            <span className={`badge ${state?.ready ? 'badge-ok' : 'badge-warn'}`}>
              {state?.ready ? '已就绪' : '待连接模型'}
            </span>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="关闭">
            <IconX size={16} />
          </button>
        </header>

        <div className="settings-body">
          <nav className="settings-rail">
            {SECTIONS.map((item) => (
              <button
                key={item.id}
                className={`rail-item ${section === item.id ? 'rail-on' : ''}`}
                onClick={() => setSection(item.id)}
              >
                <span className="rail-label">{item.label}</span>
                <span className="rail-hint">{item.hint}</span>
                {item.id === 'models' && state && (
                  <span className={`rail-dot ${state.ready ? 'ok' : 'warn'}`} />
                )}
              </button>
            ))}
          </nav>

          <div className="settings-pane">
            {!state && <div className="settings-loading">读取中…</div>}

            {state && section === 'models' && (
              <>
                <p className="pane-lead">
                  支持同时添加多条 OpenAI 兼容与 Anthropic 兼容接口，并标注速度与成本档位。
                  你可以放一个便宜快模型处理日常琐事，再放一个强模型处理难题，由助手自动调度。
                </p>

                <div className="quick-templates">
                  <span className="quick-label">快捷添加：</span>
                  {QUICK_TEMPLATES.map((tpl) => (
                    <button key={tpl.label} className="chip" onClick={() => applyTemplate(tpl)} disabled={busy !== null}>
                      + {tpl.label}
                    </button>
                  ))}
                  <button className="chip" onClick={() => addModel('openai')} disabled={busy !== null}>
                    <IconPlus size={11} /> 自定义 OpenAI
                  </button>
                  <button className="chip" onClick={() => addModel('anthropic')} disabled={busy !== null}>
                    <IconPlus size={11} /> 自定义 Anthropic
                  </button>
                </div>

                {models.length === 0 && (
                  <div className="card">
                    <div className="card-head">
                      <span className="card-title">
                        <IconTerminal size={14} /> 尚未连接模型
                      </span>
                    </div>
                    <p className="pane-lead muted" style={{ margin: '8px 0 0' }}>
                      点击上方任意快捷模板（如 OpenAI、DeepSeek、本地 Ollama 或 Claude），填好 API Key 并保存即可开始使用。
                    </p>
                  </div>
                )}

                {models.map((item) => (
                  <div className="card" key={item.keyId} style={{ marginBottom: 12 }}>
                    <div className="card-head">
                      <span className="card-title">
                        <IconTerminal size={14} />
                        {item.name || item.model || '未命名模型'}
                      </span>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                        <span className="badge">{item.protocol === 'anthropic' ? 'Anthropic' : 'OpenAI'}</span>
                        {item.id && defaultModelId === item.id && <span className="badge badge-ok">主控默认</span>}
                      </div>
                    </div>

                    <div className="field-row" style={{ marginTop: 10 }}>
                      <label className="field">
                        <span>显示名称</span>
                        <input
                          value={item.name}
                          placeholder="例如：DeepSeek 快模型"
                          onChange={(e) => updateModel(item.keyId, { name: e.target.value })}
                        />
                      </label>
                      <label className="field">
                        <span>接口协议</span>
                        <select
                          value={item.protocol}
                          onChange={(e) => {
                            const nextProto = e.target.value as ModelProtocol
                            updateModel(item.keyId, {
                              protocol: nextProto,
                              baseUrl:
                                nextProto === 'anthropic' && item.baseUrl.includes('openai.com')
                                  ? 'https://api.anthropic.com'
                                  : nextProto === 'openai' && item.baseUrl.includes('anthropic.com')
                                    ? 'https://api.openai.com/v1'
                                    : item.baseUrl,
                            })
                          }}
                        >
                          <option value="openai">OpenAI 兼容（/chat/completions）</option>
                          <option value="anthropic">Anthropic 兼容（/v1/messages）</option>
                        </select>
                      </label>
                    </div>

                    <div className="field-row">
                      <label className="field">
                        <span>接口地址（Base URL）</span>
                        <input
                          className="mono"
                          value={item.baseUrl}
                          placeholder={item.protocol === 'anthropic' ? 'https://api.anthropic.com' : 'https://api.openai.com/v1'}
                          onChange={(e) => updateModel(item.keyId, { baseUrl: e.target.value })}
                        />
                      </label>
                      <label className="field">
                        <span>模型名（Model ID）</span>
                        <input
                          className="mono"
                          value={item.model}
                          placeholder={item.protocol === 'anthropic' ? 'claude-sonnet-4-20250514' : 'gpt-4o-mini'}
                          onChange={(e) => updateModel(item.keyId, { model: e.target.value })}
                        />
                      </label>
                    </div>

                    <div className="field-row">
                      <label className="field">
                        <span>API Key（本机 Ollama 可留空）</span>
                        <input
                          className="mono"
                          type="password"
                          value={item.apiKey ?? ''}
                          placeholder={item.hasSavedKey ? `已保存（${item.apiKeyMask}），留空保持不变` : 'sk-...'}
                          onChange={(e) => updateModel(item.keyId, { apiKey: e.target.value })}
                        />
                      </label>
                      <label className="field">
                        <span>资源档位</span>
                        <select
                          value={item.tier}
                          onChange={(e) => updateModel(item.keyId, { tier: e.target.value as ModelTier })}
                        >
                          {TIER_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    <div className="card-actions" style={{ marginTop: 10 }}>
                      <button className="btn-ghost" onClick={() => void testEndpoint(item)} disabled={busy !== null}>
                        {busy === `test:${item.keyId}` ? '测试中…' : '测试连接'}
                      </button>
                      {item.id && defaultModelId !== item.id && (
                        <button
                          className="btn-ghost"
                          onClick={() => {
                            setDefaultModelId(item.id!)
                            setDirty(true)
                          }}
                          disabled={busy !== null}
                        >
                          设为主控默认
                        </button>
                      )}
                      <button
                        className="btn-ghost"
                        onClick={() => updateModel(item.keyId, { enabled: !(item.enabled ?? true) })}
                        disabled={busy !== null}
                      >
                        {item.enabled === false ? '已停用（点击启用）' : '已启用'}
                      </button>
                      <button className="btn-ghost" onClick={() => removeModel(item.keyId)} disabled={busy !== null}>
                        <IconTrash size={13} /> 删除
                      </button>
                    </div>
                  </div>
                ))}
              </>
            )}

            {state && section === 'external' && (
              <>
                <p className="pane-lead">
                  通过标准 Streamable HTTP MCP 接入任意外部服务或另一台电脑（例如你的公司电脑 / 家中主机），接入后自动进入统一资源池由主控统一调度。
                </p>

                <div className="card" style={{ marginBottom: 14 }}>
                  <div className="card-head">
                    <span className="card-title">内置无头浏览器（自动探测）</span>
                    <span className={`badge ${state.browser?.available ? 'badge-ok' : 'badge-warn'}`}>
                      {state.browser?.available ? '已就绪' : '未检测到 Chrome/Edge'}
                    </span>
                  </div>
                  <div className="card-path mono">{state.browser?.path ?? '—'}</div>
                </div>

                <div className="card-actions" style={{ marginBottom: 12 }}>
                  <button className="btn-primary" onClick={() => addExternal('device')} disabled={busy !== null}>
                    <IconPlus size={13} /> 连接远程设备
                  </button>
                  <button className="btn-ghost" onClick={() => addExternal('mcp')} disabled={busy !== null}>
                    <IconPlus size={13} /> 连接外部 MCP 服务
                  </button>
                </div>

                {externalServers.length === 0 && (
                  <div className="card">
                    <p className="pane-lead muted" style={{ margin: 0 }}>
                      还没有接入外部 MCP 服务或远程设备。点击上方按钮填入 Streamable HTTP MCP 地址（如 `https://.../mcp`），即可把远程电脑或外部工具纳入同一资源池。
                    </p>
                  </div>
                )}

                {externalServers.map((item) => (
                  <div className="card" key={item.keyId} style={{ marginBottom: 12 }}>
                    <div className="card-head">
                      <span className="card-title">{item.name || '未命名服务'}</span>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <span className="badge">{item.kind === 'device' ? '远程设备' : 'MCP 服务'}</span>
                        {item.tools && item.tools.length > 0 && (
                          <span className="badge badge-ok">{item.tools.length} 个工具</span>
                        )}
                      </div>
                    </div>

                    <div className="field-row" style={{ marginTop: 10 }}>
                      <label className="field">
                        <span>名称</span>
                        <input
                          value={item.name}
                          placeholder="例如：公司 Windows 电脑"
                          onChange={(e) => updateExternal(item.keyId, { name: e.target.value })}
                        />
                      </label>
                      <label className="field">
                        <span>资源类型</span>
                        <select
                          value={item.kind}
                          onChange={(e) => updateExternal(item.keyId, { kind: e.target.value as 'mcp' | 'device' })}
                        >
                          <option value="device">远程设备（device）</option>
                          <option value="mcp">外部服务（mcp）</option>
                        </select>
                      </label>
                    </div>

                    <label className="field">
                      <span>MCP 地址（Streamable HTTP URL）</span>
                      <input
                        className="mono"
                        value={item.url}
                        placeholder="https://example.com/mcp"
                        onChange={(e) => updateExternal(item.keyId, { url: e.target.value })}
                      />
                    </label>

                    <div className="field-row">
                      <label className="field">
                        <span>Bearer Token（可选）</span>
                        <input
                          className="mono"
                          type="password"
                          value={item.bearerToken ?? ''}
                          placeholder={item.hasSavedToken ? `已保存（${item.tokenMask}），留空保持不变` : '无鉴权可留空'}
                          onChange={(e) => updateExternal(item.keyId, { bearerToken: e.target.value })}
                        />
                      </label>
                      <label className="field">
                        <span>成本档位</span>
                        <select
                          value={item.costTier ?? 'low'}
                          onChange={(e) => updateExternal(item.keyId, { costTier: e.target.value as CostTier })}
                        >
                          <option value="free">免费</option>
                          <option value="low">低成本</option>
                          <option value="medium">均衡</option>
                          <option value="high">高成本</option>
                        </select>
                      </label>
                    </div>

                    <label className="field">
                      <span>能力描述（供主控做路由判断）</span>
                      <input
                        value={item.description}
                        placeholder="例如：访问公司 Windows 电脑的文件与终端命令"
                        onChange={(e) => updateExternal(item.keyId, { description: e.target.value })}
                      />
                    </label>

                    {item.lastError && <p className="form-error">{item.lastError}</p>}

                    <div className="card-actions" style={{ marginTop: 10 }}>
                      <button className="btn-ghost" onClick={() => void probeExternal(item)} disabled={busy !== null || !item.url.trim()}>
                        {busy === `probe:${item.keyId}` ? '探测中…' : '探测工具'}
                      </button>
                      <button
                        className="btn-ghost"
                        onClick={() => updateExternal(item.keyId, { needsApproval: !(item.needsApproval ?? true) })}
                        disabled={busy !== null}
                      >
                        {item.needsApproval === false ? '调用免审批' : '调用需审批'}
                      </button>
                      <button
                        className="btn-ghost"
                        onClick={() => updateExternal(item.keyId, { enabled: !(item.enabled ?? true) })}
                        disabled={busy !== null}
                      >
                        {item.enabled === false ? '已停用' : '已启用'}
                      </button>
                      <button className="btn-ghost" onClick={() => removeExternal(item.keyId)} disabled={busy !== null}>
                        <IconTrash size={13} /> 删除
                      </button>
                    </div>
                  </div>
                ))}
              </>
            )}

            {state && section === 'workspace' && (
              <>
                <p className="pane-lead">
                  控制助手自主分配资源时的默认上限，以及涉及改文件、跑命令或升级算力时是否先问你。
                </p>

                <fieldset className="fieldset">
                  <legend>资源预算档位</legend>
                  <div className="segmented">
                    {PRESETS.map((p) => (
                      <button
                        key={p.value}
                        className={`seg ${budgetPreset === p.value ? 'seg-on' : ''}`}
                        onClick={() => {
                          setBudgetPreset(p.value)
                          setDirty(true)
                        }}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                  <em>{PRESETS.find((p) => p.value === budgetPreset)?.hint ?? ''}</em>
                </fieldset>

                <fieldset className="fieldset">
                  <legend>操作与资源升级审批</legend>
                  <div className="segmented">
                    {(['ask', 'auto'] as const).map((v) => (
                      <button
                        key={v}
                        className={`seg ${approval === v ? 'seg-on' : ''}`}
                        onClick={() => {
                          setApproval(v)
                          setDirty(true)
                        }}
                      >
                        {v === 'ask' ? '写操作与超预算问我' : '全部自动放行'}
                      </button>
                    ))}
                  </div>
                  <em>推荐开启「写操作与超预算问我」：读资料不打扰，改文件、跑命令或升级强力模型前弹窗确认。</em>
                </fieldset>

                <label className="field narrow">
                  <span>单轮默认最多几步</span>
                  <input
                    type="number"
                    min={1}
                    max={40}
                    value={maxSteps}
                    onChange={(e) => {
                      setMaxSteps(Number(e.target.value))
                      setDirty(true)
                    }}
                  />
                </label>

                <label className="field">
                  <span>工作区目录</span>
                  <input className="mono" value={state.workspace} readOnly />
                  <em>所有文件与终端命令默认限定在此目录内执行。</em>
                </label>

                <div className="card" style={{ marginTop: 14 }}>
                  <div className="card-head">
                    <div className="card-title">
                      <span>一键局域网 &amp; 手机扫码配对</span>
                      <span className={`badge ${state.lanEnabled ? 'badge-ok' : 'badge-warn'}`}>
                        {state.lanEnabled ? `已开放局域网 (:${state.listenPort})` : '仅本机可连'}
                      </span>
                    </div>
                  </div>
                  <p className="card-note" style={{ marginTop: 6, marginBottom: 10 }}>
                    当前监听 <code className="mono">{state.listenHost}:{state.listenPort}</code> · 凭证保护：
                    <strong style={{ color: 'var(--text-2)' }}>{VAULT_LABELS[state.vaultBackend]}</strong>。开启局域网后，iPhone 相机扫码即可自动免输口令解锁，并在 Safari 点「分享 → 添加到主屏幕」长期全屏使用。
                  </p>
                  <div className="card-actions" style={{ marginTop: 4, marginBottom: 12, flexWrap: 'wrap' }}>
                    {!state.lanEnabled ? (
                      <>
                        {!state.accessTokenEnabled && (
                          <button
                            className="btn-primary"
                            onClick={() => void toggleLanNow(true, true)}
                            disabled={busy !== null}
                          >
                            {busy === 'lan' ? '开启中…' : '自动生成口令并开启局域网（推荐）'}
                          </button>
                        )}
                        <button
                          className={state.accessTokenEnabled ? 'btn-primary' : 'btn-ghost'}
                          onClick={() => void toggleLanNow(true, false)}
                          disabled={busy !== null}
                        >
                          {busy === 'lan' ? '开启中…' : '开启局域网访问'}
                        </button>
                      </>
                    ) : (
                      <>
                        <button className="btn-primary" onClick={() => void generatePairQr()} disabled={busy !== null}>
                          <IconQr size={14} /> {busy === 'pair' ? '生成中…' : pairInfo ? '刷新配对二维码' : '生成手机配对二维码'}
                        </button>
                        <button className="btn-ghost" onClick={() => void toggleLanNow(false)} disabled={busy !== null}>
                          关闭局域网（切回仅本机）
                        </button>
                      </>
                    )}
                  </div>

                  {pairInfo && pairInfo.endpoints.length > 0 && (() => {
                    const activeEp = pairInfo.endpoints[Math.min(pairIndex, pairInfo.endpoints.length - 1)]!
                    return (
                      <div className="qr-box">
                        <QrCode value={activeEp.pairUrl} size={168} />
                        <div className="qr-info">
                          <strong>用手机相机扫描此码即可直连</strong>
                          <p>一次性配对码 5 分钟内有效，扫码后自动签发 30 天安全会话 Cookie，不暴露长期口令。</p>
                          {pairInfo.endpoints.length > 1 && (
                            <div className="qr-endpoints">
                              {pairInfo.endpoints.map((ep, idx) => (
                                <button
                                  key={ep.url}
                                  className={`seg${idx === pairIndex ? ' seg-on' : ''}`}
                                  onClick={() => setPairIndex(idx)}
                                >
                                  {ep.label}
                                </button>
                              ))}
                            </div>
                          )}
                          <div className="qr-url-row">
                            <code className="mono">{activeEp.url}</code>
                            <button
                              className="btn-ghost"
                              onClick={() => {
                                void navigator.clipboard?.writeText(activeEp.pairUrl)
                                setNote('已复制单次配对链接')
                              }}
                            >
                              <IconCopy size={12} /> 复制配对链接
                            </button>
                          </div>
                        </div>
                      </div>
                    )
                  })()}

                  <div className="modal-sep" style={{ margin: '14px 0 10px' }}>访问口令管理</div>
                  <div className="card-head" style={{ marginBottom: 8 }}>
                    <span className="card-note" style={{ margin: 0 }}>
                      状态：
                      <span className={`badge ${state.accessTokenEnabled && !clearAccessToken ? 'badge-ok' : 'badge-warn'}`} style={{ marginLeft: 6 }}>
                        {clearAccessToken
                          ? '保存后关闭口令'
                          : state.accessTokenEnabled
                            ? `已开启（${state.accessTokenMask}）`
                            : '本机免密'}
                      </span>
                    </span>
                  </div>
                  <label className="field" style={{ marginBottom: 8 }}>
                    <span>{state.accessTokenEnabled ? '更换访问口令（留空保持不变）' : '自定义访问口令（TELOS_ACCESS_TOKEN）'}</span>
                    <input
                      type="password"
                      placeholder={state.accessTokenEnabled ? '输入新口令以覆盖当前口令' : '输入任意自定义口令，保存后加密存入安全凭证库'}
                      value={accessTokenDraft}
                      onChange={(e) => {
                        setAccessTokenDraft(e.target.value)
                        setClearAccessToken(false)
                        setDirty(true)
                      }}
                    />
                  </label>
                  {state.accessTokenEnabled && (
                    <div className="card-actions" style={{ marginTop: 8 }}>
                      <button
                        className="btn-ghost"
                        onClick={() => {
                          setAccessTokenDraft('')
                          setClearAccessToken((v) => !v)
                          setDirty(true)
                        }}
                      >
                        {clearAccessToken ? '撤销关闭口令' : '关闭口令保护'}
                      </button>
                      <button
                        className="btn-ghost"
                        onClick={() => {
                          void api('/api/auth/logout', { method: 'POST' }).then(() => {
                            useStore.getState().setAuth('locked', true)
                          })
                        }}
                      >
                        立即锁定此设备
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}

            {state && section === 'about' && (
              <>
                <fieldset className="fieldset">
                  <legend>界面模式</legend>
                  <div className="segmented">
                    <button
                      className={`seg ${viewMode === 'assistant' ? 'seg-on' : ''}`}
                      onClick={() => setViewMode('assistant')}
                    >
                      助手视图（推荐）
                    </button>
                    <button
                      className={`seg ${viewMode === 'developer' ? 'seg-on' : ''}`}
                      onClick={() => setViewMode('developer')}
                    >
                      开发者视图
                    </button>
                  </div>
                  <em>助手视图隐藏底层 ID 与技术黑话，适合日常使用；开发者视图展示完整会话/任务/资源 ID 与耗时。</em>
                </fieldset>

                <div className="about-grid">
                  <span>版本</span>
                  <span className="mono">{state.version}</span>
                  <span>数据目录</span>
                  <span className="mono">{state.home}</span>
                  <span>工作区</span>
                  <span className="mono">{state.workspace}</span>
                  <span>模型资源</span>
                  <span className="mono">
                    {state.models.filter((m) => m.enabled).length} / {state.models.length} 启用
                  </span>
                  <span>外部 MCP / 设备</span>
                  <span className="mono">{state.externalServers?.length ?? 0} 个</span>
                </div>
                <p className="pane-lead">
                  Telos 是可自部署的个人 AI 助手：所有数据留在你自己的电脑上，将模型、命令、浏览器、定时追踪、外部 MCP 与远程设备统一抽象为资源，由模型按任务复杂度动态分配。
                </p>
                <div className="pane-actions">
                  <a className="link" href="https://github.com/catnuko/Telos" target="_blank" rel="noreferrer">
                    github.com/catnuko/Telos
                  </a>
                </div>
              </>
            )}
          </div>
        </div>

        <footer className="settings-foot">
          <span className="pane-status">{note || (dirty ? '有未保存的修改' : '')}</span>
          <div className="foot-actions">
            <button className="btn-ghost" onClick={onClose}>
              关闭
            </button>
            <button className="btn-primary" onClick={() => void save()} disabled={busy !== null || !dirty}>
              {busy === 'save' ? '保存中…' : '保存'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  )
}
