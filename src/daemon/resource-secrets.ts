import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { config } from './config'
import { isSealedSecret, sealSecret, unsealSecret } from './vault'

function secretsFilePath(home = config.home): string {
  return join(home, 'resource-secrets.json')
}

function readSecretsMap(home = config.home): Record<string, string> {
  const file = secretsFilePath(home)
  if (!existsSync(file)) return {}
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, string>
    }
  } catch {
    // ignore corrupt map
  }
  return {}
}

function writeSecretsMap(map: Record<string, string>, home = config.home): void {
  if (!existsSync(home)) mkdirSync(home, { recursive: true })
  const file = secretsFilePath(home)
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, `${JSON.stringify(map, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  renameSync(tmp, file)
}

export function maskResourceSecret(raw: string): string {
  const clean = raw.trim()
  if (!clean) return ''
  if (clean.length <= 8) return `${clean.slice(0, 2)}••••`
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`
}

export function sanitizeEnvVarName(raw?: string, fallbackName = ''): string | undefined {
  const source = (raw?.trim() || fallbackName.trim())
  if (!source) return undefined
  const normalized = source
    .replace(/[^a-zA-Z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase()
  if (!normalized) return undefined
  return /^[0-9]/.test(normalized) ? `KEY_${normalized}` : normalized
}

export function saveResourceSecret(resourceId: string, plaintext: string, home = config.home): string {
  const clean = plaintext.trim()
  if (!clean) {
    deleteResourceSecret(resourceId, home)
    return ''
  }
  const map = readSecretsMap(home)
  map[resourceId] = isSealedSecret(clean) ? clean : sealSecret(clean, home)
  writeSecretsMap(map, home)
  return maskResourceSecret(clean)
}

export function getResourceSecret(resourceId: string, home = config.home): string {
  const map = readSecretsMap(home)
  const stored = map[resourceId]
  if (!stored) return ''
  return unsealSecret(stored, home)
}

export function deleteResourceSecret(resourceId: string, home = config.home): void {
  const map = readSecretsMap(home)
  if (!(resourceId in map)) return
  delete map[resourceId]
  writeSecretsMap(map, home)
}
