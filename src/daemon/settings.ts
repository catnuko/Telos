import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type {
  BudgetPreset,
  CostTier,
  DiscoveredModelOption,
  ExternalServerConfig,
  ExternalServerInput,
  ExternalServerProbeResult,
  ExternalServerView,
  ModelEndpointConfig,
  ModelEndpointInput,
  ModelEndpointView,
  ModelProtocol,
  ModelTier,
  SettingsPatch,
  SettingsState,
} from '../shared/protocol'
import { detectBrowser } from './browser'
import { asBudgetPreset, config, dataFile, DEFAULT_RELAY_SERVER_URL, LOOPBACK_HOST } from './config'
import { discoverLanEndpoints } from './network'
import { normalizeRelayWsUrl, relayTunnel } from './tunnel'
import { sealSecret, unsealSecret, vaultBackendInfo } from './vault'

export interface PersistedSettings {
  models: ModelEndpointConfig[]
  defaultModelId: string | null
  externalServers: ExternalServerConfig[]
  budgetPreset: BudgetPreset
  approval: 'ask' | 'auto'
  maxSteps: number
  accessToken?: string
  lanEnabled?: boolean
  publicUrl?: string
  relayEnabled?: boolean
  relayServerUrl?: string
  relayAuthToken?: string
}

export type { SettingsPatch, SettingsState }

const PROTOCOLS: ModelProtocol[] = ['openai', 'anthropic']
const TIERS: ModelTier[] = ['fast', 'balanced', 'strong']
const COST_TIERS: CostTier[] = ['free', 'low', 'medium', 'high']

const FILE = (): string => dataFile('settings.json')

export function maskSecret(key: string): string {
  const trimmed = key.trim()
  if (!trimmed) return ''
  if (trimmed.length <= 8) return '••••'
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`
}

export function tierToCost(tier: ModelTier): CostTier {
  if (tier === 'fast') return 'low'
  if (tier === 'balanced') return 'medium'
  return 'high'
}

function sanitizeAvailableModels(raw: unknown): DiscoveredModelOption[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: DiscoveredModelOption[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const id = typeof rec.id === 'string' ? rec.id.trim() : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    const source = rec.source === 'mcp' ? 'mcp' : 'gateway'
    const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : id
    const provider = typeof rec.provider === 'string' && rec.provider.trim() ? rec.provider.trim() : undefined
    out.push({ id, label, source, ...(provider ? { provider } : {}) })
  }
  return out
}

export function toModelView(item: ModelEndpointConfig): ModelEndpointView {
  return {
    id: item.id,
    name: item.name,
    protocol: item.protocol,
    baseUrl: item.baseUrl,
    apiKeyMask: maskSecret(item.apiKey),
    hasApiKey: item.apiKey.trim().length > 0,
    model: item.model,
    tier: item.tier,
    enabled: item.enabled,
    availableModels: item.availableModels ?? [],
  }
}

export function toExternalView(item: ExternalServerConfig): ExternalServerView {
  return {
    id: item.id,
    kind: item.kind,
    name: item.name,
    description: item.description,
    url: item.url,
    tokenMask: maskSecret(item.bearerToken),
    hasToken: item.bearerToken.trim().length > 0,
    costTier: item.costTier,
    needsApproval: item.needsApproval,
    enabled: item.enabled,
    tools: item.tools ?? [],
    lastProbedAt: item.lastProbedAt ?? null,
    lastError: item.lastError ?? null,
  }
}

function validateHttpUrl(raw: string, label: string): string {
  const trimmed = raw?.trim()
  if (!trimmed) throw new Error(`${label}不能为空`)
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`非法${label}：${trimmed}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${label}仅支持 http / https：${trimmed}`)
  }
  return trimmed.replace(/\/+$/, '')
}

function validatePublicOriginUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const withScheme = trimmed.includes('://') ? trimmed : `https://${trimmed}`
  let parsed: URL
  try {
    parsed = new URL(withScheme)
  } catch {
    throw new Error(`非法公网访问地址：${trimmed}`)
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`公网访问地址仅支持 https（或本机测试 http）：${trimmed}`)
  }
  return parsed.origin
}

