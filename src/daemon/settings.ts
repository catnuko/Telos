import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import type { SettingsPatch, SettingsState } from '../shared/protocol'
import {
  asEngineMode,
  asPermission,
  asPlannerKind,
  config,
  dataFile,
  type EngineMode,
  type EnginePermission,
  type PlannerKind,
} from './config'
import { engineStatus } from './opencode'

/**
 * 运行时可改的旋钮，落盘到 ~/.telos/settings.json。
 * Key 明文存本地（单机 harness 的取舍），对外只回 hasKey，不回明文。
 *
 * 与 env 的关系：env 是"出厂默认"，settings.json 是"用户改过的"。读盘时覆盖，
 * 所以重启 daemon 不会把用户填的 Key 忘掉。
 */
export interface PersistedSettings {
  mode: EngineMode
  plannerKind: PlannerKind
  baseUrl: string
  model: string
  apiKey: string
  opencodeModel: string
  opencodeProxy: string
  enginePermission: EnginePermission
  approval: 'ask' | 'auto'
  maxSteps: number
}

export type { SettingsPatch, SettingsState }

const FILE = (): string => dataFile('settings.json')

function snapshot(): PersistedSettings {
  return {
    mode: config.engineMode,
    plannerKind: config.plannerKind,
    baseUrl: config.baseUrl,
    model: config.model,
    apiKey: config.apiKey,
    opencodeModel: config.opencodeModel,
    opencodeProxy: config.opencodeProxy,
    enginePermission: config.enginePermission,
    approval: config.approval,
    maxSteps: config.maxSteps,
  }
}

export function loadSettings(): void {
  const file = FILE()
  if (!existsSync(file)) return
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8')) as Partial<PersistedSettings>
    const mode = asEngineMode(saved.mode)
    if (mode) config.engineMode = mode
    const kind = asPlannerKind(saved.plannerKind)
    if (kind) config.plannerKind = kind
    if (saved.baseUrl) config.baseUrl = saved.baseUrl
    if (saved.model) config.model = saved.model
    if (typeof saved.apiKey === 'string') config.apiKey = saved.apiKey
    if (saved.opencodeModel) config.opencodeModel = saved.opencodeModel
    if (typeof saved.opencodeProxy === 'string') config.opencodeProxy = saved.opencodeProxy
    const permission = asPermission(saved.enginePermission)
    if (permission) config.enginePermission = permission
    if (saved.approval === 'auto' || saved.approval === 'ask') config.approval = saved.approval
    if (typeof saved.maxSteps === 'number' && saved.maxSteps > 0) config.maxSteps = saved.maxSteps
  } catch {
    // 文件损坏就当没配置过，不要因此起不来
  }
}

function apply(patch: SettingsPatch): void {
  const mode = asEngineMode(patch.mode)
  if (mode) config.engineMode = mode
  const kind = asPlannerKind(patch.plannerKind)
  if (kind) config.plannerKind = kind
  if (typeof patch.baseUrl === 'string' && patch.baseUrl.trim()) config.baseUrl = patch.baseUrl.trim()
  if (typeof patch.model === 'string' && patch.model.trim()) config.model = patch.model.trim()
  if (typeof patch.apiKey === 'string') config.apiKey = patch.apiKey.trim()
  if (typeof patch.opencodeModel === 'string' && patch.opencodeModel.trim()) {
    config.opencodeModel = patch.opencodeModel.trim()
  }
  if (typeof patch.opencodeProxy === 'string') config.opencodeProxy = patch.opencodeProxy.trim()
  const permission = asPermission(patch.enginePermission)
  if (permission) config.enginePermission = permission
  if (patch.approval === 'auto' || patch.approval === 'ask') config.approval = patch.approval
  if (typeof patch.maxSteps === 'number' && patch.maxSteps > 0) {
    config.maxSteps = Math.min(40, Math.round(patch.maxSteps))
  }
}

export function saveSettings(patch: SettingsPatch): void {
  apply(patch)
  writeFileSync(FILE(), JSON.stringify(snapshot(), null, 2), 'utf8')
}

export function settingsState(): SettingsState {
  const engine = engineStatus()
  const plannerReady = Boolean(config.apiKey && config.baseUrl && config.model)
  const missing: Array<'engine' | 'planner'> = []
  if (!engine.installed) missing.push('engine')
  if (config.engineMode === 'split' && !plannerReady) missing.push('planner')
  return {
    version: config.version,
    home: config.home,
    workspace: config.workspace,
    mode: config.engineMode,
    planner: {
      kind: config.plannerKind,
      baseUrl: config.baseUrl,
      model: config.model,
      hasKey: Boolean(config.apiKey),
      ready: plannerReady,
    },
    engine: {
      state: engine.installed ? 'installed' : 'missing',
      path: engine.path,
      version: engine.version,
      model: config.opencodeModel,
      proxy: config.opencodeProxy,
      permission: config.enginePermission,
      ready: engine.installed,
    },
    approval: config.approval,
    maxSteps: config.maxSteps,
    missing,
    ready: missing.length === 0,
  }
}
