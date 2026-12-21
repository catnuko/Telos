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
import { useStore, type SettingsSubKey } from '../store'
import { getThemePref, setThemePref, type ThemePref } from '../theme'
import {
  IconAlert,
  IconCheck,
  IconCheckCircle,
  IconChevron,
  IconChevronLeft,
  IconCopy,
  IconInfo,
  IconLock,
  IconMinusCircle,
  IconMonitor,
  IconPlug,
  IconPlus,
  IconQr,
  IconRefresh,
  IconSmartphone,
  IconTrash,
  IconX,
} from './Icons'
import { QrCode } from './QrCode'
import {
  getNativeActiveRoute,
  hasNativeTelosNavBridge,
  isNativeTelosShell,
  launchQrScanner,
  QrScannerSheet,
  requestNativeDisconnect,
  requestNativeReprobe,
  type NativeActiveRoute,
} from './QrScannerSheet'

const VAULT_LABELS: Record<VaultBackend, string> = {
  keychain: 'macOS 钥匙串 + AES-256-GCM',
  dpapi: 'Windows DPAPI + AES-256-GCM',
  env: '环境变量主密钥 + AES-256-GCM',
  file: '本机 0600 密钥文件 + AES-256-GCM',
}

const SUB_TITLE: Record<SettingsSubKey, string> = {
  models: '大脑与模型',
  workspace: '预算与审批',
  external: '外部服务与设备',
  mobile: '移动端连接',
  appearance: '外观',
  about: '关于',
}

const PRESETS: Array<{ value: BudgetPreset; label: string; sub: string }> = [
  { value: 'saver', label: '省钱', sub: '优先快速低成本模型，默认最多 6 步；超额先问你' },
  { value: 'balanced', label: '均衡', sub: '推荐：日常用均衡档，最多 12 步；申请强力模型前先问你' },
  { value: 'max', label: '全力', sub: '允许直接动用强力深度推理模型与最多 24 步' },
]

const TIER_CHIPS: Array<{ value: ModelTier; label: string }> = [
  { value: 'fast', label: '快档省钱' },
  { value: 'balanced', label: '日常均衡' },
  { value: 'strong', label: '强力推理' },
]

const TIER_LABEL: Record<ModelTier, string> = {
  fast: '快档',
  balanced: '均衡档',
  strong: '强力档',
}

