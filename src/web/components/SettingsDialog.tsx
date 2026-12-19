import { useCallback, useEffect, useState } from 'react'
import type {
  BudgetPreset,
  ConnectedClientView,
  CostTier,
  DiscoveredModelOption,
  ExternalServerInput,
  ExternalServerProbeResult,
  McpToolSummary,
  ModelDiscoverResult,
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
import { IconChevron, IconCopy, IconPlus, IconQr, IconSmartphone, IconTerminal, IconTrash, IconX } from './Icons'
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
  { id: 'mobile', label: '移动端', hint: '扫码配对与设备管理' },
  { id: 'workspace', label: '预算与审批', hint: '资源分配护栏' },
  { id: 'about', label: '关于', hint: '版本与路径' },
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
  presetModels: DiscoveredModelOption[]
}> = [
  {
    label: 'OpenAI',
    protocol: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    tier: 'balanced',
    presetModels: [
      { id: 'gpt-4o-mini', label: 'gpt-4o-mini', source: 'gateway' },
      { id: 'gpt-4o', label: 'gpt-4o', source: 'gateway' },
      { id: 'o3-mini', label: 'o3-mini', source: 'gateway' },
    ],
  },
  {
    label: 'DeepSeek',
    protocol: 'openai',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    tier: 'fast',
    presetModels: [
      { id: 'deepseek-chat', label: 'deepseek-chat', source: 'gateway' },
      { id: 'deepseek-reasoner', label: 'deepseek-reasoner', source: 'gateway' },
    ],
  },
  {
    label: '本地 Ollama',
    protocol: 'openai',
    name: '本地 Ollama',
    baseUrl: 'http://localhost:11434/v1',
    model: 'qwen2.5:14b',
    tier: 'fast',
    presetModels: [
      { id: 'qwen2.5:14b', label: 'qwen2.5:14b', source: 'gateway' },
      { id: 'llama3.2', label: 'llama3.2', source: 'gateway' },
      { id: 'deepseek-r1:14b', label: 'deepseek-r1:14b', source: 'gateway' },
    ],
  },
  {
    label: 'Claude 官方',
    protocol: 'anthropic',
    name: 'Claude',
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-sonnet-4-20250514',
    tier: 'strong',
    presetModels: [
      { id: 'claude-sonnet-4-20250514', label: 'claude-sonnet-4-20250514', source: 'gateway' },
      { id: 'claude-opus-4-20250514', label: 'claude-opus-4-20250514', source: 'gateway' },
      { id: 'claude-3-5-haiku-latest', label: 'claude-3-5-haiku-latest', source: 'gateway' },
    ],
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
    name: protocol === 'anthropic' ? 'Anthropic 兼容网关' : 'OpenAI 兼容网关',
    protocol,
    baseUrl: protocol === 'anthropic' ? 'https://api.anthropic.com' : 'https://api.openai.com/v1',
    apiKey: '',
    model: '',
    tier: protocol === 'anthropic' ? 'strong' : 'balanced',
    enabled: true,
    availableModels: [],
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

function extractHost(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (!trimmed) return '未填地址'
  try {
    return new URL(trimmed).host
  } catch {
    return trimmed.replace(/^https?:\/\//i, '').split('/')[0] || trimmed
  }
}

function compactKeyMask(item: DraftModel): string {
  const draft = item.apiKey?.trim() ?? ''
  if (draft.length > 8) return `${draft.slice(0, 4)}...${draft.slice(-4)}`
  if (draft.length > 0) return '••••'
  const saved = (item.apiKeyMask ?? '').trim()
  if (saved) return saved.replace(/•+/g, '...')
  return item.hasSavedKey ? '已存密钥' : '免密'
}

function providerBadgeInfo(item: DraftModel): { glyph: string; tone: string } {
  const hay = `${item.name} ${item.baseUrl}`.toLowerCase()
  if (hay.includes('deepseek')) return { glyph: 'DS', tone: 'blue' }
  if (hay.includes('ollama') || hay.includes('11434')) return { glyph: 'OL', tone: 'slate' }
  if (item.protocol === 'anthropic' || hay.includes('claude')) return { glyph: 'AN', tone: 'amber' }
  const first = (item.name || 'AI').trim().slice(0, 1).toUpperCase()
  return { glyph: first || 'AI', tone: 'teal' }
}

function formatAgo(ts: number): string {
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000))
  if (diffSec < 15) return '刚刚活跃'
  if (diffSec < 60) return `${diffSec} 秒前`
  const min = Math.floor(diffSec / 60)
  if (min < 60) return `${min} 分钟前`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `${hr} 小时前`
  return `${Math.floor(hr / 24)} 天前`
}

export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const [state, setState] = useState<SettingsState | null>(null)
  const storeSection = useStore((s) => s.settingsSection)
  const [section, setSection] = useState<Section>(storeSection)
  const [models, setModels] = useState<DraftModel[]>([])
  const [expandedModelIds, setExpandedModelIds] = useState<Set<string>>(() => new Set())
  const [externalServers, setExternalServers] = useState<DraftExternal[]>([])
  const [defaultModelId, setDefaultModelId] = useState<string | null>(null)
  const [budgetPreset, setBudgetPreset] = useState<BudgetPreset>('balanced')
  const [approval, setApproval] = useState<'ask' | 'auto'>('ask')
  const [maxSteps, setMaxSteps] = useState<number>(12)
  const [accessTokenDraft, setAccessTokenDraft] = useState('')
  const [clearAccessToken, setClearAccessToken] = useState(false)
  const [pairInfo, setPairInfo] = useState<PairCodeResult | null>(null)
  const [pairIndex, setPairIndex] = useState(0)
  const [devices, setDevices] = useState<ConnectedClientView[]>([])
  const [loadingDevices, setLoadingDevices] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState<string | null>(null)

  useEffect(() => {
    setSection(storeSection)
  }, [storeSection])

  const selectSection = (nextSection: Section) => {
    setSection(nextSection)
    useStore.setState({ settingsSection: nextSection })
  }

  const toggleModelExpanded = (keyId: string) => {
    setExpandedModelIds((prev) => {
      const next = new Set(prev)
      if (next.has(keyId)) next.delete(keyId)
      else next.add(keyId)
      return next
    })
  }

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
      availableModels: m.availableModels ?? [],
      hasSavedKey: m.hasApiKey,
      apiKeyMask: m.apiKeyMask,
    }))
    if (autoAdd) {
      const draft = emptyDraft(autoAdd)
      mapped.push(draft)
      setExpandedModelIds((prev) => new Set([...prev, draft.keyId]))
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
      .then((next) => {
        syncFromState(next, pending)
        for (const saved of next.models) {
          if ((saved.availableModels?.length ?? 0) > 0 || !saved.baseUrl.trim()) continue
          void api<ModelDiscoverResult>('/api/settings/models/discover', {
            method: 'POST',
            body: JSON.stringify({
              protocol: saved.protocol,
              baseUrl: saved.baseUrl,
              endpointId: saved.id,
            }),
          })
            .then((res) => {
              if (!res.ok || res.models.length === 0) return
              setModels((prev) =>
                prev.map((m) => (m.id === saved.id ? { ...m, availableModels: res.models } : m)),
              )
            })
            .catch(() => undefined)
        }
      })
      .catch((err) => setNote(err instanceof Error ? err.message : String(err)))
  }, [])

  const loadDevices = useCallback(async (silent = false) => {
    if (!silent) setLoadingDevices(true)
    try {
      const res = await api<{ devices: ConnectedClientView[] }>('/api/devices')
      setDevices(res.devices ?? [])
    } catch {
      // ignore
    } finally {
      if (!silent) setLoadingDevices(false)
    }
  }, [])

  useEffect(() => {
    if (section !== 'mobile') return
    void loadDevices(false)
    const timer = window.setInterval(() => {
      void loadDevices(true)
    }, 5000)
    return () => window.clearInterval(timer)
  }, [section, loadDevices])

  const kickDevice = async (dev: ConnectedClientView) => {
    setBusy(`kick:${dev.id}`)
    try {
      await api(`/api/devices/${encodeURIComponent(dev.id)}`, { method: 'DELETE' })
      setNote(`已断开设备「${dev.name}」`)
      await loadDevices(true)
    } catch (err) {
      setNote(`断开设备失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(null)
    }
  }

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
    setExpandedModelIds((prev) => new Set([...prev, created.keyId]))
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
      availableModels: tpl.presetModels,
      hasSavedKey: false,
      apiKeyMask: '',
    }
    setModels((prev) => [...prev, created])
    setExpandedModelIds((prev) => new Set([...prev, created.keyId]))
    setDirty(true)
  }

  const removeModel = (keyId: string) => {
    setModels((prev) => prev.filter((m) => m.keyId !== keyId))
    setExpandedModelIds((prev) => {
      const next = new Set(prev)
      next.delete(keyId)
      return next
    })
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

  const persistSettingsSnapshot = async (nextModels: DraftModel[], successNote: string) => {
    if (nextModels.some((m) => !m.baseUrl.trim() || !m.model.trim())) return false
    const payloadModels: ModelEndpointInput[] = nextModels.map((m) => ({
      ...(m.id ? { id: m.id } : {}),
      name: m.name,
      protocol: m.protocol,
      baseUrl: m.baseUrl,
      ...(m.apiKey?.trim() ? { apiKey: m.apiKey.trim() } : m.id ? {} : { apiKey: '' }),
      model: m.model,
      tier: m.tier,
      enabled: m.enabled ?? true,
      availableModels: m.availableModels ?? [],
    }))
    const next = await api<SettingsState>('/api/settings', {
      method: 'POST',
      body: JSON.stringify({
        models: payloadModels,
        defaultModelId,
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
          ready: next.ready,
        },
      })
    }
    setNote(successNote)
    return true
  }

  const toggleModelEnabledQuick = async (item: DraftModel) => {
    const nextEnabled = !(item.enabled ?? true)
    const nextList = models.map((m) => (m.keyId === item.keyId ? { ...m, enabled: nextEnabled } : m))
    setModels(nextList)
    setDirty(true)
    if (item.id && item.model.trim() && item.baseUrl.trim()) {
      await persistSettingsSnapshot(nextList, `已${nextEnabled ? '启用' : '停用'}「${item.name}」`).catch(() => undefined)
    }
  }

  const discoverModels = async (item: DraftModel) => {
    setBusy(`discover:${item.keyId}`)
    setNote(`正在从网关与 MCP 获取可用模型…`)
    try {
      const res = await api<ModelDiscoverResult>('/api/settings/models/discover', {
        method: 'POST',
        body: JSON.stringify({
          protocol: item.protocol,
          baseUrl: item.baseUrl,
          apiKey: item.apiKey?.trim() ? item.apiKey.trim() : undefined,
          endpointId: item.id,
        }),
      })
      if (res.ok && res.models.length > 0) {
        const keepCurrent = Boolean(item.model && res.models.some((m) => m.id === item.model))
        const nextModel = keepCurrent ? item.model : res.models[0]!.id
        const nextList = models.map((m) =>
          m.keyId === item.keyId
            ? { ...m, availableModels: res.models, model: nextModel }
            : m,
        )
        setModels(nextList)
        const parts: string[] = []
        if (res.gatewayCount > 0) parts.push(`网关 ${res.gatewayCount}`)
        if (res.mcpCount > 0) parts.push(`MCP ${res.mcpCount}`)
        const summary = `已获取 ${res.models.length} 个模型（${parts.join(' · ') || '已合并'}，${res.latencyMs}ms）`
        const autoSaved = await persistSettingsSnapshot(nextList, `${summary}，已自动保存到本地`).catch(() => false)
        if (!autoSaved) {
          if (!keepCurrent || !item.id) setDirty(true)
          setNote(summary)
        }
      } else {
        setNote(`获取模型失败：${res.error ?? '未返回可用模型'}`)
      }
    } catch (err) {
      setNote(`获取模型失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(null)
    }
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
      if (res.ok) {
        const summary = `连接成功（${res.latencyMs}ms）：${res.reply ?? 'OK'}`
        const autoSaved = await persistSettingsSnapshot(models, `${summary} · 已自动保存到本地`).catch(() => false)
        if (!autoSaved) setNote(summary)
      } else {
        setNote(`测试失败：${res.error ?? '未知错误'}`)
      }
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
      setNote('已生成 5 分钟单次有效配对二维码，请用 iPhone 相机或移动端扫码')
    } catch (err) {
      setNote(`生成二维码失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(null)
    }
  }

  const save = async () => {
    if (models.some((m) => !m.model.trim())) {
      const missing = models.find((m) => !m.model.trim())
      if (missing) setExpandedModelIds((prev) => new Set([...prev, missing.keyId]))
      setNote('请先点击「获取模型」并从下拉框中选择模型后再保存')
      return
    }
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
        availableModels: m.availableModels ?? [],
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
      setExpandedModelIds(new Set())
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
      setNote('已保存并折叠归档到模型资源池')
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  const onlineMobileCount = devices.filter((d) => d.online && d.kind === 'mobile').length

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
                onClick={() => selectSection(item.id)}
              >
                <span className="rail-label">{item.label}</span>
                <span className="rail-hint">{item.hint}</span>
                {item.id === 'models' && state && (
                  <span className={`rail-dot ${state.ready ? 'ok' : 'warn'}`} />
                )}
                {item.id === 'mobile' && state?.lanEnabled && (
                  <span className="rail-dot ok" title="局域网访问已开启" />
                )}
              </button>
            ))}
          </nav>

          <div className="settings-pane">
            {!state && <div className="settings-loading">读取中…</div>}

            {state && section === 'models' && (
              <>
                <p className="pane-lead">
                  已保存的模型网关默认收起为简洁卡片，点击右侧详情图标即可展开修改地址、拉取模型或切换档位。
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

                <div className="magpie-model-list">
                  {models.map((item) => {
                    const isExpanded = expandedModelIds.has(item.keyId) || !item.id
                    const isEnabled = item.enabled !== false
                    const isDefault = Boolean(item.id && defaultModelId === item.id)
                    const badge = providerBadgeInfo(item)
                    const count = item.availableModels?.length ?? 0
                    const subParts = [
                      extractHost(item.baseUrl),
                      item.model || '待选模型',
                      count > 0 ? `${count} 个模型` : '',
                    ].filter(Boolean)

                    return (
                      <div
                        className={`magpie-model-card${isExpanded ? ' is-expanded' : ''}${!isEnabled ? ' is-disabled' : ''}`}
                        key={item.keyId}
                      >
                        <div className="magpie-model-row" onClick={() => toggleModelExpanded(item.keyId)}>
                          <div className="magpie-model-left">
                            <span className={`magpie-provider-icon tone-${badge.tone}`}>{badge.glyph}</span>
                            <div className="magpie-model-info">
                              <div className="magpie-model-title-line">
                                <strong>{item.name || item.model || '未命名网关'}</strong>
                                {isDefault && <span className="magpie-default-pill">默认</span>}
                                {!item.id && <span className="magpie-draft-pill">待保存</span>}
                              </div>
                              <div className="magpie-model-sub">{subParts.join(' · ')}</div>
                            </div>
                          </div>

                          <div className="magpie-model-right" onClick={(e) => e.stopPropagation()}>
                            <span className="magpie-key-status" title="当前密钥状态">
                              <i className={`magpie-status-dot${isEnabled && item.model ? ' is-ok' : ''}`} />
                              <span className="mono">{compactKeyMask(item)}</span>
                            </span>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={isEnabled}
                              aria-label={isEnabled ? `停用 ${item.name}` : `启用 ${item.name}`}
                              className={`magpie-switch${isEnabled ? ' is-on' : ''}`}
                              onClick={() => void toggleModelEnabledQuick(item)}
                              disabled={busy !== null}
                            >
                              <span className="magpie-switch-thumb" />
                            </button>
                            <button
                              type="button"
                              className={`magpie-expand-btn${isExpanded ? ' is-open' : ''}`}
                              onClick={() => toggleModelExpanded(item.keyId)}
                              title={isExpanded ? '收起详情' : '展开详情'}
                              aria-label={isExpanded ? '收起详情' : '展开详情'}
                            >
                              <IconChevron size={14} />
                            </button>
                          </div>
                        </div>

                        {isExpanded && (
                          <div className="magpie-model-detail">
                            <div className="field-row">
                              <label className="field">
                                <span>显示名称</span>
                                <input
                                  value={item.name}
                                  placeholder="例如：Magpie / DeepSeek"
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
                                <span>API Key（本机免鉴权服务可留空）</span>
                                <input
                                  className="mono"
                                  type="password"
                                  value={item.apiKey ?? ''}
                                  placeholder={item.hasSavedKey ? `已保存（${item.apiKeyMask}），留空保持不变` : 'sk-...'}
                                  onChange={(e) => updateModel(item.keyId, { apiKey: e.target.value })}
                                />
                              </label>
                            </div>

                            <div className="field-row">
                              <div className="field">
                                <span>当前选用模型</span>
                                <div className="select-row">
                                  <select
                                    value={item.model}
                                    onChange={(e) => {
                                      const picked = e.target.value
                                      const nextList = models.map((m) => (m.keyId === item.keyId ? { ...m, model: picked } : m))
                                      setModels(nextList)
                                      setDirty(true)
                                      if (picked && item.id) {
                                        void persistSettingsSnapshot(nextList, `已切换为 ${picked} 并保存到本地`).catch(() => undefined)
                                      }
                                    }}
                                    aria-label="选择模型"
                                  >
                                    {(() => {
                                      const opts = item.availableModels ?? []
                                      const gwOpts = opts.filter((o) => o.source === 'gateway')
                                      const mcpOpts = opts.filter((o) => o.source === 'mcp')
                                      const inOpts = Boolean(item.model && opts.some((o) => o.id === item.model))
                                      return (
                                        <>
                                          {!item.model && (
                                            <option value="">
                                              {opts.length > 0 ? '请选择模型…' : '请先点击右侧「获取模型」…'}
                                            </option>
                                          )}
                                          {item.model && !inOpts && (
                                            <option value={item.model}>{item.model}（当前已选）</option>
                                          )}
                                          {gwOpts.length > 0 && (
                                            <optgroup label={`网关模型 (${gwOpts.length})`}>
                                              {gwOpts.map((opt) => (
                                                <option key={`gw-${opt.id}`} value={opt.id}>
                                                  {opt.label}
                                                </option>
                                              ))}
                                            </optgroup>
                                          )}
                                          {mcpOpts.length > 0 && (
                                            <optgroup label={`MCP 模型 (${mcpOpts.length})`}>
                                              {mcpOpts.map((opt) => (
                                                <option key={`mcp-${opt.id}`} value={opt.id}>
                                                  {opt.label}
                                                </option>
                                              ))}
                                            </optgroup>
                                          )}
                                        </>
                                      )
                                    })()}
                                  </select>
                                  <button
                                    type="button"
                                    className="btn-ghost"
                                    onClick={() => void discoverModels(item)}
                                    disabled={
                                      busy !== null ||
                                      (!item.baseUrl.trim() && !externalServers.some((s) => s.enabled !== false && s.url.trim()))
                                    }
                                    title="从当前网关与已启用的 MCP 服务拉取可用模型列表"
                                  >
                                    {busy === `discover:${item.keyId}` ? '获取中…' : '获取模型'}
                                  </button>
                                </div>
                              </div>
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
                              <button
                                className="btn-ghost"
                                onClick={() => void testEndpoint(item)}
                                disabled={busy !== null || !item.model.trim()}
                              >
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
                              <button className="btn-ghost" onClick={() => removeModel(item.keyId)} disabled={busy !== null}>
                                <IconTrash size={13} /> 删除
                              </button>
                              {item.id && (
                                <button
                                  className="btn-ghost"
                                  style={{ marginLeft: 'auto' }}
                                  onClick={() => toggleModelExpanded(item.keyId)}
                                >
                                  收起
                                </button>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              </>
            )}

            {state && section === 'external' && (
              <>
                <p className="pane-lead">
                  通过标准 Streamable HTTP MCP 接入任意外部服务或另一台电脑（例如你的公司电脑 / 家中主机），接入后自动进入统一资源池由主控统一调度。
                </p>

                <div className="card" style={{ marginBottom: 14 }}>
                  <div className="card-head">
                    <span className="card-title">内置实时浏览器（自动探测）</span>
                    <span className={`badge ${state.browser?.available ? 'badge-ok' : 'badge-warn'}`}>
                      {state.browser?.available ? '已就绪 · 支持实时接管' : '未检测到 Chrome/Edge'}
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
              </>
            )}

            {state && section === 'mobile' && (
              <>
                <p className="pane-lead">
                  让手机在同一局域网（或 Tailscale 异地组网）下直连本机 Telos，实时查看哪些终端正在连接并支持随时断开。
                </p>

                <div className="card" style={{ marginBottom: 14 }}>
                  <div className="card-head">
                    <div className="card-title">
                      <IconSmartphone size={15} />
                      <span>已连接设备管理</span>
                      <span className={`badge ${devices.some((d) => d.online) ? 'badge-ok' : 'badge-warn'}`}>
                        在线 {devices.filter((d) => d.online).length} 台
                        {onlineMobileCount > 0 ? ` · 手机 ${onlineMobileCount} 台` : ''}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn-ghost"
                      style={{ padding: '4px 10px', fontSize: 11.5 }}
                      onClick={() => void loadDevices(false)}
                      disabled={loadingDevices}
                    >
                      {loadingDevices ? '刷新中…' : '刷新'}
                    </button>
                  </div>

                  {devices.length === 0 ? (
                    <p className="card-note" style={{ marginTop: 8 }}>
                      暂无活跃连接设备。手机端连接后会自动显示在这里。
                    </p>
                  ) : (
                    <div className="device-list">
                      {devices.map((dev) => {
                        const icon =
                          dev.kind === 'mobile'
                            ? '📱'
                            : dev.kind === 'desktop'
                              ? '💻'
                              : dev.kind === 'cli'
                                ? '⌨️'
                                : '🌐'
                        return (
                          <div key={dev.id} className={`device-row${dev.online ? ' is-online' : ''}`}>
                            <span className="device-icon" aria-hidden="true">
                              {icon}
                            </span>
                            <div className="device-info">
                              <div className="device-title-line">
                                <strong>{dev.name}</strong>
                                <span className={`device-state-pill${dev.online ? ' is-on' : ''}`}>
                                  <i className={`magpie-status-dot${dev.online ? ' is-ok' : ''}`} />
                                  {dev.wsCount > 0 ? '实时在线' : dev.online ? '在线' : '近期访问'}
                                </span>
                                {dev.isCurrent && <span className="magpie-default-pill">当前窗口</span>}
                              </div>
                              <div className="device-sub">
                                <span className="mono">{dev.ip}</span>
                                <span>· {formatAgo(dev.lastSeenAt)}</span>
                                {dev.wsCount > 1 && <span>· {dev.wsCount} 个会话窗口</span>}
                              </div>
                            </div>
                            {!dev.isCurrent && (
                              <button
                                type="button"
                                className="btn-ghost device-kick-btn"
                                onClick={() => void kickDevice(dev)}
                                disabled={busy !== null}
                              >
                                {busy === `kick:${dev.id}` ? '断开中…' : '断开连接'}
                              </button>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>

                <div className="card">
                  <div className="card-head">
                    <div className="card-title">
                      <IconQr size={15} />
                      <span>一键局域网 &amp; 手机扫码配对</span>
                      <span className={`badge ${state.lanEnabled ? 'badge-ok' : 'badge-warn'}`}>
                        {state.lanEnabled ? `已开放局域网 (:${state.listenPort})` : '仅本机可连'}
                      </span>
                    </div>
                  </div>
                  <p className="card-note" style={{ marginTop: 6, marginBottom: 10 }}>
                    当前监听 <code className="mono">{state.listenHost}:{state.listenPort}</code> · 凭证保护：
                    <strong style={{ color: 'var(--text-2)' }}>{VAULT_LABELS[state.vaultBackend]}</strong>。开启局域网后，打开手机 Telos 客户端或相机扫码即可自动配对直连。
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
                          <strong>用手机客户端或相机扫描此码即可直连</strong>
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
