import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { config, dataFile } from './config'

/**
 * 运行时可改的一组旋钮。
 * 存盘而不是只存内存：daemon 重启后不该忘掉用户刚填的 Key 与模型。
 * Key 明文落在 ~/.telos/settings.json（本地单机 harness 的取舍），
 * 接口只回 hasKey，不回明文。
 */
export interface RuntimeSettings {
  engine: 'mock' | 'opencode'
  opencodeModel: string
  opencodeProxy: string
  baseUrl: string
  llmModel: string
  apiKey: string
}

export interface PublicSettings {
  engine: 'mock' | 'opencode'
  opencodeModel: string
  opencodeProxy: string
  baseUrl: string
  llmModel: string
  hasKey: boolean
  provider: string
  model: string
}

const FILE = (): string => dataFile('settings.json')

function current(): RuntimeSettings {
  return {
    engine: config.engine,
    opencodeModel: config.opencodeModel,
    opencodeProxy: config.opencodeProxy,
    baseUrl: config.baseUrl,
    llmModel: config.model,
    apiKey: config.apiKey,
  }
}

export function loadSettings(): void {
  const file = FILE()
  if (!existsSync(file)) return
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8')) as Partial<RuntimeSettings>
    if (saved.engine === 'opencode' || saved.engine === 'mock') config.engine = saved.engine
    if (saved.opencodeModel) config.opencodeModel = saved.opencodeModel
    if (typeof saved.opencodeProxy === 'string') config.opencodeProxy = saved.opencodeProxy
    if (saved.baseUrl) config.baseUrl = saved.baseUrl
    if (saved.llmModel) config.model = saved.llmModel
    if (typeof saved.apiKey === 'string') config.apiKey = saved.apiKey
    if (config.apiKey) config.provider = 'openai'
  } catch {
    // 文件损坏就当没配置过，不要因此起不来
  }
}

export function saveSettings(patch: Partial<RuntimeSettings>): void {
  if (patch.engine === 'opencode' || patch.engine === 'mock') config.engine = patch.engine
  if (typeof patch.opencodeModel === 'string' && patch.opencodeModel.trim()) {
    config.opencodeModel = patch.opencodeModel.trim()
  }
  if (typeof patch.opencodeProxy === 'string') config.opencodeProxy = patch.opencodeProxy.trim()
  if (typeof patch.baseUrl === 'string' && patch.baseUrl.trim()) config.baseUrl = patch.baseUrl.trim()
  if (typeof patch.llmModel === 'string' && patch.llmModel.trim()) config.model = patch.llmModel.trim()
  if (typeof patch.apiKey === 'string') config.apiKey = patch.apiKey.trim()
  config.provider = config.apiKey ? 'openai' : 'mock'

  writeFileSync(FILE(), JSON.stringify(current(), null, 2), 'utf8')
}

export function publicSettings(provider: string, model: string): PublicSettings {
  return {
    engine: config.engine,
    opencodeModel: config.opencodeModel,
    opencodeProxy: config.opencodeProxy,
    baseUrl: config.baseUrl,
    llmModel: config.model,
    hasKey: Boolean(config.apiKey),
    provider,
    model,
  }
}
