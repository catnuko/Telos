import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Attachment } from '../shared/protocol'
import { config, dataFile } from './config'

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024
const MAX_VISION_IMAGE_BYTES = 5 * 1024 * 1024
const MAX_TEXT_PREVIEW_BYTES = 24 * 1024

export const SAFE_INLINE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const IMAGE_MIMES = SAFE_INLINE_MIMES
const TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.json', '.csv', '.tsv', '.yaml', '.yml', '.toml', '.xml', '.html', '.css',
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.sh', '.sql', '.log', '.env', '.ini', '.go', '.rs', '.java', '.swift',
])

const INDEX_FILE = (): string => dataFile('attachments.json')

function loadIndex(): Record<string, Attachment> {
  const file = INDEX_FILE()
  if (!existsSync(file)) return {}
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Record<string, Attachment>
  } catch {
    return {}
  }
}

function saveIndex(index: Record<string, Attachment>): void {
  const target = INDEX_FILE()
  const tmp = `${target}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(index, null, 2), { encoding: 'utf8', mode: 0o600 })
  renameSync(tmp, target)
}

function sanitizeFilename(raw: string): string {
  const base = basename(raw.trim() || 'file')
  const cleaned = base.replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, '_').replace(/^\.+/, '')
  return (cleaned || 'file').slice(0, 80)
}

export function inferMimeType(name: string, provided?: string): string {
  const ext = extname(name).toLowerCase()
  if (ext === '.svg' || ext === '.svgz') return 'image/svg+xml'
  if (ext === '.html' || ext === '.htm') return 'text/html'
  const clean = (provided ?? '').split(';')[0]?.trim().toLowerCase()
  if (ext === '.png') return 'image/png'
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.gif') return 'image/gif'
  if (ext === '.pdf') return 'application/pdf'
  if (ext === '.json') return 'application/json'
  if (ext === '.csv') return 'text/csv'
  if (ext === '.md' || ext === '.markdown') return 'text/markdown'
  if (ext === '.txt' || ext === '.log') return 'text/plain'
  if (clean && SAFE_INLINE_MIMES.has(clean)) return clean
  return clean || 'application/octet-stream'
}

export function saveUploadedAttachment(input: {
  name: string
  mimeType?: string
  dataBase64: string
}): Attachment {
  const rawB64 = input.dataBase64.includes(',')
    ? input.dataBase64.slice(input.dataBase64.indexOf(',') + 1)
    : input.dataBase64
  return saveBuffer(input.name, input.mimeType, Buffer.from(rawB64.trim(), 'base64'))
}

// Use the image bytes, never an extension or remote Content-Type, for inline display.
export function saveChatImage(name: string, buffer: Buffer, existing?: Attachment): Attachment {
  const signature = buffer.subarray(0, 12).toString('hex')
  let ext: string
  if (signature === '89504e470d0a1a0a0000000d' && buffer.toString('latin1', 12, 16) === 'IHDR') ext = 'png'
  else if (signature.startsWith('ffd8ff')) ext = 'jpg'
  else if (/^47494638(37|39)61/.test(signature)) ext = 'gif'
  else if (/^52494646.{8}57454250$/.test(signature) && buffer.toString('latin1', 12, 15) === 'VP8') ext = 'webp'
  else throw new Error('图片格式不支持，请提供 PNG、JPEG、GIF 或 WebP 图片')
  const stem = basename(name, extname(name)).slice(0, 72) || 'image'
  const filename = stem + '.' + ext
  const mimeType = inferMimeType(filename)
  if (existing?.kind === 'image' && existing.mimeType === mimeType && existing.size === buffer.length) return existing
  return saveBuffer(filename, mimeType, buffer)
}

function saveBuffer(name: string, provided: string | undefined, buffer: Buffer): Attachment {
  if (buffer.length === 0) throw new Error('上传文件内容为空')
  if (buffer.length > MAX_UPLOAD_BYTES) {
    throw new Error(`文件过大（最大支持 ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB）`)
  }

  const id = `att_${randomUUID().slice(0, 12)}`
  const safeName = sanitizeFilename(name)
  const mimeType = inferMimeType(safeName, provided)
  const kind: 'image' | 'file' = IMAGE_MIMES.has(mimeType) ? 'image' : 'file'

  const uploadDir = join(config.workspace, '.telos-uploads')
  mkdirSync(uploadDir, { recursive: true })
  const filename = `${Date.now()}-${id}-${safeName}`
  const absPath = join(uploadDir, filename)
  writeFileSync(absPath, buffer, { mode: 0o600 })

  const workspacePath = relative(config.workspace, absPath).replace(/\\/g, '/')
  const attachment: Attachment = {
    id,
    name: safeName,
    mimeType,
    size: buffer.length,
    kind,
    workspacePath,
    url: `/api/attachments/${id}`,
  }

  const index = loadIndex()
  index[id] = attachment
  saveIndex(index)
  return attachment
}

export function getAttachmentById(id: string): Attachment | null {
  return loadIndex()[id] ?? null
}

export function resolveAttachmentsByIds(ids: string[] | undefined): Attachment[] {
  if (!ids?.length) return []
  const index = loadIndex()
  const out: Attachment[] = []
  for (const id of ids) {
    const item = index[id]
    if (item) out.push(item)
  }
  return out
}

export function readAttachmentBuffer(attachment: Attachment): Buffer | null {
  const wsRoot = resolve(config.workspace)
  const abs = resolve(wsRoot, attachment.workspacePath)
  const rel = relative(wsRoot, abs)
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null
  if (!existsSync(abs)) return null
  try {
    const realRoot = realpathSync(wsRoot)
    const realTarget = realpathSync(abs)
    const realRel = relative(realRoot, realTarget)
    if (!realRel || realRel === '..' || realRel.startsWith(`..${sep}`) || isAbsolute(realRel)) {
      return null
    }
    return readFileSync(realTarget)
  } catch {
    return null
  }
}

export interface HydratedAttachment {
  id: string
  name: string
  mimeType: string
  size: number
  kind: 'image' | 'file'
  workspacePath: string
  imageBase64?: string
  textPreview?: string
}

export function hydrateAttachmentsForModel(attachments: Attachment[] | undefined): HydratedAttachment[] {
  if (!attachments?.length) return []
  const out: HydratedAttachment[] = []
  for (const att of attachments) {
    const item: HydratedAttachment = {
      id: att.id,
      name: att.name,
      mimeType: att.mimeType,
      size: att.size,
      kind: att.kind,
      workspacePath: att.workspacePath,
    }
    const buf = readAttachmentBuffer(att)
    if (buf) {
      if (att.kind === 'image' && buf.length <= MAX_VISION_IMAGE_BYTES) {
        item.imageBase64 = buf.toString('base64')
      } else if (
        att.kind === 'file' &&
        (att.mimeType.startsWith('text/') ||
          att.mimeType === 'application/json' ||
          TEXT_EXTENSIONS.has(extname(att.name).toLowerCase()))
      ) {
        const sliced = buf.subarray(0, MAX_TEXT_PREVIEW_BYTES)
        const suffix =
          buf.length > MAX_TEXT_PREVIEW_BYTES
            ? '\n…（文件较长已截断，可由 bash/文件工具读取完整内容）'
            : ''
        item.textPreview = sliced.toString('utf8') + suffix
      }
    }
    out.push(item)
  }
  return out
}