const QUICK_TEMPLATES: Array<{
  label: string
  kind: 'openai' | 'anthropic' | 'ollama'
  protocol: ModelProtocol
  name: string
  baseUrl: string
  model: string
  tier: ModelTier
  presetModels: DiscoveredModelOption[]
}> = [
  {
    label: 'OpenAI',
    kind: 'openai',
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
    kind: 'openai',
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
    kind: 'ollama',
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
    label: 'Claude',
    kind: 'anthropic',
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
  uiKind: 'openai' | 'anthropic' | 'ollama'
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

function inferUiKind(protocol: ModelProtocol, baseUrl: string): 'openai' | 'anthropic' | 'ollama' {
  if (protocol === 'anthropic') return 'anthropic'
  if (baseUrl.includes('11434') || baseUrl.toLowerCase().includes('ollama')) return 'ollama'
  return 'openai'
}

function createEmptyModel(kind: 'openai' | 'anthropic' | 'ollama' = 'openai'): DraftModel {
  if (kind === 'anthropic') {
    return {
      keyId: `new-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      uiKind: 'anthropic',
      name: 'Claude',
      protocol: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      apiKey: '',
      model: '',
      tier: 'strong',
      enabled: true,
      availableModels: [],
      hasSavedKey: false,
      apiKeyMask: '',
    }
  }
  if (kind === 'ollama') {
    return {
      keyId: `new-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      uiKind: 'ollama',
      name: '本地 Ollama',
      protocol: 'openai',
      baseUrl: 'http://localhost:11434/v1',
      apiKey: '',
      model: '',
      tier: 'fast',
      enabled: true,
      availableModels: [],
      hasSavedKey: false,
      apiKeyMask: '',
    }
  }
  return {
    keyId: `new-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    uiKind: 'openai',
    name: '',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: '',
    tier: 'balanced',
    enabled: true,
    availableModels: [],
    hasSavedKey: false,
    apiKeyMask: '',
  }
}

function createEmptyExternal(kind: 'mcp' | 'device'): DraftExternal {
  return {
    keyId: `ext-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    kind,
    name: '',
    description: kind === 'device' ? '连接另一台电脑的文件与终端命令' : '接入外部 MCP 工具与数据能力',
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

export function SettingsSubView({ subKey }: { subKey: SettingsSubKey }) {
  const closeSettingsSub = useStore((s) => s.closeSettingsSub)
  const storeSettings = useStore((s) => s.settings)
  const setStoreSettings = useStore((s) => s.setSettings)
  const authRequired = useStore((s) => s.authRequired)
  const notify = useStore((s) => s.notify)

  const [state, setState] = useState<SettingsState | null>(storeSettings)
  const [models, setModels] = useState<DraftModel[]>([])
  const [externalServers, setExternalServers] = useState<DraftExternal[]>([])
  const [defaultModelId, setDefaultModelId] = useState<string | null>(null)
  const [themePref, setThemePrefState] = useState<ThemePref>(() => getThemePref())

  // Sheet states (strictly matching Open Design bottom sheet interactions)
  const [editingModel, setEditingModel] = useState<DraftModel | null>(null)
  const [makeDefaultInSheet, setMakeDefaultInSheet] = useState(false)
  const [sheetNote, setSheetNote] = useState('')
  const [editingExternal, setEditingExternal] = useState<DraftExternal | null>(null)
  const [passcodeSheetOpen, setPasscodeSheetOpen] = useState(false)
  const [passcodeDraft, setPasscodeDraft] = useState('')
  const [remoteSheetMode, setRemoteSheetMode] = useState<'public' | 'relay' | null>(null)
  const [publicUrlDraft, setPublicUrlDraft] = useState('')
  const [relayUrlDraft, setRelayUrlDraft] = useState('')
  const [relayTokenDraft, setRelayTokenDraft] = useState('')
  const [relayEnabledDraft, setRelayEnabledDraft] = useState(false)

  // Mobile pairing & devices
  const [pairInfo, setPairInfo] = useState<PairCodeResult | null>(null)
  const [pairIndex, setPairIndex] = useState(0)
  const [scannerOpen, setScannerOpen] = useState(false)
  const [nativeRoute, setNativeRoute] = useState<NativeActiveRoute | null>(() => getNativeActiveRoute())
  const [devices, setDevices] = useState<ConnectedClientView[]>([])
  const [loadingDevices, setLoadingDevices] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)

  const syncFromState = useCallback(
    (next: SettingsState) => {
      setState(next)
      setStoreSettings(next)
      setModels(
        next.models.map((m) => ({
          keyId: m.id,
          id: m.id,
          uiKind: inferUiKind(m.protocol, m.baseUrl),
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
        })),
      )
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
    },
    [setStoreSettings],
  )

  useEffect(() => {
    const pendingProto = useStore.getState().pendingAddProtocol
    if (pendingProto) {
      useStore.getState().clearPendingAddProtocol()
    }
    void api<SettingsState>('/api/settings')
      .then((next) => {
        syncFromState(next)
        if (pendingProto) {
          const draft = createEmptyModel(pendingProto === 'anthropic' ? 'anthropic' : 'openai')
          setEditingModel(draft)
          setMakeDefaultInSheet(next.models.length === 0)
          setSheetNote('')
        }
        // 桌面端进入「移动端连接」时，若局域网或远程隧道已就绪，自动展示配对二维码，无需多点一次
        const hasRemote = Boolean(next.publicUrl?.trim() || (next.relay?.enabled && next.relay?.connected))
        if (
          subKey === 'mobile' &&
          window.innerWidth > 860 &&
          (next.lanEnabled || (hasRemote && next.accessTokenEnabled))
        ) {
          void api<PairCodeResult>('/api/auth/pair-code', { method: 'POST' })
            .then((qr) => {
              setPairInfo(qr)
              setPairIndex(0)
            })
            .catch(() => undefined)
        }
      })
      .catch((err) => notify('error', err instanceof Error ? err.message : '读取设置失败'))
  }, [syncFromState, notify])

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
    if (subKey !== 'mobile') return
    setNativeRoute(getNativeActiveRoute())
    const onRoute = () => setNativeRoute(getNativeActiveRoute())
    window.addEventListener('telos-route-changed', onRoute)
    void loadDevices(false)
    const timer = window.setInterval(() => void loadDevices(true), 5000)
    return () => {
      window.removeEventListener('telos-route-changed', onRoute)
      window.clearInterval(timer)
    }
  }, [subKey, loadDevices])

  const toModelPayload = (list: DraftModel[]): ModelEndpointInput[] =>
    list.map((m) => ({
      ...(m.id ? { id: m.id } : {}),
      name: m.name.trim() || m.model.trim() || '模型网关',
      protocol: m.protocol,
      baseUrl: m.baseUrl.trim(),
      ...(m.apiKey?.trim() ? { apiKey: m.apiKey.trim() } : m.id ? {} : { apiKey: '' }),
      model: m.model.trim(),
      tier: m.tier,
      enabled: m.enabled ?? true,
      availableModels: m.availableModels ?? [],
    }))

  const toExternalPayload = (list: DraftExternal[]): ExternalServerInput[] =>
    list.map((s) => ({
      ...(s.id ? { id: s.id } : {}),
      kind: s.kind,
      name: s.name.trim() || '外部服务',
      description: s.description.trim(),
      url: s.url.trim(),
      ...(s.bearerToken?.trim() ? { bearerToken: s.bearerToken.trim() } : s.id ? {} : { bearerToken: '' }),
      costTier: (s.costTier ?? 'low') as CostTier,
      needsApproval: s.needsApproval ?? true,
      enabled: s.enabled ?? true,
    }))

  // ---------- 1. 模型操作 ----------
  async function toggleModelEnabled(item: DraftModel) {
    if (busy) return
    const nextEnabled = !(item.enabled ?? true)
    const nextList = models.map((m) => (m.keyId === item.keyId ? { ...m, enabled: nextEnabled } : m))
    setModels(nextList)
    setBusy(`toggle:${item.keyId}`)
    try {
      const next = await api<SettingsState>('/api/settings', {
        method: 'POST',
        body: JSON.stringify({ models: toModelPayload(nextList), defaultModelId }),
      })
      syncFromState(next)
      notify('info', nextEnabled ? `已启用「${item.name}」` : `已暂停「${item.name}」`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '更新模型状态失败')
    } finally {
      setBusy(null)
    }
  }

  async function discoverInSheet() {
    if (!editingModel || busy) return
    setBusy('discover')
    setSheetNote('正在从接口与 MCP 拉取可用模型…')
    try {
      const res = await api<ModelDiscoverResult>('/api/settings/models/discover', {
        method: 'POST',
        body: JSON.stringify({
          protocol: editingModel.protocol,
          baseUrl: editingModel.baseUrl.trim(),
          apiKey: editingModel.apiKey?.trim() ? editingModel.apiKey.trim() : undefined,
          endpointId: editingModel.id,
        }),
      })
      if (res.ok && res.models.length > 0) {
        const keep = Boolean(editingModel.model && res.models.some((m) => m.id === editingModel.model))
        const picked = keep ? editingModel.model : res.models[0]!.id
        setEditingModel((prev) => (prev ? { ...prev, availableModels: res.models, model: picked } : prev))
        setSheetNote(`已获取 ${res.models.length} 个模型（${res.latencyMs}ms）`)
      } else {
        setSheetNote(`获取模型失败：${res.error ?? '未返回可用模型'}`)
      }
    } catch (err) {
      setSheetNote(`获取模型失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(null)
    }
  }

  async function testInSheet() {
    if (!editingModel || busy) return
    if (!editingModel.model.trim()) {
      setSheetNote('请先点击「获取模型」并选择一个模型后再测试')
      return
    }
    setBusy('test')
    setSheetNote('正在测试连接…')
    try {
      const res = await api<ModelTestResult>('/api/settings/models/test', {
        method: 'POST',
        body: JSON.stringify({
          protocol: editingModel.protocol,
          baseUrl: editingModel.baseUrl.trim(),
          apiKey: editingModel.apiKey?.trim() ? editingModel.apiKey.trim() : undefined,
          endpointId: editingModel.id,
          model: editingModel.model.trim(),
        }),
      })
      setSheetNote(res.ok ? `连接正常（${res.latencyMs}ms）：${res.reply ?? 'OK'}` : `测试失败：${res.error ?? '未知错误'}`)
    } catch (err) {
      setSheetNote(`测试失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(null)
    }
  }

  async function saveModelSheet(e: React.FormEvent) {
    e.preventDefault()
    if (!editingModel || busy) return
    if (!editingModel.baseUrl.trim()) {
      setSheetNote('请填写接口地址（Base URL）')
      return
    }
    if (!editingModel.model.trim()) {
      setSheetNote('请先点击「获取模型」并从下拉框中选择模型')
      return
    }
    setBusy('save-model')
    try {
      const exists = models.some((m) => m.keyId === editingModel.keyId)
      const normalized: DraftModel = {
        ...editingModel,
        name: editingModel.name.trim() || extractHost(editingModel.baseUrl),
      }
      const nextList = exists
        ? models.map((m) => (m.keyId === normalized.keyId ? normalized : m))
        : [...models, normalized]
      const next = await api<SettingsState>('/api/settings', {
        method: 'POST',
        body: JSON.stringify({
          models: toModelPayload(nextList),
          defaultModelId: makeDefaultInSheet && normalized.id ? normalized.id : defaultModelId,
        }),
      })
      // If newly created and marked default, set newly minted last model id as default
      if (!normalized.id && makeDefaultInSheet && next.models.length > 0) {
        const newest = next.models[next.models.length - 1]!
        const next2 = await api<SettingsState>('/api/settings', {
          method: 'POST',
          body: JSON.stringify({ defaultModelId: newest.id }),
        })
        syncFromState(next2)
      } else {
        syncFromState(next)
      }
      setEditingModel(null)
      notify('info', exists ? `已更新「${normalized.name}」` : `大脑已连接：「${normalized.name}」`)
    } catch (err) {
      setSheetNote(err instanceof Error ? err.message : '保存失败')
    } finally {
      setBusy(null)
    }
  }

  async function deleteModelInSheet() {
    if (!editingModel || busy) return
    setBusy('del-model')
    try {
      const nextList = models.filter((m) => m.keyId !== editingModel.keyId)
      const nextDefault = defaultModelId === editingModel.id ? null : defaultModelId
      const next = await api<SettingsState>('/api/settings', {
        method: 'POST',
        body: JSON.stringify({
          models: toModelPayload(nextList),
          defaultModelId: nextDefault,
        }),
      })
      syncFromState(next)
      setEditingModel(null)
      notify('info', `已移除「${editingModel.name || editingModel.model}」`)
    } catch (err) {
      setSheetNote(err instanceof Error ? err.message : '移除失败')
    } finally {
      setBusy(null)
    }
  }

  // ---------- 2. 预算与审批实时保存 ----------
  async function patchWorkspacePref(patch: { budgetPreset?: BudgetPreset; approval?: 'ask' | 'auto'; maxSteps?: number }) {
    if (busy) return
    setBusy('pref')
    try {
      const next = await api<SettingsState>('/api/settings', {
        method: 'POST',
        body: JSON.stringify(patch),
      })
      syncFromState(next)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '更新设置失败')
    } finally {
      setBusy(null)
    }
  }

  // ---------- 3. 外部连接与远程设备 ----------
  async function toggleExternalEnabled(item: DraftExternal) {
    if (busy) return
    const nextEnabled = !(item.enabled ?? true)
    const nextList = externalServers.map((s) => (s.keyId === item.keyId ? { ...s, enabled: nextEnabled } : s))
    setExternalServers(nextList)
    setBusy(`ext:${item.keyId}`)
    try {
      const next = await api<SettingsState>('/api/settings', {
        method: 'POST',
        body: JSON.stringify({ externalServers: toExternalPayload(nextList) }),
      })
      syncFromState(next)
      notify('info', nextEnabled ? `已启用「${item.name}」` : `已暂停「${item.name}」`)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '更新失败')
    } finally {
      setBusy(null)
    }
  }

  async function probeInSheet() {
    if (!editingExternal || busy || !editingExternal.url.trim()) return
    setBusy('probe')
    setSheetNote('正在探测 MCP 服务工具…')
    try {
      const res = await api<ExternalServerProbeResult>('/api/settings/external/probe', {
        method: 'POST',
        body: JSON.stringify({
          serverId: editingExternal.id,
          url: editingExternal.url.trim(),
          bearerToken: editingExternal.bearerToken?.trim() ? editingExternal.bearerToken.trim() : undefined,
        }),
      })
      if (res.ok) {
        setEditingExternal((prev) => (prev ? { ...prev, tools: res.tools, lastError: null } : prev))
        setSheetNote(`探测成功（${res.latencyMs}ms）：发现 ${res.tools.length} 个可用工具`)
      } else {
        setSheetNote(`探测失败：${res.error ?? '未响应'}`)
      }
    } catch (err) {
      setSheetNote(`探测失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(null)
    }
  }

  async function saveExternalSheet(e: React.FormEvent) {
    e.preventDefault()
    if (!editingExternal || busy) return
    if (!editingExternal.name.trim() || !editingExternal.url.trim()) {
      setSheetNote('请填写名称与服务地址（http:// 或 https://）')
      return
    }
    setBusy('save-ext')
    try {
      const exists = externalServers.some((s) => s.keyId === editingExternal.keyId)
      const nextList = exists
        ? externalServers.map((s) => (s.keyId === editingExternal.keyId ? editingExternal : s))
        : [...externalServers, editingExternal]
      const next = await api<SettingsState>('/api/settings', {
        method: 'POST',
        body: JSON.stringify({ externalServers: toExternalPayload(nextList) }),
      })
      syncFromState(next)
      setEditingExternal(null)
      notify('info', exists ? `已更新「${editingExternal.name}」` : `已接入「${editingExternal.name}」`)
    } catch (err) {
      setSheetNote(err instanceof Error ? err.message : '保存失败')
    } finally {
      setBusy(null)
    }
  }

  async function deleteExternalInSheet() {
    if (!editingExternal || busy) return
    setBusy('del-ext')
    try {
      const nextList = externalServers.filter((s) => s.keyId !== editingExternal.keyId)
      const next = await api<SettingsState>('/api/settings', {
        method: 'POST',
        body: JSON.stringify({ externalServers: toExternalPayload(nextList) }),
      })
      syncFromState(next)
      setEditingExternal(null)
      notify('info', `已移除「${editingExternal.name}」`)
    } catch (err) {
      setSheetNote(err instanceof Error ? err.message : '移除失败')
    } finally {
      setBusy(null)
    }
  }

  // ---------- 4. 移动端连接与访问口令 ----------
  async function toggleLan(nextLan: boolean) {
    if (busy || !state) return
    setBusy('lan')
    try {
      let generatedPass = ''
      if (nextLan && !state.accessTokenEnabled) {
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
      syncFromState(next)
      if (!nextLan) {
        setPairInfo(null)
        notify('info', '已切回仅本机访问')
      } else {
        notify('info', generatedPass ? '已开启局域网并自动生成安全口令' : '已开启局域网访问')
      }
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '切换局域网失败')
    } finally {
      setBusy(null)
    }
  }

  async function generatePairQr() {
    if (busy) return
    setBusy('pair')
    try {
      const hasRemote = Boolean(state?.publicUrl?.trim() || (state?.relay?.enabled && state?.relay?.connected))
      if (!hasRemote && !state?.lanEnabled) {
        await toggleLan(true)
      } else if (hasRemote && state && !state.accessTokenEnabled) {
        const bytes = new Uint8Array(6)
        crypto.getRandomValues(bytes)
        const generatedPass = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
        const next = await api<SettingsState>('/api/settings', {
          method: 'POST',
          body: JSON.stringify({ accessToken: generatedPass }),
        })
        syncFromState(next)
        notify('info', '已自动开启远程访问安全口令')
      }
      const res = await api<PairCodeResult>('/api/auth/pair-code', { method: 'POST' })
      setPairInfo(res)
      setPairIndex(0)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '生成配对二维码失败')
    } finally {
      setBusy(null)
    }
  }

  async function savePublicUrl(nextUrl: string) {
    if (busy || !state) return
    setBusy('remote')
    try {
      let generatedPass = ''
      if (nextUrl.trim() && !state.accessTokenEnabled) {
        const bytes = new Uint8Array(6)
        crypto.getRandomValues(bytes)
        generatedPass = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
      }
      const next = await api<SettingsState>('/api/settings', {
        method: 'POST',
        body: JSON.stringify({
          publicUrl: nextUrl.trim(),
          ...(generatedPass ? { accessToken: generatedPass } : {}),
        }),
      })
      syncFromState(next)
      setRemoteSheetMode(null)
      setPairInfo(null)
      notify(
        'info',
        nextUrl.trim()
          ? generatedPass
            ? '公网访问域名已保存，并自动启用了安全口令'
            : '公网访问域名已保存，可直接生成 5G 外网配对码'
          : '已清除公网访问域名',
      )
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '保存公网域名失败')
    } finally {
      setBusy(null)
    }
  }

  async function saveRelayConfig() {
    if (busy || !state) return
    setBusy('relay')
    try {
      let generatedPass = ''
      if (relayEnabledDraft && !state.accessTokenEnabled) {
        const bytes = new Uint8Array(6)
        crypto.getRandomValues(bytes)
        generatedPass = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
      }
      const next = await api<SettingsState>('/api/settings', {
        method: 'POST',
        body: JSON.stringify({
          relayServerUrl: relayUrlDraft.trim(),
          relayEnabled: relayEnabledDraft,
          ...(relayTokenDraft.trim() ? { relayAuthToken: relayTokenDraft.trim() } : {}),
          ...(generatedPass ? { accessToken: generatedPass } : {}),
        }),
      })
      syncFromState(next)
      setRemoteSheetMode(null)
      setRelayTokenDraft('')
      setPairInfo(null)
      // 稍后刷新一次读取握手完成后的固定子域名状态
      setTimeout(() => {
        void api<SettingsState>('/api/settings').then(syncFromState).catch(() => undefined)
      }, 900)
      notify('info', relayEnabledDraft ? '远程中继已开启，正在建立加密隧道…' : '远程中继设置已保存')
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '保存远程中继失败')
    } finally {
      setBusy(null)
    }
  }

  async function toggleRelayQuick(nextEnabled: boolean) {
    if (busy || !state) return
    if (nextEnabled && !state.relay?.relayServerUrl?.trim()) {
      setRelayUrlDraft('')
      setRelayTokenDraft('')
      setRelayEnabledDraft(true)
      setRemoteSheetMode('relay')
      return
    }
    setBusy('relay')
    try {
      let generatedPass = ''
      if (nextEnabled && !state.accessTokenEnabled) {
        const bytes = new Uint8Array(6)
        crypto.getRandomValues(bytes)
        generatedPass = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
      }
      const next = await api<SettingsState>('/api/settings', {
        method: 'POST',
        body: JSON.stringify({
          relayEnabled: nextEnabled,
          ...(generatedPass ? { accessToken: generatedPass } : {}),
        }),
      })
      syncFromState(next)
      setPairInfo(null)
      if (nextEnabled) {
        setTimeout(() => {
          void api<SettingsState>('/api/settings').then(syncFromState).catch(() => undefined)
        }, 900)
      }
      notify('info', nextEnabled ? '已开启 Telos Relay 远程中继' : '已关闭远程中继')
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '切换中继状态失败')
    } finally {
      setBusy(null)
    }
  }

  async function kickDevice(dev: ConnectedClientView) {
    if (busy) return
    setBusy(`kick:${dev.id}`)
    try {
      await api(`/api/devices/${encodeURIComponent(dev.id)}`, { method: 'DELETE' })
      notify('info', `已断开「${dev.name}」`)
      await loadDevices(true)
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '断开设备失败')
    } finally {
      setBusy(null)
    }
  }

  async function savePasscode(nextToken: string) {
    if (busy) return
    setBusy('passcode')
    try {
      const next = await api<SettingsState>('/api/settings', {
        method: 'POST',
        body: JSON.stringify({ accessToken: nextToken }),
      })
      syncFromState(next)
      setPasscodeDraft('')
      setPasscodeSheetOpen(false)
      notify('info', nextToken ? '访问口令已加密保存' : '已关闭口令保护')
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '更新口令失败')
    } finally {
      setBusy(null)
    }
  }

  return (
    <main className="main space-canvas is-subpage">
      <header className="navbar">
        <div className="navbar-lead">
          <button type="button" className="icon-btn" onClick={closeSettingsSub} aria-label="返回设置">
            <IconChevronLeft size={22} />
          </button>
        </div>
        <div className="navbar-main">
          <h1 className="navbar-title">{SUB_TITLE[subKey]}</h1>
        </div>
        {subKey === 'mobile' && (
          <div className="navbar-trail">
            <button
              type="button"
              className="icon-btn"
              onClick={() => void loadDevices(false)}
              disabled={loadingDevices}
              aria-label="刷新已连接设备"
              title="刷新已连接设备"
            >
              <IconRefresh size={19} className={loadingDevices ? 'spin' : ''} />
            </button>
          </div>
        )}
      </header>

      <div className="space-scroll">
        <div className="space-inner">
          {!state && subKey !== 'appearance' && (
            <>
              <div className="skeleton skeleton-card" />
              <div className="skeleton skeleton-card" />
            </>
          )}

          {/* ========== 1. 大脑与模型 ========== */}
          {state && subKey === 'models' && (
            <>
              <div className={`detail-hero list-top${state.ready ? '' : ' is-needs'}`}>
                <div className="detail-status">
                  {state.ready ? <IconCheckCircle size={20} /> : <IconAlert size={20} />}
                  <span>{state.ready ? `已连接 ${models.filter((m) => m.enabled !== false).length} 个可用模型` : '等待接入大脑'}</span>
                </div>
                <p className="detail-meta">
                  支持 OpenAI 兼容接口、Anthropic 兼容接口和本地 Ollama。密钥通过系统钥匙串加密保存在你自己的电脑上，只用来连接模型服务。
                </p>
              </div>

              <h3 className="section-label">
                <span>模型</span>
                <span className="section-count">{models.length}</span>
              </h3>

              <div className="od-group">
                {models.map((m) => {
                  const enabled = m.enabled !== false
                  const isDefault = Boolean(m.id && defaultModelId === m.id)
                  return (
                    <div key={m.keyId} className={`od-row row-static${enabled ? '' : ' row-off'}`}>
                      <button
                        type="button"
                        className="row-hit"
                        onClick={() => {
                          setEditingModel({ ...m })
                          setMakeDefaultInSheet(isDefault)
                          setSheetNote('')
                        }}
                      >
                        <span className={`status-ico ${enabled ? 'is-ok' : 'is-bad'}`}>
                          {enabled ? <IconCheckCircle size={20} /> : <IconMinusCircle size={20} />}
                        </span>
                        <span className="row-main">
                          <span className="row-title od-truncate">
                            {m.name || m.model}
                            {isDefault ? ' · 默认' : ''}
                          </span>
                          <span className="row-sub od-truncate">
                            {extractHost(m.baseUrl)} · {m.model || '待选模型'} · {TIER_LABEL[m.tier]}
                          </span>
                        </span>
                      </button>
                      <span className="row-trail">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={enabled}
                          aria-label={`${enabled ? '暂停' : '启用'} ${m.name}`}
                          className="od-switch"
                          disabled={busy !== null}
                          onClick={() => void toggleModelEnabled(m)}
                        >
                          <span className="switch-track">
                            <span className="switch-knob" />
                          </span>
                        </button>
                      </span>
                    </div>
                  )
                })}

                <button
                  type="button"
                  className="od-row row-button"
                  onClick={() => {
                    setEditingModel(createEmptyModel('openai'))
                    setMakeDefaultInSheet(models.length === 0)
                    setSheetNote('')
                  }}
                >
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
              </div>
            </>
          )}

          {/* ========== 2. 预算与审批 ========== */}
          {state && subKey === 'workspace' && (
            <>
              <h3 className="section-label list-top">
                <span>默认预算档位</span>
              </h3>
              <div className="od-group" role="radiogroup" aria-label="默认预算档位">
                {PRESETS.map((p) => {
                  const checked = state.budgetPreset === p.value
                  return (
                    <button
                      key={p.value}
                      type="button"
                      role="radio"
                      aria-checked={checked}
                      className="od-row row-button"
                      disabled={busy === 'pref'}
                      onClick={() => void patchWorkspacePref({ budgetPreset: p.value })}
                    >
                      <span className="row-main">
                        <span className="row-title">{p.label}</span>
                        <span className="row-sub">{p.sub}</span>
                      </span>
                      {checked && (
                        <span className="row-trail is-accent">
                          <IconCheck size={18} />
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>

              <h3 className="section-label">
                <span>先问你再做</span>
              </h3>
              <div className="od-group">
                <div className="od-row row-static">
                  <span className="row-main">
                    <span className="row-title">写文件与高影响操作前先问我</span>
                    <span className="row-sub">要新建或改动文件、执行高影响命令或超出预算时，先等你点「允许」</span>
                  </span>
                  <span className="row-trail">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={state.approval === 'ask'}
                      aria-label="写文件与高影响操作前先问我"
                      className="od-switch"
                      disabled={busy === 'pref'}
                      onClick={() => void patchWorkspacePref({ approval: state.approval === 'ask' ? 'auto' : 'ask' })}
                    >
                      <span className="switch-track">
                        <span className="switch-knob" />
                      </span>
                    </button>
                  </span>
                </div>
              </div>

              <h3 className="section-label">
                <span>单轮步数与范围</span>
              </h3>
              <div className="od-group kv">
                <div className="od-row row-static">
                  <span className="row-main">
                    <span className="row-title">单轮默认步数上限</span>
                    <span className="row-sub">超出上限前会自动停下向你汇报进展</span>
                  </span>
                  <span className="row-trail">
                    <div className="step-pills">
                      {Array.from(new Set([6, 12, 24, 36, state.maxSteps]))
                        .sort((a, b) => a - b)
                        .map((n) => (
                          <button
                            key={n}
                            type="button"
                            className={`od-chip${state.maxSteps === n ? ' is-on' : ''}`}
                            disabled={busy === 'pref'}
                            onClick={() => void patchWorkspacePref({ maxSteps: n })}
                          >
                            {n}
                          </button>
                        ))}
                    </div>
                  </span>
                </div>
                <div className="od-row row-static">
                  <span className="kv-label">工作区目录</span>
                  <span className="kv-value mono">{state.workspace}</span>
                </div>
              </div>
            </>
          )}

          {/* ========== 3. 外部服务与设备 ========== */}
          {state && subKey === 'external' && (
            <>
              <h3 className="section-label list-top">
                <span>内置浏览器</span>
              </h3>
              <div className="od-group">
                <div className="od-row row-static">
                  <span className={`status-ico ${state.browser?.available ? 'is-ok' : ''}`}>
                    <IconMonitor size={20} />
                  </span>
                  <span className="row-main">
                    <span className="row-title">
                      实时浏览器{state.browser?.available ? ' · 已就绪' : ' · 未检测到 Chrome / Edge'}
                    </span>
                    <span className="row-sub mono od-truncate">{state.browser?.path ?? '安装 Chrome 或 Edge 后自动启用'}</span>
                  </span>
                </div>
              </div>

              <h3 className="section-label">
                <span>连接与设备</span>
                <span className="section-count">{externalServers.length}</span>
              </h3>
              <div className="od-group">
                {externalServers.map((s) => {
                  const enabled = s.enabled !== false
                  const toolCount = s.tools?.length ?? 0
                  return (
                    <div key={s.keyId} className={`od-row row-static${enabled ? '' : ' row-off'}`}>
                      <button
                        type="button"
                        className="row-hit"
                        onClick={() => {
                          setEditingExternal({ ...s })
                          setSheetNote('')
                        }}
                      >
                        <span className="row-lead">
                          {s.kind === 'device' ? <IconMonitor size={20} /> : <IconPlug size={20} />}
                        </span>
                        <span className="row-main">
                          <span className="row-title od-truncate">{s.name || '未命名连接'}</span>
                          <span className="row-sub od-truncate">
                            {s.kind === 'device' ? '远程设备' : 'MCP'} · {extractHost(s.url)}
                            {toolCount > 0 ? ` · ${toolCount} 个工具` : ''}
                          </span>
                        </span>
                      </button>
                      <span className="row-trail">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={enabled}
                          aria-label={`${enabled ? '暂停' : '启用'} ${s.name}`}
                          className="od-switch"
                          disabled={busy !== null}
                          onClick={() => void toggleExternalEnabled(s)}
                        >
                          <span className="switch-track">
                            <span className="switch-knob" />
                          </span>
                        </button>
                      </span>
                    </div>
                  )
                })}

                <button
                  type="button"
                  className="od-row row-button"
                  onClick={() => {
                    setEditingExternal(createEmptyExternal('mcp'))
                    setSheetNote('')
                  }}
                >
                  <span className="row-lead is-accent">
                    <IconPlus size={20} />
                  </span>
                  <span className="row-main">
                    <span className="row-title">添加外部连接（MCP）</span>
                    <span className="row-sub">接入外部 Streamable HTTP 工具或数据服务</span>
                  </span>
                  <span className="row-trail">
                    <IconChevron size={16} />
                  </span>
                </button>

                <button
                  type="button"
                  className="od-row row-button"
                  onClick={() => {
                    setEditingExternal(createEmptyExternal('device'))
                    setSheetNote('')
                  }}
                >
                  <span className="row-lead is-accent">
                    <IconMonitor size={20} />
                  </span>
                  <span className="row-main">
                    <span className="row-title">添加远程设备</span>
                    <span className="row-sub">把任务派发到另一台电脑上执行</span>
                  </span>
                  <span className="row-trail">
                    <IconChevron size={16} />
                  </span>
                </button>
              </div>
            </>
          )}

          {/* ========== 4. 移动端连接 ========== */}
          {state && subKey === 'mobile' && (
            <>
              <div className={`mobile-scan-entry${isNativeTelosShell() ? ' is-force-show' : ''}`}>
                <h3 className="section-label list-top">
                  <span>本机扫码连接</span>
                </h3>
                <div className="od-group">
                  <div className="od-row row-static">
                    <span className="row-lead is-accent">
                      <IconCheckCircle size={20} />
                    </span>
                    <span className="row-main">
                      <span className="row-title">
                        当前通道：{nativeRoute ? nativeRoute.label : location.protocol === 'https:' ? '远程加密隧道' : `局域网直连 (${location.hostname})`}
                      </span>
                      <span className="row-sub">自动探测优先级：局域网 Wi-Fi → Tailscale → 公网隧道 → 远程中继</span>
                    </span>
                    {hasNativeTelosNavBridge() && (
                      <span className="row-trail">
                        <button
                          type="button"
                          className="chip-btn"
                          onClick={() => {
                            requestNativeReprobe()
                            notify('info', '正在按 局域网 → Tailscale → 公网隧道 → 远程中继 重新优选通道…')
                          }}
                        >
                          优选
                        </button>
                      </span>
                    )}
                  </div>

                  <button
                    type="button"
                    className="od-row row-button"
                    onClick={() => launchQrScanner(() => setScannerOpen(true))}
                  >
                    <span className="row-lead is-accent">
                      <IconQr size={20} />
                    </span>
                    <span className="row-main">
                      <span className="row-title">扫描电脑端配对二维码</span>
                      <span className="row-sub">对准电脑端「设置 → 移动端连接」的二维码一键配对或切换服务器</span>
                    </span>
                    <span className="row-trail">
                      <IconChevron size={16} />
                    </span>
                  </button>

                  {hasNativeTelosNavBridge() && (
                    <button
                      type="button"
                      className="od-row row-button"
                      onClick={requestNativeDisconnect}
                    >
                      <span className="row-lead">
                        <IconSmartphone size={20} />
                      </span>
                      <span className="row-main">
                        <span className="row-title">更换连接的电脑地址</span>
                        <span className="row-sub">返回客户端初始连接页，手动输入地址或扫码重连</span>
                      </span>
                      <span className="row-trail">
                        <IconChevron size={16} />
                      </span>
                    </button>
                  )}
                </div>

                <h3 className="section-label">
                  <span>当前所连电脑端配对设置</span>
                </h3>
              </div>

              <div className="od-group list-top">
                <div className="od-row row-static">
                  <span className="row-main">
                    <span className="row-title">开放局域网连接</span>
                    <span className="row-sub">
                      当前监听 {state.listenHost}:{state.listenPort} · 开启后同一 Wi-Fi 或 Tailscale 下的手机可直连
                    </span>
                  </span>
                  <span className="row-trail">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={state.lanEnabled}
                      aria-label="开放局域网连接"
                      className="od-switch"
                      disabled={busy === 'lan'}
                      onClick={() => void toggleLan(!state.lanEnabled)}
                    >
                      <span className="switch-track">
                        <span className="switch-knob" />
                      </span>
                    </button>
                  </span>
                </div>

                <button
                  type="button"
                  className="od-row row-button"
                  disabled={busy === 'pair' || busy === 'lan'}
                  onClick={() => void generatePairQr()}
                >
                  <span className="row-lead is-accent">
                    <IconQr size={20} />
                  </span>
                  <span className="row-main">
                    <span className="row-title">{pairInfo ? '刷新手机配对二维码' : '生成手机配对二维码'}</span>
                    <span className="row-sub">用手机相机或 Telos 客户端扫码即连，5 分钟内单次有效</span>
                  </span>
                  <span className="row-trail">
                    <IconChevron size={16} />
                  </span>
                </button>
              </div>

              {pairInfo && pairInfo.endpoints.length > 0 && (() => {
                const hasLan = pairInfo.routes?.some((r) => r.kind === 'lan')
                const hasTs = pairInfo.routes?.some((r) => r.kind === 'tailscale')
                const hasRemote = pairInfo.routes?.some((r) => r.kind === 'relay' || r.kind === 'public')
                const qrValue = pairIndex === 0
                  ? (pairInfo.universalPairUrl || pairInfo.endpoints[0]!.pairUrl)
                  : pairInfo.endpoints[Math.min(pairIndex - 1, pairInfo.endpoints.length - 1)]!.pairUrl
                return (
                  <div className="od-qr-card">
                    <div className="od-qr-frame">
                      <QrCode value={qrValue} size={188} />
                    </div>
                    <strong className="od-qr-title">全通道智能配对码（一码通用）</strong>
                    <p className="od-qr-sub">
                      扫码一次自动记住全部通道，手机端按 <strong>局域网 → Tailscale → 公网隧道 → 远程中继</strong> 自动探测与故障切换。
                    </p>
                    <div className="chip-row" style={{ justifyContent: 'center' }}>
                      <span className={`od-chip${hasLan ? ' is-on' : ''}`} style={{ cursor: 'default' }}>
                        {hasLan ? '● 1. 局域网就绪' : '○ 1. 局域网未开'}
                      </span>
                      <span className={`od-chip${hasTs ? ' is-on' : ''}`} style={{ cursor: 'default' }}>
                        {hasTs ? '● 2. Tailscale 就绪' : '○ 2. Tailscale 待开启'}
                      </span>
                      <span className={`od-chip${hasRemote ? ' is-on' : ''}`} style={{ cursor: 'default' }}>
                        {hasRemote ? '● 3. 隧道/中继就绪' : '○ 3. 隧道/中继未配置'}
                      </span>
                    </div>
                    <div className="od-qr-foot">
                      <span className="mono od-truncate">
                        已内嵌 {pairInfo.routes?.length ?? pairInfo.endpoints.length} 条自动回退路由
                      </span>
                      <button
                        type="button"
                        className="chip-btn"
                        onClick={() => {
                          void navigator.clipboard?.writeText(qrValue)
                          notify('info', '已复制全通道单次配对链接')
                        }}
                      >
                        <IconCopy size={13} /> 复制链接
                      </button>
                    </div>
                  </div>
                )
              })()}

              <h3 className="section-label">
                <span>跨网随身连接（非同一 Wi-Fi）</span>
              </h3>
              <div className="od-group">
                <button
                  type="button"
                  className="od-row row-button"
                  onClick={() => {
                    setPublicUrlDraft(state.publicUrl || '')
                    setRemoteSheetMode('public')
                  }}
                >
                  <span className={`row-lead${state.publicUrl ? ' is-accent' : ''}`}>
                    <IconPlug size={19} />
                  </span>
                  <span className="row-main">
                    <span className="row-title">公网隧道域名（Cloudflare / 反代）</span>
                    <span className="row-sub mono od-truncate">
                      {state.publicUrl ? state.publicUrl : '绑定自有 HTTPS 域名，手机 5G 免 VPN 秒连'}
                    </span>
                  </span>
                  <span className="row-trail">
                    <span className="row-value">{state.publicUrl ? '已启用' : '设置'}</span>
                    <IconChevron size={16} />
                  </span>
                </button>

                <div className="od-row row-static">
                  <button
                    type="button"
                    className="row-hit"
                    onClick={() => {
                      setRelayUrlDraft(state.relay?.relayServerUrl || '')
                      setRelayTokenDraft('')
                      setRelayEnabledDraft(Boolean(state.relay?.enabled))
                      setRemoteSheetMode('relay')
                    }}
                  >
                    <span className={`row-lead${state.relay?.connected ? ' is-accent' : ''}`}>
                      <IconSmartphone size={19} />
                    </span>
                    <span className="row-main">
                      <span className="row-title">
                        Telos Relay 远程中继
                        {state.relay?.connected ? ' · 已连接' : state.relay?.enabled ? ' · 重连中' : ''}
                      </span>
                      <span className="row-sub mono od-truncate">
                        {state.relay?.publicRelayUrl
                          ? state.relay.publicRelayUrl
                          : state.relay?.lastError
                            ? state.relay.lastError
                            : state.relay?.relayServerUrl
                              ? state.relay.relayServerUrl
                              : '无需公网 IP 与域名，通过中继服务器自动穿透内网'}
                      </span>
                    </span>
                  </button>
                  <span className="row-trail">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={Boolean(state.relay?.enabled)}
                      aria-label="Telos Relay 远程中继"
                      className="od-switch"
                      disabled={busy === 'relay'}
                      onClick={() => void toggleRelayQuick(!state.relay?.enabled)}
                    >
                      <span className="switch-track">
                        <span className="switch-knob" />
                      </span>
                    </button>
                  </span>
                </div>
              </div>

              <h3 className="section-label">
                <span>已连接设备</span>
                <span className="section-count">{devices.length}</span>
              </h3>
              <div className="od-group">
                {devices.length === 0 ? (
                  <div className="od-row row-static">
                    <span className="row-lead">
                      <IconSmartphone size={20} />
                    </span>
                    <span className="row-main">
                      <span className="row-title">还没有活跃设备</span>
                      <span className="row-sub">手机扫码连接后会自动显示在这里</span>
                    </span>
                  </div>
                ) : (
                  devices.map((dev) => (
                    <div key={dev.id} className="od-row row-static">
                      <span className={`status-ico ${dev.online ? 'is-ok' : ''}`}>
                        {dev.kind === 'mobile' ? <IconSmartphone size={20} /> : <IconMonitor size={20} />}
                      </span>
                      <span className="row-main">
                        <span className="row-title od-truncate">
                          {dev.name}
                          {dev.isCurrent ? ' · 当前设备' : ''}
                        </span>
                        <span className="row-sub od-truncate">
                          {dev.online ? '在线' : '近期访问'} · {dev.ip} · {formatAgo(dev.lastSeenAt)}
                        </span>
                      </span>
                      {!dev.isCurrent && (
                        <span className="row-trail">
                          <button
                            type="button"
                            className="chip-btn is-danger-text"
                            disabled={busy !== null}
                            onClick={() => void kickDevice(dev)}
                          >
                            断开
                          </button>
                        </span>
                      )}
                    </div>
                  ))
                )}
              </div>

              <h3 className="section-label">
                <span>访问口令保护</span>
              </h3>
              <div className="od-group">
                <button
                  type="button"
                  className="od-row row-button"
                  onClick={() => {
                    setPasscodeDraft('')
                    setPasscodeSheetOpen(true)
                  }}
                >
                  <span className="row-lead">
                    <IconLock size={19} />
                  </span>
                  <span className="row-main">
                    <span className="row-title">访问口令</span>
                    <span className="row-sub od-truncate">
                      {state.accessTokenEnabled
                        ? '本机桌面端自动免密 · 远程与局域网设备需扫码或口令'
                        : VAULT_LABELS[state.vaultBackend]}
                    </span>
                  </span>
                  <span className="row-trail">
                    <span className="row-value">{state.accessTokenEnabled ? '远程已开启' : '未设置'}</span>
                    <IconChevron size={16} />
                  </span>
                </button>
                {state.accessTokenEnabled && authRequired && (
                  <button
                    type="button"
                    className="od-row row-button"
                    onClick={() => {
                      void api('/api/auth/logout', { method: 'POST' }).then(() => {
                        useStore.getState().setAuth('locked', true)
                      })
                    }}
                  >
                    <span className="row-main">
                      <span className="row-title is-danger-text">立即锁定当前窗口</span>
                      <span className="row-sub">退出当前会话，重新输入口令后才能访问</span>
                    </span>
                  </button>
                )}
              </div>
            </>
          )}

          {/* ========== 5. 外观 ========== */}
          {subKey === 'appearance' && (
            <div className="od-group list-top" role="radiogroup" aria-label="外观">
              {(
                [
                  ['light', '浅色', '纯净清爽的 Apple 白瓷浅灰界面'],
                  ['dark', '深色', '纯黑高对比的 OLED 护眼深色界面'],
                  ['auto', '跟随系统', '随这台设备的系统外观自动切换'],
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
          )}

          {/* ========== 6. 关于 ========== */}
          {state && subKey === 'about' && (
            <>
              <div className="od-group kv list-top">
                <div className="od-row row-static">
                  <span className="kv-label">产品</span>
                  <span className="kv-value">Telos · 自托管的个人智能体</span>
                </div>
                <div className="od-row row-static">
                  <span className="kv-label">版本</span>
                  <span className="kv-value mono">{state.version}</span>
                </div>
                <div className="od-row row-static">
                  <span className="kv-label">数据存储</span>
                  <span className="kv-value">全部存放在你自己的电脑上</span>
                </div>
                <div className="od-row row-static">
                  <span className="kv-label">数据目录</span>
                  <span className="kv-value mono">{state.home}</span>
                </div>
                <div className="od-row row-static">
                  <span className="kv-label">工作区</span>
                  <span className="kv-value mono">{state.workspace}</span>
                </div>
                <div className="od-row row-static">
                  <span className="kv-label">密钥保护</span>
                  <span className="kv-value">{VAULT_LABELS[state.vaultBackend]}</span>
                </div>
              </div>

              <div className="od-group" style={{ marginTop: 16 }}>
                <a
                  className="od-row row-button"
                  href="https://github.com/catnuko/Telos"
                  target="_blank"
                  rel="noreferrer"
                  style={{ textDecoration: 'none' }}
                >
                  <span className="row-lead">
                    <IconInfo size={20} />
                  </span>
                  <span className="row-main">
                    <span className="row-title">开源项目主页</span>
                    <span className="row-sub mono">github.com/catnuko/Telos</span>
                  </span>
                  <span className="row-trail">
                    <IconChevron size={16} />
                  </span>
                </a>
              </div>
            </>
          )}
        </div>
      </div>

      {/* ========== Sheet 1: 连接大脑 / 编辑模型（严格对齐 Open Design openModelForm） ========== */}
      {editingModel && (
        <div className="od-sheet-mask" onClick={() => busy === null && setEditingModel(null)}>
          <section className="od-sheet-card" onClick={(e) => e.stopPropagation()} aria-label="模型配置">
            <div className="sheet-grip" aria-hidden="true" />
            <div className="od-sheet-head">
              <h2 className="od-sheet-title">{editingModel.id ? editingModel.name || '编辑模型' : '连接大脑'}</h2>
              <button
                type="button"
                className="icon-btn"
                disabled={busy !== null}
                onClick={() => setEditingModel(null)}
                aria-label="关闭"
              >
                <IconX size={20} />
              </button>
            </div>

            <form className="od-sheet-form" onSubmit={(e) => void saveModelSheet(e)}>
              <div className="od-sheet-body form-stack">
                {!editingModel.id && (
                  <div className="field">
                    <span className="field-label">常用预设</span>
                    <div className="chip-row">
                      {QUICK_TEMPLATES.map((tpl) => (
                        <button
                          key={tpl.label}
                          type="button"
                          className={`od-chip${editingModel.name === tpl.name ? ' is-on' : ''}`}
                          onClick={() =>
                            setEditingModel((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    uiKind: tpl.kind,
                                    protocol: tpl.protocol,
                                    name: tpl.name,
                                    baseUrl: tpl.baseUrl,
                                    model: tpl.model,
                                    tier: tpl.tier,
                                    availableModels: tpl.presetModels,
                                  }
                                : prev,
                            )
                          }
                        >
                          {tpl.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <label className="field">
                  <span className="field-label">接口类型</span>
                  <select
                    className="input-text"
                    value={editingModel.uiKind}
                    onChange={(e) => {
                      const nextKind = e.target.value as 'openai' | 'anthropic' | 'ollama'
                      setEditingModel((prev) => {
                        if (!prev) return prev
                        if (nextKind === 'anthropic') {
                          return {
                            ...prev,
                            uiKind: 'anthropic',
                            protocol: 'anthropic',
                            name: prev.name || 'Claude',
                            baseUrl: prev.baseUrl.includes('openai') || prev.baseUrl.includes('11434') ? 'https://api.anthropic.com' : prev.baseUrl,
                          }
                        }
                        if (nextKind === 'ollama') {
                          return {
                            ...prev,
                            uiKind: 'ollama',
                            protocol: 'openai',
                            name: prev.name || '本地 Ollama',
                            baseUrl: 'http://localhost:11434/v1',
                          }
                        }
                        return {
                          ...prev,
                          uiKind: 'openai',
                          protocol: 'openai',
                          baseUrl: prev.baseUrl.includes('anthropic') || prev.baseUrl.includes('11434') ? 'https://api.openai.com/v1' : prev.baseUrl,
                        }
                      })
                    }}
                  >
                    <option value="openai">OpenAI 兼容接口</option>
                    <option value="anthropic">Anthropic 兼容接口</option>
                    <option value="ollama">本地 Ollama（免密）</option>
                  </select>
                </label>

                <label className="field">
                  <span className="field-label">名称</span>
                  <input
                    className="input-text"
                    value={editingModel.name}
                    onChange={(e) => setEditingModel({ ...editingModel, name: e.target.value })}
                    placeholder="例如：DeepSeek"
                    autoComplete="off"
                  />
                </label>

                <label className="field">
                  <span className="field-label">接口地址</span>
                  <input
                    className="input-text mono"
                    value={editingModel.baseUrl}
                    onChange={(e) => setEditingModel({ ...editingModel, baseUrl: e.target.value })}
                    placeholder="https://api.example.com/v1"
                    spellCheck={false}
                    autoComplete="off"
                  />
                </label>

                {editingModel.uiKind !== 'ollama' && (
                  <label className="field">
                    <span className="field-label">API 密钥</span>
                    <input
                      className="input-text mono"
                      type="password"
                      value={editingModel.apiKey ?? ''}
                      onChange={(e) => setEditingModel({ ...editingModel, apiKey: e.target.value })}
                      placeholder={editingModel.hasSavedKey ? `已保存（${editingModel.apiKeyMask}），留空保持不变` : '粘贴服务商给的密钥'}
                      autoComplete="off"
                    />
                  </label>
                )}

                <div className="field">
                  <span className="field-label">选择模型</span>
                  <div className="model-discover-row">
                    <select
                      className="input-text mono"
                      aria-label="选择模型"
                      value={editingModel.model}
                      onChange={(e) => setEditingModel({ ...editingModel, model: e.target.value })}
                    >
                      {!editingModel.model && <option value="">请先点击右侧「获取模型」</option>}
                      {editingModel.model &&
                        !(editingModel.availableModels ?? []).some((m) => m.id === editingModel.model) && (
                          <option value={editingModel.model}>{editingModel.model}</option>
                        )}
                      {(editingModel.availableModels ?? []).map((opt) => (
                        <option key={`${opt.source ?? 'gw'}-${opt.id}`} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="btn-secondary is-sm"
                      disabled={busy !== null || !editingModel.baseUrl.trim()}
                      onClick={() => void discoverInSheet()}
                    >
                      {busy === 'discover' ? '获取中…' : '获取模型'}
                    </button>
                  </div>
                </div>

                <div className="field">
                  <span className="field-label">用于</span>
                  <div className="chip-row">
                    {TIER_CHIPS.map((t) => (
                      <button
                        key={t.value}
                        type="button"
                        className={`od-chip${editingModel.tier === t.value ? ' is-on' : ''}`}
                        onClick={() => setEditingModel({ ...editingModel, tier: t.value })}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                  <p className="field-help">快档做日常小事，均衡档负责主力任务，强力推理档处理复杂拆解。</p>
                </div>

                <div className="od-group">
                  <div className="od-row row-static">
                    <span className="row-main">
                      <span className="row-title">设为主控默认模型</span>
                      <span className="row-sub">主聊天与任务拆解优先使用这个模型</span>
                    </span>
                    <span className="row-trail">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={makeDefaultInSheet}
                        aria-label="设为主控默认模型"
                        className="od-switch"
                        onClick={() => setMakeDefaultInSheet((v) => !v)}
                      >
                        <span className="switch-track">
                          <span className="switch-knob" />
                        </span>
                      </button>
                    </span>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <button
                    type="button"
                    className="chip-btn"
                    disabled={busy !== null || !editingModel.model.trim()}
                    onClick={() => void testInSheet()}
                  >
                    {busy === 'test' ? '测试中…' : '测试连接'}
                  </button>
                  {editingModel.id && (
                    <button
                      type="button"
                      className="chip-btn is-danger-text"
                      disabled={busy !== null}
                      onClick={() => void deleteModelInSheet()}
                    >
                      <IconTrash size={14} /> 移除模型
                    </button>
                  )}
                </div>

                {sheetNote && <p className="sheet-feedback">{sheetNote}</p>}
              </div>

              <div className="od-sheet-foot cols-2">
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy !== null}
                  onClick={() => setEditingModel(null)}
                >
                  取消
                </button>
                <button type="submit" className="btn-primary" disabled={busy !== null}>
                  {busy === 'save-model' ? '保存中…' : editingModel.id ? '保存修改' : '连接'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {/* ========== Sheet 2: 添加/编辑外部连接或远程设备 ========== */}
      {editingExternal && (
        <div className="od-sheet-mask" onClick={() => busy === null && setEditingExternal(null)}>
          <section className="od-sheet-card" onClick={(e) => e.stopPropagation()} aria-label="外部连接配置">
            <div className="sheet-grip" aria-hidden="true" />
            <div className="od-sheet-head">
              <h2 className="od-sheet-title">
                {editingExternal.id
                  ? editingExternal.name || '编辑连接'
                  : editingExternal.kind === 'device'
                    ? '添加远程设备'
                    : '添加外部连接'}
              </h2>
              <button
                type="button"
                className="icon-btn"
                disabled={busy !== null}
                onClick={() => setEditingExternal(null)}
                aria-label="关闭"
              >
                <IconX size={20} />
              </button>
            </div>

            <form className="od-sheet-form" onSubmit={(e) => void saveExternalSheet(e)}>
              <div className="od-sheet-body form-stack">
                <label className="field">
                  <span className="field-label">{editingExternal.kind === 'device' ? '设备名称' : '名称'}</span>
                  <input
                    className="input-text"
                    value={editingExternal.name}
                    onChange={(e) => setEditingExternal({ ...editingExternal, name: e.target.value })}
                    placeholder={editingExternal.kind === 'device' ? '例如：书房台式机' : '例如：本地文件 MCP'}
                    autoComplete="off"
                  />
                </label>

                <label className="field">
                  <span className="field-label">服务地址（Streamable HTTP MCP）</span>
                  <input
                    className="input-text mono"
                    value={editingExternal.url}
                    onChange={(e) => setEditingExternal({ ...editingExternal, url: e.target.value })}
                    placeholder="https://example.com/mcp"
                    spellCheck={false}
                    autoComplete="off"
                  />
                </label>

                <label className="field">
                  <span className="field-label">Bearer Token（可选）</span>
                  <input
                    className="input-text mono"
                    type="password"
                    value={editingExternal.bearerToken ?? ''}
                    onChange={(e) => setEditingExternal({ ...editingExternal, bearerToken: e.target.value })}
                    placeholder={editingExternal.hasSavedToken ? `已保存（${editingExternal.tokenMask}），留空保持不变` : '免鉴权可留空'}
                    autoComplete="off"
                  />
                </label>

                <label className="field">
                  <span className="field-label">用途说明</span>
                  <input
                    className="input-text"
                    value={editingExternal.description}
                    onChange={(e) => setEditingExternal({ ...editingExternal, description: e.target.value })}
                    placeholder="供主控调度时了解这台设备或服务擅长什么"
                  />
                </label>

                <div className="od-group">
                  <div className="od-row row-static">
                    <span className="row-main">
                      <span className="row-title">调用前先问我</span>
                      <span className="row-sub">开启后每次调用该外部能力前先等你确认</span>
                    </span>
                    <span className="row-trail">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={editingExternal.needsApproval !== false}
                        aria-label="调用前先问我"
                        className="od-switch"
                        onClick={() =>
                          setEditingExternal({
                            ...editingExternal,
                            needsApproval: !(editingExternal.needsApproval ?? true),
                          })
                        }
                      >
                        <span className="switch-track">
                          <span className="switch-knob" />
                        </span>
                      </button>
                    </span>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <button
                    type="button"
                    className="chip-btn"
                    disabled={busy !== null || !editingExternal.url.trim()}
                    onClick={() => void probeInSheet()}
                  >
                    {busy === 'probe' ? '探测中…' : '探测可用工具'}
                  </button>
                  {editingExternal.id && (
                    <button
                      type="button"
                      className="chip-btn is-danger-text"
                      disabled={busy !== null}
                      onClick={() => void deleteExternalInSheet()}
                    >
                      <IconTrash size={14} /> 移除连接
                    </button>
                  )}
                </div>

                {sheetNote && <p className="sheet-feedback">{sheetNote}</p>}
              </div>

              <div className="od-sheet-foot cols-2">
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy !== null}
                  onClick={() => setEditingExternal(null)}
                >
                  取消
                </button>
                <button type="submit" className="btn-primary" disabled={busy !== null}>
                  {busy === 'save-ext' ? '保存中…' : '保存'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {/* ========== Sheet 3: 访问口令设置 ========== */}
      <QrScannerSheet open={scannerOpen} onClose={() => setScannerOpen(false)} />

      {passcodeSheetOpen && state && (
        <div className="od-sheet-mask" onClick={() => busy === null && setPasscodeSheetOpen(false)}>
          <section className="od-sheet-card" onClick={(e) => e.stopPropagation()} aria-label="访问口令保护">
            <div className="sheet-grip" aria-hidden="true" />
            <div className="od-sheet-head">
              <h2 className="od-sheet-title">访问口令保护</h2>
              <button
                type="button"
                className="icon-btn"
                disabled={busy !== null}
                onClick={() => setPasscodeSheetOpen(false)}
                aria-label="关闭"
              >
                <IconX size={20} />
              </button>
            </div>

            <form
              className="od-sheet-form"
              onSubmit={(e) => {
                e.preventDefault()
                if (passcodeDraft.trim()) void savePasscode(passcodeDraft.trim())
              }}
            >
              <div className="od-sheet-body form-stack">
                <label className="field">
                  <span className="field-label">{state.accessTokenEnabled ? '更换访问口令' : '设置访问口令'}</span>
                  <input
                    className="input-text mono"
                    type="password"
                    value={passcodeDraft}
                    onChange={(e) => setPasscodeDraft(e.target.value)}
                    placeholder={state.accessTokenEnabled ? `当前已开启（${state.accessTokenMask}），输入新口令覆盖` : '输入自定义口令'}
                    autoFocus
                  />
                  <p className="field-help">口令经 {VAULT_LABELS[state.vaultBackend]} 加密保存，不写入明文配置文件。</p>
                </label>

                {state.accessTokenEnabled && (
                  <button
                    type="button"
                    className="btn-danger"
                    disabled={busy !== null}
                    onClick={() => void savePasscode('')}
                  >
                    关闭口令保护
                  </button>
                )}
              </div>

              <div className="od-sheet-foot cols-2">
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy !== null}
                  onClick={() => setPasscodeSheetOpen(false)}
                >
                  取消
                </button>
                <button type="submit" className="btn-primary" disabled={busy !== null || !passcodeDraft.trim()}>
                  {busy === 'passcode' ? '保存中…' : '保存口令'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {/* ========== Sheet 4: 跨网公网域名 / Telos Relay 中继配置 ========== */}
      {remoteSheetMode && state && (
        <div className="od-sheet-mask" onClick={() => busy === null && setRemoteSheetMode(null)}>
          <section
            className="od-sheet-card"
            onClick={(e) => e.stopPropagation()}
            aria-label={remoteSheetMode === 'public' ? '公网隧道域名' : 'Telos Relay 远程中继'}
          >
            <div className="sheet-grip" aria-hidden="true" />
            <div className="od-sheet-head">
              <h2 className="od-sheet-title">
                {remoteSheetMode === 'public' ? '公网隧道域名' : 'Telos Relay 远程中继'}
              </h2>
              <button
                type="button"
                className="icon-btn"
                disabled={busy !== null}
                onClick={() => setRemoteSheetMode(null)}
                aria-label="关闭"
              >
                <IconX size={20} />
              </button>
            </div>

            {remoteSheetMode === 'public' ? (
              <form
                className="od-sheet-form"
                onSubmit={(e) => {
                  e.preventDefault()
                  void savePublicUrl(publicUrlDraft)
                }}
              >
                <div className="od-sheet-body form-stack">
                  <label className="field">
                    <span className="field-label">HTTPS 公网访问地址</span>
                    <input
                      className="input-text mono"
                      value={publicUrlDraft}
                      onChange={(e) => setPublicUrlDraft(e.target.value)}
                      placeholder="https://telos-home.example.com"
                      spellCheck={false}
                      autoComplete="off"
                      autoFocus
                    />
                    <p className="field-help">
                      填入 Cloudflare Named Tunnel 或 Caddy 反代到本机 {state.listenPort} 端口的 HTTPS 域名。保存后直接点击「生成手机配对二维码」，iPhone 在外面 5G 网络下也能扫码秒连，且无需开启局域网 0.0.0.0 监听。
                    </p>
                  </label>

                  {state.publicUrl && (
                    <button
                      type="button"
                      className="btn-danger"
                      disabled={busy !== null}
                      onClick={() => void savePublicUrl('')}
                    >
                      清除公网域名
                    </button>
                  )}
                </div>

                <div className="od-sheet-foot cols-2">
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={busy !== null}
                    onClick={() => setRemoteSheetMode(null)}
                  >
                    取消
                  </button>
                  <button type="submit" className="btn-primary" disabled={busy !== null}>
                    {busy === 'remote' ? '保存中…' : '保存域名'}
                  </button>
                </div>
              </form>
            ) : (
              <form
                className="od-sheet-form"
                onSubmit={(e) => {
                  e.preventDefault()
                  void saveRelayConfig()
                }}
              >
                <div className="od-sheet-body form-stack">
                  <label className="field">
                    <span className="field-label">中继服务器地址（Relay Server URL）</span>
                    <input
                      className="input-text mono"
                      value={relayUrlDraft}
                      onChange={(e) => setRelayUrlDraft(e.target.value)}
                      placeholder="https://relay.129-225-153-216.sslip.io"
                      spellCheck={false}
                      autoComplete="off"
                      autoFocus
                    />
                    <p className="field-help">
                      默认内置中继（https://relay.129-225-153-216.sslip.io，留空自动恢复默认）。凭本机 Ed25519 密钥指纹绑定固定子域名
                      {state.relay?.nodeId ? `（本机节点 ID：${state.relay.nodeId}）` : ''}。
                    </p>
                  </label>

                  <label className="field">
                    <span className="field-label">私有中继鉴权口令（可选）</span>
                    <input
                      className="input-text mono"
                      type="password"
                      value={relayTokenDraft}
                      onChange={(e) => setRelayTokenDraft(e.target.value)}
                      placeholder={state.relay?.hasAuthToken ? '已保存加密口令，留空保持不变' : '若中继服务端设置了 TELOS_RELAY_AUTH_TOKEN 请填写'}
                      autoComplete="off"
                    />
                  </label>

                  <div className="od-group">
                    <div className="od-row row-static">
                      <span className="row-main">
                        <span className="row-title">启用远程中继隧道</span>
                        <span className="row-sub">开启后自动连接中继并在二维码中生成外网地址</span>
                      </span>
                      <span className="row-trail">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={relayEnabledDraft}
                          aria-label="启用远程中继隧道"
                          className="od-switch"
                          onClick={() => setRelayEnabledDraft((v) => !v)}
                        >
                          <span className="switch-track">
                            <span className="switch-knob" />
                          </span>
                        </button>
                      </span>
                    </div>
                  </div>
                </div>

                <div className="od-sheet-foot cols-2">
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={busy !== null}
                    onClick={() => setRemoteSheetMode(null)}
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    className="btn-primary"
                    disabled={busy !== null}
                  >
                    {busy === 'relay' ? '保存中…' : '保存并应用'}
                  </button>
                </div>
              </form>
            )}
          </section>
        </div>
      )}
    </main>
  )
}
