import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { config as loadEnv } from 'dotenv'
import type { EnginePermission } from '../shared/protocol'
import { readPackageVersion, resolveAppRoot, resolveEnvFile, resolveHome, resolveWorkspace } from './paths'

const INITIAL_HOME = resolveHome(process.env, process.cwd())
export const ENV_FILE = process.env.TELOS_ENV_FILE?.trim()
  ? resolveEnvFile(INITIAL_HOME, process.env)
  : join(process.cwd(), '.env')

loadEnv({ path: ENV_FILE })

export const APP_ROOT = resolveAppRoot(process.env, process.cwd())
const HOME_DIR = resolveHome(process.env, process.cwd())

/**
 * 只有一套模型：主控与 worker 都跑在 opencode 上，模型是 opencode 的 provider/model。
 * 所以这里没有 baseUrl / apiKey —— 那是双模型时代的东西，已经删掉了。
 */
export interface AppConfig {
  version: string
  port: number
  host: string
  home: string
  workspace: string
  opencodeModel: string
  opencodeProxy: string
  opencodeBin: string
  /** ACP 权限：只读自动放行，写操作交给人批 */
  enginePermission: EnginePermission
  approval: 'ask' | 'auto'
  maxSteps: number
  historyMessages: number
}

export type { EnginePermission }

const PERMISSIONS: EnginePermission[] = ['approve-reads', 'approve-all', 'deny-all']

export function asPermission(value: unknown): EnginePermission | null {
  return PERMISSIONS.includes(value as EnginePermission) ? (value as EnginePermission) : null
}

function ensureDir(dir: string): string {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

export const config: AppConfig = {
  version: readPackageVersion(APP_ROOT),
  port: Number(process.env.TELOS_PORT ?? 8787),
  host: process.env.TELOS_HOST ?? '127.0.0.1',
  home: ensureDir(HOME_DIR),
  workspace: ensureDir(resolveWorkspace(process.env, process.cwd())),
  opencodeModel: process.env.TELOS_OPENCODE_MODEL ?? 'opencode/big-pickle',
  opencodeProxy: process.env.TELOS_OPENCODE_PROXY ?? '',
  opencodeBin: process.env.TELOS_OPENCODE_BIN ?? '',
  enginePermission: asPermission(process.env.TELOS_ENGINE_PERMISSION) ?? 'approve-reads',
  approval: process.env.TELOS_APPROVAL === 'auto' ? 'auto' : 'ask',
  maxSteps: Number(process.env.TELOS_MAX_STEPS ?? 8),
  historyMessages: Number(process.env.TELOS_HISTORY ?? 24),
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

# 执行内核：ACP 驱动本地 opencode（先 pnpm add -D opencode-ai）。
# 主控和 worker 都用它，模型从 opencode 的模型列表里选。
TELOS_OPENCODE_MODEL=opencode/big-pickle
# approve-reads：只读自动放行、写操作要你批准；approve-all：全放行；deny-all：一律拒
TELOS_ENGINE_PERMISSION=approve-reads

# ask：写文件 / 执行命令前需要人工批准；auto：全部放行
TELOS_APPROVAL=ask
`
  writeFileSync(file, template, 'utf8')
}