function normalizeEndpoint(
  input: ModelEndpointInput,
  existingById: Map<string, ModelEndpointConfig>,
): ModelEndpointConfig {
  const protocol = PROTOCOLS.includes(input.protocol) ? input.protocol : null
  if (!protocol) throw new Error(`不支持的接口协议：${String(input.protocol)}`)
  const baseUrl = validateHttpUrl(input.baseUrl, '接口地址（baseUrl）')
  const model = input.model?.trim()
  if (!model) throw new Error('模型名称不能为空')
  const tier = TIERS.includes(input.tier) ? input.tier : 'balanced'
  const id = input.id?.trim() || `mdl-${randomUUID().slice(0, 8)}`
  const prev = existingById.get(id)
  const apiKey = input.apiKey !== undefined ? input.apiKey.trim() : (prev?.apiKey ?? '')
  const availableModels =
    input.availableModels !== undefined
      ? sanitizeAvailableModels(input.availableModels)
      : prev && prev.baseUrl === baseUrl && prev.protocol === protocol
        ? (prev.availableModels ?? [])
        : []
  return {
    id,
    name: input.name?.trim() || model,
    protocol,
    baseUrl,
    apiKey,
    model,
    tier,
    enabled: input.enabled ?? true,
    availableModels,
  }
}

function normalizeExternalServer(
  input: ExternalServerInput,
  existingById: Map<string, ExternalServerConfig>,
): ExternalServerConfig {
  const kind = input.kind === 'device' ? 'device' : 'mcp'
  const url = validateHttpUrl(input.url, 'MCP 服务地址（url）')
  const name = input.name?.trim()
  if (!name) throw new Error('外部服务 / 设备名称不能为空')
  const id = input.id?.trim() || `${kind === 'device' ? 'dev' : 'mcp'}-${randomUUID().slice(0, 8)}`
  const prev = existingById.get(id)
  const bearerToken = input.bearerToken !== undefined ? input.bearerToken.trim() : (prev?.bearerToken ?? '')
  const costTier = input.costTier && COST_TIERS.includes(input.costTier) ? input.costTier : 'low'
  return {
    id,
    kind,
    name,
    description: input.description?.trim() || `${kind === 'device' ? '远程设备' : '外部 MCP 服务'}（${url}）`,
    url,
    bearerToken,
    costTier,
    needsApproval: input.needsApproval ?? true,
    enabled: input.enabled ?? true,
    tools: prev?.tools ?? [],
    lastProbedAt: prev?.lastProbedAt ?? null,
    lastError: prev?.lastError ?? null,
  }
}

function snapshot(): PersistedSettings {
  return {
    models: config.models.map((m) => ({
      ...m,
      apiKey: sealSecret(m.apiKey),
    })),
    defaultModelId: config.defaultModelId,
    externalServers: config.externalServers.map((s) => ({
      ...s,
      bearerToken: sealSecret(s.bearerToken),
    })),
    budgetPreset: config.budgetPreset,
    approval: config.approval,
    maxSteps: config.maxSteps,
    accessToken: sealSecret(config.accessToken),
    lanEnabled: config.lanEnabled,
    publicUrl: config.publicUrl,
    relayEnabled: config.relayEnabled,
    relayServerUrl: config.relayServerUrl,
    relayAuthToken: sealSecret(config.relayAuthToken),
  }
}

