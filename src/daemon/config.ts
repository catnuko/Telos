import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { config as loadEnv } from 'dotenv'
import type { EngineMode, EnginePermission, PlannerKind } from '../shared/protocol'

loadEnv()

function resolveHome(): string {
  const raw = process.env.TELOS_HOME ?? join(homedir(), '.telos')
  return isAbsolute(raw) ? raw : resolve(process.cwd(), raw)
}

const HOME_DIR = resolveHome()

export interface AppConfig {
  version: string
  port: number
  host: string
  home: string
  workspace: string
  /**
   * single：主控与 worker 都跑在 opencode 上（一套模型，主控通过 MCP 拿 Telos 工具）。
   * split：主控走 OpenAI 兼容 planner，worker 走 opencode（两套模型）。
   */
  engineMode: EngineMode
  /** 主控 planner 的服务商类型（只影响预设的 baseUrl 与提示文案） */
  plannerKind: PlannerKind
  baseUrl: string
  apiKey: string
  model: string
  /** worker 执行内核固定是 opencode（ACP），没装就用不了，不再有 mock 兜底 */
  opencodeModel: string
  opencodeProxy: string
  opencodeBin: string
  /** ACP 权限：只读自动放行，写操作交给人批 */
  enginePermission: EnginePermission
  approval: 'ask' | 'auto'
  maxSteps: number
  historyMessages: number
}

export type { EngineMode, EnginePermission, PlannerKind }

const PLANNER_KINDS: PlannerKind[] = ['deepseek', 'openai', 'ollama', 'custom']
const PERMISSIONS: EnginePermission[] = ['approve-reads', 'approve-all', 'deny-all']
const ENGINE_MODES: EngineMode[] = ['single', 'split']

export function asPlannerKind(value: unknown): PlannerKind | null {
  return PLANNER_KINDS.includes(value as PlannerKind) ? (value as PlannerKind) : null
}

export function asEngineMode(value: unknown): EngineMode | null {
  return ENGINE_MODES.includes(value as EngineMode) ? (value as EngineMode) : null
}

export function asPermission(value: unknown): EnginePermission | null {
  return PERMISSIONS.includes(value as EnginePermission) ? (value as EnginePermission) : null
}

function readVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as { version?: string }
    return pkg.version ?? '0.1.0'
  } catch {
    return '0.1.0'
  }
}

function ensureDir(dir: string): string {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

export const config: AppConfig = {
  version: readVersion(),
  port: Number(process.env.TELOS_PORT ?? 8787),
  host: process.env.TELOS_HOST ?? '127.0.0.1',
  home: ensureDir(HOME_DIR),
  workspace: ensureDir(resolve(process.env.TELOS_WORKSPACE ?? process.cwd())),
  engineMode: asEngineMode(process.env.TELOS_ENGINE_MODE) ?? 'single',
  plannerKind: asPlannerKind(process.env.TELOS_PLANNER) ?? 'deepseek',
  baseUrl: process.env.LLM_BASE_URL ?? 'https://api.deepseek.com/v1',
  apiKey: process.env.LLM_API_KEY ?? '',
  model: process.env.LLM_MODEL ?? 'deepseek-chat',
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
  const file = join(process.cwd(), '.env')
  if (existsSync(file)) return
  const template = `# Telos 本地配置
TELOS_PORT=8787

# single：主控与 worker 都走 opencode（一套模型，主控经 MCP 调用 Telos 工具）
# split：主控另配一个 OpenAI 兼容端点，worker 走 opencode
TELOS_ENGINE_MODE=single

# 主控 planner：任何 OpenAI 兼容端点（DeepSeek / OpenAI / 本地 Ollama / 自建网关）
TELOS_PLANNER=deepseek
LLM_BASE_URL=https://api.deepseek.com/v1
LLM_API_KEY=
LLM_MODEL=deepseek-chat

# worker 执行内核：ACP 驱动本地 opencode（先 pnpm add -D opencode-ai）
TELOS_OPENCODE_MODEL=opencode/big-pickle
# approve-reads：只读自动放行、写操作要你批准；approve-all：全放行；deny-all：一律拒
TELOS_ENGINE_PERMISSION=approve-reads

# ask：写文件 / 执行命令前需要人工批准；auto：全部放行
TELOS_APPROVAL=ask
`
  writeFileSync(file, template, 'utf8')
}
