import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type {
  BudgetPreset,
  CostTier,
  ModelEndpointConfig,
  ModelEndpointInput,
  ModelEndpointView,
  ModelProtocol,
  ModelTier,
  SettingsPatch,
  SettingsState,
} from '../shared/protocol'
import { asBudgetPreset, config, dataFile } from './config'

/**
 * 运行时可改的配置，落盘到 ~/.telos/settings.json。
 * 模型池支持同时配置多条 OpenAI 兼容 / Anthropic 兼容接口，并标注速度与成本档位，
 * 供主控按任务复杂度统一调度。
 */
export interface PersistedSettings {
  models: ModelEndpointConfig[]
  defaultModelId: string | null
  budgetPreset: BudgetPreset
  approval: 'ask' | 'auto'
  maxSteps: number
}

export type { SettingsPatch, SettingsState }

const PROTOCOLS: ModelProtocol[] = ['openai', 'anthropic']
const TIERS: ModelTier[] = ['fast', 'balanced', 'strong']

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
  }
}

function normalizeEndpoint(
  input: ModelEndpointInput,
  existingById: Map<string, ModelEndpointConfig>,
): ModelEndpointConfig {
  const protocol = PROTOCOLS.includes(input.protocol) ? input.protocol : null
  if (!protocol) throw new Error(`不支持的接口协议：${String(input.protocol)}`)
  const baseUrl = input.baseUrl?.trim()
  if (!baseUrl) throw new Error('模型接口地址（baseUrl）不能为空')
  let parsed: URL
  try {
    parsed = new URL(baseUrl)
  } catch {
    throw new Error(`非法接口地址：${baseUrl}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`接口地址仅支持 http / https：${baseUrl}`)
  }
  const model = input.model?.trim()
  if (!model) throw new Error('模型名称不能为空')
  const tier = TIERS.includes(input.tier) ? input.tier : 'balanced'
  const id = input.id?.trim() || `mdl-${randomUUID().slice(0, 8)}`
  const prev = existingById.get(id)
  const apiKey = input.apiKey !== undefined ? input.apiKey.trim() : (prev?.apiKey ?? '')
  return {
    id,
    name: input.name?.trim() || model,
    protocol,
    baseUrl: baseUrl.replace(/\/+$/, ''),
    apiKey,
    model,
    tier,
    enabled: input.enabled ?? true,
  }
}

function snapshot(): PersistedSettings {
  return {
    models: config.models,
    defaultModelId: config.defaultModelId,
    budgetPreset: config.budgetPreset,
    approval: config.approval,
    maxSteps: config.maxSteps,
  }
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
          valid.push(normalizeEndpoint(item, emptyMap))
        } catch {
          // 跳过损坏的单条配置，不阻断启动
        }
      }
      config.models = valid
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
    ensureDefaultModelId()
  } catch {
    // 文件损坏就当没配置过，不要因此起不来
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
  ensureDefaultModelId()
}

export function saveSettings(patch: SettingsPatch): void {
  apply(patch)
  writeFileSync(FILE(), JSON.stringify(snapshot(), null, 2), 'utf8')
}

export function listModelEndpoints(): ModelEndpointConfig[] {
  return config.models
}

export function getModelEndpointById(id: string): ModelEndpointConfig | null {
  return config.models.find((m) => m.id === id) ?? null
}

/**
 * 按「指定 id → 指定档位 → 最相近档位 → 默认模型」解析本次运行使用的脑力资源。
 */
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

  if (opts?.tier) {
    const fallbackOrder: Record<ModelTier, ModelTier[]> = {
      fast: ['fast', 'balanced', 'strong'],
      balanced: ['balanced', 'fast', 'strong'],
      strong: ['strong', 'balanced', 'fast'],
    }
    for (const candidateTier of fallbackOrder[opts.tier]) {
      const match = enabled.find((m) => m.tier === candidateTier)
      if (match) return match
    }
  }

  if (config.defaultModelId) {
    const def = enabled.find((m) => m.id === config.defaultModelId)
    if (def) return def
  }
  return enabled[0] ?? null
}

export function hasReadyModel(): boolean {
  return resolveModelEndpoint() !== null
}

export function settingsState(): SettingsState {
  const ready = hasReadyModel()
  return {
    version: config.version,
    home: config.home,
    workspace: config.workspace,
    models: config.models.map(toModelView),
    defaultModelId: config.defaultModelId,
    budgetPreset: config.budgetPreset,
    approval: config.approval,
    maxSteps: config.maxSteps,
    missing: ready ? [] : ['model'],
    ready,
  }
}
