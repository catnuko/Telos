import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import type { SettingsPatch, SettingsState } from '../shared/protocol'
import { asPermission, config, dataFile, type EnginePermission } from './config'
import { engineStatus } from './opencode'

/**
 * 运行时可改的旋钮，落盘到 ~/.telos/settings.json。
 *
 * 只有一套模型，所以这里没有 Key / 端点：模型是 opencode 的 `provider/model`，
 * 执行内核那个分区里直接选。
 *
 * 与 env 的关系：env 是"出厂默认"，settings.json 是"用户改过的"。读盘时覆盖，
 * 所以重启 daemon 不会把用户选的模型忘掉。
 */
export interface PersistedSettings {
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
  const missing: Array<'engine'> = []
  if (!engine.installed) missing.push('engine')
  return {
    version: config.version,
    home: config.home,
    workspace: config.workspace,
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