function persist(): void {
  const target = FILE()
  const tmp = `${target}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(snapshot(), null, 2), { encoding: 'utf8', mode: 0o600 })
  renameSync(tmp, target)
}

export function loadSettings(): void {
  const file = FILE()
  if (!existsSync(file)) return
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8')) as Partial<PersistedSettings>
    if (Array.isArray(saved.models)) {
      const valid: ModelEndpointConfig[] = []
      const emptyMap = new Map<string, ModelEndpointConfig>()
      for (const item of saved.models) {
        try {
          const unsealed = { ...item, apiKey: typeof item.apiKey === 'string' ? unsealSecret(item.apiKey) : '' }
          valid.push(normalizeEndpoint(unsealed, emptyMap))
        } catch {
          // 跳过损坏单条
        }
      }
      config.models = valid
    }
    if (Array.isArray(saved.externalServers)) {
      const validExt: ExternalServerConfig[] = []
      const emptyExt = new Map<string, ExternalServerConfig>()
      for (const item of saved.externalServers) {
        try {
          const unsealed = {
            ...item,
            bearerToken: typeof item.bearerToken === 'string' ? unsealSecret(item.bearerToken) : '',
          }
          const norm = normalizeExternalServer(unsealed, emptyExt)
          norm.tools = Array.isArray(item.tools) ? item.tools : []
          norm.lastProbedAt = typeof item.lastProbedAt === 'number' ? item.lastProbedAt : null
          norm.lastError = typeof item.lastError === 'string' ? item.lastError : null
          validExt.push(norm)
        } catch {
          // 跳过损坏单条
        }
      }
      config.externalServers = validExt
    }
    if (typeof saved.defaultModelId === 'string' || saved.defaultModelId === null) {
      config.defaultModelId = saved.defaultModelId
    }
    const preset = asBudgetPreset(saved.budgetPreset)
    if (preset) config.budgetPreset = preset
    if (saved.approval === 'auto' || saved.approval === 'ask') config.approval = saved.approval
    if (typeof saved.maxSteps === 'number' && saved.maxSteps > 0) {
      config.maxSteps = Math.min(40, Math.round(saved.maxSteps))
    }
    if (typeof saved.accessToken === 'string') {
      config.accessToken = unsealSecret(saved.accessToken).trim()
    }
    if (typeof saved.lanEnabled === 'boolean' && !process.env.TELOS_HOST?.trim()) {
      config.lanEnabled = saved.lanEnabled
      config.host = saved.lanEnabled ? '0.0.0.0' : LOOPBACK_HOST
    }
    if (typeof saved.publicUrl === 'string' && !process.env.TELOS_PUBLIC_URL?.trim()) {
      try {
        config.publicUrl = validatePublicOriginUrl(saved.publicUrl)
      } catch {
        // ignore invalid saved publicUrl
      }
    }
    if (typeof saved.relayEnabled === 'boolean' && !process.env.TELOS_RELAY_ENABLED?.trim()) {
      config.relayEnabled = saved.relayEnabled
    }
    if (typeof saved.relayServerUrl === 'string' && !process.env.TELOS_RELAY_URL?.trim()) {
      const cleanSavedRelay = saved.relayServerUrl.trim().replace(/\/+$/, '')
      config.relayServerUrl = cleanSavedRelay || DEFAULT_RELAY_SERVER_URL
    }
    if (typeof saved.relayAuthToken === 'string' && !process.env.TELOS_RELAY_AUTH_TOKEN?.trim()) {
      config.relayAuthToken = unsealSecret(saved.relayAuthToken).trim()
    }
    ensureDefaultModelId()
  } catch (err) {
    try {
      copyFileSync(file, `${file}.corrupt.${Date.now()}.bak`)
    } catch {
      // ignore backup error
    }
    if (!process.env.NODE_TEST_CONTEXT) {
      console.warn('[Telos Settings] settings.json 解析失败，已自动备份损坏文件并使用默认配置：', (err as Error).message)
    }
  }
}

function ensureDefaultModelId(): void {
  const enabled = config.models.filter((m) => m.enabled)
  if (!enabled.length) {
    config.defaultModelId = null
    return
  }
  if (!config.defaultModelId || !enabled.some((m) => m.id === config.defaultModelId)) {
    config.defaultModelId = enabled[0]!.id
  }
}

function apply(patch: SettingsPatch): void {
  if (Array.isArray(patch.models)) {
    const existingById = new Map(config.models.map((m) => [m.id, m]))
    config.models = patch.models.map((item) => normalizeEndpoint(item, existingById))
  }
  if (Array.isArray(patch.externalServers)) {
    const existingExt = new Map(config.externalServers.map((s) => [s.id, s]))
    config.externalServers = patch.externalServers.map((item) => normalizeExternalServer(item, existingExt))
  }
  if (patch.defaultModelId !== undefined) {
    config.defaultModelId = patch.defaultModelId ? patch.defaultModelId.trim() : null
  }
  if (patch.budgetPreset !== undefined) {
    const preset = asBudgetPreset(patch.budgetPreset)
    if (!preset) throw new Error(`非法预算档位：${String(patch.budgetPreset)}`)
    config.budgetPreset = preset
  }
  if (patch.approval === 'auto' || patch.approval === 'ask') {
    config.approval = patch.approval
  }
  if (typeof patch.maxSteps === 'number' && Number.isFinite(patch.maxSteps) && patch.maxSteps > 0) {
    config.maxSteps = Math.min(40, Math.round(patch.maxSteps))
  }
  if (patch.accessToken !== undefined) {
    config.accessToken = patch.accessToken.trim()
  }
  if (typeof patch.lanEnabled === 'boolean') {
    config.lanEnabled = patch.lanEnabled
    config.host = patch.lanEnabled ? '0.0.0.0' : LOOPBACK_HOST
  }
  if (patch.publicUrl !== undefined) {
    config.publicUrl = validatePublicOriginUrl(patch.publicUrl)
  }
  if (patch.relayServerUrl !== undefined) {
    const cleanRelay = patch.relayServerUrl.trim().replace(/\/+$/, '') || DEFAULT_RELAY_SERVER_URL
    normalizeRelayWsUrl(cleanRelay)
    config.relayServerUrl = cleanRelay
  }
  if (patch.relayAuthToken !== undefined) {
    config.relayAuthToken = patch.relayAuthToken.trim()
  }
  if (typeof patch.relayEnabled === 'boolean') {
    if (patch.relayEnabled && !config.relayServerUrl.trim()) {
      throw new Error('请先填写中继服务器地址（Relay Server URL）后再开启远程中继')
    }
    config.relayEnabled = patch.relayEnabled
  }
  ensureDefaultModelId()
}

export function saveSettings(patch: SettingsPatch): void {
  apply(patch)
  persist()
}

export function listModelEndpoints(): ModelEndpointConfig[] {
  return config.models
}

export function getModelEndpointById(id: string): ModelEndpointConfig | null {
  return config.models.find((m) => m.id === id) ?? null
}

export function recordEndpointModels(id: string, models: DiscoveredModelOption[]): ModelEndpointConfig | null {
  const target = config.models.find((m) => m.id === id)
  if (!target) return null
  target.availableModels = sanitizeAvailableModels(models)
  persist()
  return target
}

export function listExternalServers(): ExternalServerConfig[] {
  return config.externalServers
}

export function getExternalServerById(id: string): ExternalServerConfig | null {
  return config.externalServers.find((s) => s.id === id) ?? null
}

export function recordExternalProbe(id: string, result: ExternalServerProbeResult): ExternalServerConfig | null {
  const target = config.externalServers.find((s) => s.id === id)
  if (!target) return null
  target.lastProbedAt = Date.now()
  if (result.ok) {
    target.tools = result.tools
    target.lastError = null
  } else {
    target.lastError = result.error ?? '探测失败'
  }
  persist()
  return target
}

export function resolveModelEndpoint(opts?: {
  modelId?: string | null
  tier?: ModelTier | null
}): ModelEndpointConfig | null {
  const enabled = config.models.filter((m) => m.enabled)
  if (!enabled.length) return null

  if (opts?.modelId) {
    const exact = enabled.find((m) => m.id === opts.modelId)
    if (exact) return exact
  }

  const defaultEndpoint = config.defaultModelId
    ? (enabled.find((m) => m.id === config.defaultModelId) ?? null)
    : null

  if (opts?.tier) {
    const fallbackOrder: Record<ModelTier, ModelTier[]> = {
      fast: ['fast', 'balanced', 'strong'],
      balanced: ['balanced', 'fast', 'strong'],
      strong: ['strong', 'balanced', 'fast'],
    }
    for (const candidateTier of fallbackOrder[opts.tier]) {
      if (defaultEndpoint && defaultEndpoint.tier === candidateTier) {
        return defaultEndpoint
      }
      const match = enabled.find((m) => m.tier === candidateTier)
      if (match) return match
    }
  }

  if (defaultEndpoint) return defaultEndpoint
  return enabled[0] ?? null
}

export function hasReadyModel(): boolean {
  return resolveModelEndpoint() !== null
}

export function settingsState(): SettingsState {
  const ready = hasReadyModel()
  const relayStatus = relayTunnel.status()
  return {
    version: config.version,
    home: config.home,
    workspace: config.workspace,
    models: config.models.map(toModelView),
    defaultModelId: config.defaultModelId,
    externalServers: config.externalServers.map(toExternalView),
    browser: detectBrowser(),
    budgetPreset: config.budgetPreset,
    approval: config.approval,
    maxSteps: config.maxSteps,
    accessTokenEnabled: config.accessToken.trim().length > 0,
    accessTokenMask: maskSecret(config.accessToken),
    lanEnabled: config.lanEnabled || config.host === '0.0.0.0',
    lanEndpoints: discoverLanEndpoints(config.port),
    publicUrl: config.publicUrl,
    relay: {
      ...relayStatus,
      hasAuthToken: config.relayAuthToken.trim().length > 0,
    },
    vaultBackend: vaultBackendInfo(),
    listenHost: config.host,
    listenPort: config.port,
    missing: ready ? [] : ['model'],
    ready,
  }
}
