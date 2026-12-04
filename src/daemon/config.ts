import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { config as loadEnv } from 'dotenv'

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
  provider: 'mock' | 'openai'
  /** worker 的执行内核：mock = 内置确定性循环；opencode = 外挂 opencode CLI */
  engine: 'mock' | 'opencode'
  opencodeBin: string
  opencodeModel: string
  opencodeProxy: string
  baseUrl: string
  apiKey: string
  model: string
  approval: 'ask' | 'auto'
  maxSteps: number
  historyMessages: number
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
  provider: process.env.TELOS_PROVIDER === 'openai' || process.env.LLM_API_KEY ? 'openai' : 'mock',
  engine: process.env.TELOS_ENGINE === 'opencode' ? 'opencode' : 'mock',
  opencodeBin: process.env.TELOS_OPENCODE_BIN ?? 'opencode',
  opencodeModel: process.env.TELOS_OPENCODE_MODEL ?? 'opencode/big-pickle',
  opencodeProxy: process.env.TELOS_OPENCODE_PROXY ?? '',
  baseUrl: process.env.LLM_BASE_URL ?? 'https://api.deepseek.com/v1',
  apiKey: process.env.LLM_API_KEY ?? '',
  model: process.env.LLM_MODEL ?? 'deepseek-chat',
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
TELOS_PROVIDER=mock
# mock：无需任何 Key，用内置的确定性循环演示「任务 -> 派发 -> 执行 -> 回填」
# openai：任何 OpenAI 兼容端点（DeepSeek / OpenAI / 本地 vLLM / Ollama）
LLM_BASE_URL=https://api.deepseek.com/v1
LLM_API_KEY=
LLM_MODEL=deepseek-chat
# ask：写文件 / 执行命令前需要人工批准；auto：全部放行
TELOS_APPROVAL=ask
# 执行内核：mock（内置循环）或 opencode（ACP 驱动本地 opencode，需先装 opencode-ai）
TELOS_ENGINE=mock
TELOS_OPENCODE_MODEL=opencode/big-pickle
`
  writeFileSync(file, template, 'utf8')
}
