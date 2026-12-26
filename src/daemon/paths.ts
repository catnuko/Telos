import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

export type PathEnv = Record<string, string | undefined>

function resolveConfigured(value: string | undefined, fallback: string, base: string): string {
  const raw = value?.trim()
  if (!raw) return resolve(fallback)
  return isAbsolute(raw) ? resolve(raw) : resolve(base, raw)
}

export function resolveAppRoot(env: PathEnv, cwd: string): string {
  return resolveConfigured(env.TELOS_APP_ROOT, cwd, cwd)
}

export function resolveHome(env: PathEnv, cwd: string): string {
  return resolveConfigured(env.TELOS_HOME, join(homedir(), '.telos'), cwd)
}

export function resolveWorkspace(env: PathEnv, cwd: string): string {
  return resolveConfigured(env.TELOS_WORKSPACE, cwd, cwd)
}

export function resolveEnvFile(home: string, env: PathEnv, cwd = process.cwd()): string {
  return resolveConfigured(env.TELOS_ENV_FILE, join(home, '.env'), cwd)
}

export function readPackageVersion(appRoot: string): string {
  try {
    const pkg = JSON.parse(readFileSync(join(appRoot, 'package.json'), 'utf8')) as { version?: string }
    return pkg.version ?? '0.2.0'
  } catch {
    return '0.2.0'
  }
}
