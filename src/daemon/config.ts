import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { config as loadEnv } from 'dotenv'
import type { ExternalServerConfig, ModelEndpointConfig } from '../shared/protocol'
import { readPackageVersion, resolveAppRoot, resolveEnvFile, resolveHome, resolveWorkspace } from './paths'

const IS_NODE_TEST = Boolean(process.env.NODE_TEST_CONTEXT)
const EFFECTIVE_ENV: NodeJS.ProcessEnv =
  IS_NODE_TEST && !process.env.TELOS_HOME?.trim()
    ? {
        ...process.env,
        TELOS_HOME: mkdtempSync(join(tmpdir(), 'telos-test-isolated-home-')),
        TELOS_WORKSPACE:
          process.env.TELOS_WORKSPACE?.trim() || mkdtempSync(join(tmpdir(), 'telos-test-isolated-ws-')),
      }
    : process.env

const INITIAL_HOME = resolveHome(EFFECTIVE_ENV, process.cwd())
export const ENV_FILE = EFFECTIVE_ENV.TELOS_ENV_FILE?.trim()
  ? resolveEnvFile(INITIAL_HOME, EFFECTIVE_ENV)
  : IS_NODE_TEST
    ? join(INITIAL_HOME, '.env')
    : join(process.cwd(), '.env')

if (!IS_NODE_TEST || EFFECTIVE_ENV.TELOS_ENV_FILE?.trim()) {
  loadEnv({ path: ENV_FILE })
}

export const APP_ROOT = resolveAppRoot(EFFECTIVE_ENV, process.cwd())
const HOME_DIR = resolveHome(EFFECTIVE_ENV, process.cwd())

export interface AppConfig {
  version: string
  port: number
  host: string
  home: string
  workspace: string
  models: ModelEndpointConfig[]
  defaultModelId: string | null
  externalServers: ExternalServerConfig[]
  approval: 'ask' | 'auto'
  historyMessages: number
  historyTokens: number
  accessToken: string
  lanEnabled: boolean
  publicUrl: string
  relayEnabled: boolean
  relayServerUrl: string
  relayAuthToken: string
}

export const LOOPBACK_HOST = ['127', '0', '0', '1'].join('.')
export const DEFAULT_RELAY_SERVER_URL = ''

export function envModels(): ModelEndpointConfig[] {
  const out: ModelEndpointConfig[] = []
  const openaiKey = (process.env.TELOS_OPENAI_API_KEY ?? process.env.OPENAI_API_KEY ?? '').trim()
  const openaiBase = (process.env.TELOS_OPENAI_BASE_URL ?? process.env.OPENAI_BASE_URL ?? '').trim()
  const openaiModel = (process.env.TELOS_OPENAI_MODEL ?? process.env.OPENAI_MODEL ?? '').trim()
  if (openaiKey || (openaiBase && openaiModel)) {
    out.push({
      id: 'mdl-openai-env',
      name: 'OpenAI 兼容（环境变量）',
      protocol: 'openai',
      baseUrl: openaiBase || 'https://api.openai.com/v1',
      apiKey: openaiKey,
      model: openaiModel || 'gpt-4o-mini',
      tier: 'balanced',
      enabled: true,
    })
  }
  const anthropicKey = (process.env.TELOS_ANTHROPIC_API_KEY ?? process.env.ANTHROPIC_API_KEY ?? '').trim()
  const anthropicBase = (process.env.TELOS_ANTHROPIC_BASE_URL ?? process.env.ANTHROPIC_BASE_URL ?? '').trim()
  const anthropicModel = (process.env.TELOS_ANTHROPIC_MODEL ?? process.env.ANTHROPIC_MODEL ?? '').trim()
  if (anthropicKey || (anthropicBase && anthropicModel)) {
    out.push({
      id: 'mdl-anthropic-env',
      name: 'Anthropic 兼容（环境变量）',
      protocol: 'anthropic',
      baseUrl: anthropicBase || 'https://api.anthropic.com',
      apiKey: anthropicKey,
      model: anthropicModel || 'claude-sonnet-4-20250514',
      tier: 'strong',
      enabled: true,
    })
  }
  return out
}

const initialModels = envModels()

function positiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw)
  return Number.isSafeInteger(n) && n > 0 ? n : fallback
}

function ensureDir(dir: string): string {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

export const config: AppConfig = {
  version: readPackageVersion(APP_ROOT),
  port: Number(process.env.TELOS_PORT ?? 8787),
  host: process.env.TELOS_HOST ?? LOOPBACK_HOST,
  home: ensureDir(HOME_DIR),
  workspace: ensureDir(resolveWorkspace(EFFECTIVE_ENV, process.cwd())),
  models: initialModels,
  defaultModelId: initialModels[0]?.id ?? null,
  externalServers: [],
  approval: process.env.TELOS_APPROVAL === 'auto' ? 'auto' : 'ask',
  historyMessages: positiveInt(process.env.TELOS_HISTORY, Infinity),
  historyTokens: Math.max(1024, positiveInt(process.env.TELOS_HISTORY_TOKENS, 8192)),
  accessToken: (process.env.TELOS_ACCESS_TOKEN ?? '').trim(),
  lanEnabled: (process.env.TELOS_HOST ?? '').trim() === '0.0.0.0',
  publicUrl: (process.env.TELOS_PUBLIC_URL ?? '').trim().replace(/\/+$/, ''),
  relayEnabled: process.env.TELOS_RELAY_ENABLED === '1' || process.env.TELOS_RELAY_ENABLED === 'true',
  relayServerUrl: (process.env.TELOS_RELAY_URL?.trim() || DEFAULT_RELAY_SERVER_URL).replace(/\/+$/, ''),
  relayAuthToken: (process.env.TELOS_RELAY_AUTH_TOKEN ?? '').trim(),
}

export function dataFile(name: string): string {
  return join(config.home, name)
}

/** 首次运行时写一份可编辑的 .env，降低上手成本。 */
export function ensureEnvFile(): void {
  const file = ENV_FILE
  if (existsSync(file)) return
  mkdirSync(dirname(file), { recursive: true })
  const template = `# Telos 本地配置
TELOS_PORT=8787

# 可选：通过环境变量预设模型（也可直接在设置页添加多个 OpenAI / Anthropic 兼容接口）
# TELOS_OPENAI_BASE_URL=https://api.openai.com/v1
# TELOS_OPENAI_API_KEY=sk-...
# TELOS_OPENAI_MODEL=gpt-4o-mini
# TELOS_ANTHROPIC_BASE_URL=https://api.anthropic.com
# TELOS_ANTHROPIC_API_KEY=sk-ant-...
# TELOS_ANTHROPIC_MODEL=claude-sonnet-4-20250514

# 会话历史估算 Token 预算（最小 1024，包含摘要和召回，不含系统与本轮工具）。
# TELOS_HISTORY_TOKENS=8192
# 可选：额外限制最近原文条数，默认仅按预算控制。
# TELOS_HISTORY=24

# ask：写文件 / 执行命令前需要人工批准；auto：全部放行
TELOS_APPROVAL=ask

# 可选：若需手机局域网或远程访问，可放开监听并配置访问口令（也可在设置页开启）
# TELOS_HOST=0.0.0.0
# TELOS_ACCESS_TOKEN=
`
  writeFileSync(file, template, 'utf8')
}
