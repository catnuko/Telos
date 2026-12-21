import { spawnSync } from 'node:child_process'
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { VaultBackend } from '../shared/protocol'
import { config } from './config'

const SEAL_PREFIX = 'enc:v1:'
const SERVICE_NAME = 'ai.telos.vault'

interface CachedKey {
  key: Buffer
  backend: VaultBackend
}

const keyCache = new Map<string, CachedKey>()

function accountForHome(home: string): string {
  const hash = createHash('sha256').update(home, 'utf8').digest('hex').slice(0, 12)
  return `home-${hash}`
}

function tryLoadMacKeychain(home: string): Buffer | null {
  if (process.platform !== 'darwin' || process.env.TELOS_VAULT_BACKEND === 'file') return null
  const account = accountForHome(home)
  const read = spawnSync('/usr/bin/security', ['find-generic-password', '-s', SERVICE_NAME, '-a', account, '-w'], {
    encoding: 'utf8',
    timeout: 2500,
  })
  if (read.status === 0 && read.stdout.trim()) {
    const buf = Buffer.from(read.stdout.trim(), 'base64')
    if (buf.length === 32) return buf
  }
  const fresh = randomBytes(32)
  const b64 = fresh.toString('base64')
  const write = spawnSync(
    '/usr/bin/security',
    ['add-generic-password', '-U', '-s', SERVICE_NAME, '-a', account, '-w', b64],
    { encoding: 'utf8', timeout: 2500 },
  )
  return write.status === 0 ? fresh : null
}

function tryLoadWindowsDpapi(home: string): Buffer | null {
  if (process.platform !== 'win32' || process.env.TELOS_VAULT_BACKEND === 'file') return null
  const dpapiFile = join(home, '.vault.dpapi')
  if (existsSync(dpapiFile)) {
    const raw = readFileSync(dpapiFile, 'utf8').trim()
    const dec = spawnSync(
      'powershell',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "Add-Type -AssemblyName System.Security; $in = [Console]::In.ReadToEnd().Trim(); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($in), $null, 'CurrentUser'))",
      ],
      { input: raw, encoding: 'utf8', timeout: 4000, windowsHide: true },
    )
    if (dec.status === 0 && dec.stdout.trim()) {
      const buf = Buffer.from(dec.stdout.trim(), 'base64')
      if (buf.length === 32) return buf
    }
  }
  const fresh = randomBytes(32)
  const b64 = fresh.toString('base64')
  const enc = spawnSync(
    'powershell',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "Add-Type -AssemblyName System.Security; $in = [Console]::In.ReadToEnd().Trim(); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Convert]::FromBase64String($in), $null, 'CurrentUser'))",
    ],
    { input: b64, encoding: 'utf8', timeout: 4000, windowsHide: true },
  )
  if (enc.status === 0 && enc.stdout.trim()) {
    mkdirSync(dirname(dpapiFile), { recursive: true })
    const tmp = `${dpapiFile}.${process.pid}.tmp`
    writeFileSync(tmp, enc.stdout.trim(), 'utf8')
    renameSync(tmp, dpapiFile)
    return fresh
  }
  return null
}

function loadOrCreateFileKey(home: string): Buffer {
  const keyFile = join(home, '.vault.key')
  if (existsSync(keyFile)) {
    try {
      const raw = readFileSync(keyFile, 'utf8').trim()
      const buf = Buffer.from(raw, 'base64')
      if (buf.length === 32) return buf
    } catch {
      // 文件损坏则重建
    }
  }
  const fresh = randomBytes(32)
  mkdirSync(dirname(keyFile), { recursive: true })
  const tmp = `${keyFile}.${process.pid}.tmp`
  writeFileSync(tmp, fresh.toString('base64'), { encoding: 'utf8', mode: 0o600 })
  renameSync(tmp, keyFile)
  try {
    chmodSync(keyFile, 0o600)
  } catch {
    // Windows 等不支持 POSIX chmod 的环境跳过
  }
  return fresh
}

export function resolveVaultKey(home = config.home): CachedKey {
  const envKey = (process.env.TELOS_VAULT_KEY ?? '').trim()
  if (envKey) {
    return {
      key: createHash('sha256').update(`telos-vault-env:${envKey}`, 'utf8').digest(),
      backend: 'env',
    }
  }

  const cached = keyCache.get(home)
  if (cached) return cached

  const mac = tryLoadMacKeychain(home)
  if (mac) {
    const entry: CachedKey = { key: mac, backend: 'keychain' }
    keyCache.set(home, entry)
    return entry
  }

  const win = tryLoadWindowsDpapi(home)
  if (win) {
    const entry: CachedKey = { key: win, backend: 'dpapi' }
    keyCache.set(home, entry)
    return entry
  }

  const fileKey = loadOrCreateFileKey(home)
  const entry: CachedKey = { key: fileKey, backend: 'file' }
  keyCache.set(home, entry)
  return entry
}

export function isSealedSecret(value: string): boolean {
  return value.startsWith(SEAL_PREFIX)
}

export function sealSecret(plaintext: string, home = config.home): string {
  const clean = plaintext.trim()
  if (!clean) return ''
  if (isSealedSecret(clean)) return clean
  const { key } = resolveVaultKey(home)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const encrypted = Buffer.concat([cipher.update(clean, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `${SEAL_PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`
}

export function unsealSecret(stored: string, home = config.home): string {
  const clean = stored.trim()
  if (!clean) return ''
  if (!isSealedSecret(clean)) return clean
  const body = clean.slice(SEAL_PREFIX.length)
  const [ivB64, tagB64, dataB64] = body.split(':')
  if (!ivB64 || !tagB64 || !dataB64) return ''
  try {
    const { key } = resolveVaultKey(home)
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'))
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'))
    const decrypted = Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()])
    return decrypted.toString('utf8')
  } catch (err) {
    if (!process.env.NODE_TEST_CONTEXT) {
      console.warn('[Telos Vault] 凭证解密失败（可能更换了主密钥或机器），已跳过该密文项：', (err as Error).message)
    }
    return ''
  }
}

export function vaultBackendInfo(home = config.home): VaultBackend {
  return resolveVaultKey(home).backend
}

export function resetVaultCache(): void {
  keyCache.clear()
}
