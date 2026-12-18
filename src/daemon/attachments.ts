import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, extname, join, relative, resolve } from 'node:path'
import type { Attachment } from '../shared/protocol'
import { config, dataFile } from './config'

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024
const MAX_VISION_IMAGE_BYTES = 5 * 1024 * 1024
const MAX_TEXT_PREVIEW_BYTES = 24 * 1024

const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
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
  writeFileSync(INDEX_FILE(), JSON.stringify(index, null, 2), 'utf8')
}

function sanitizeFilename(raw: string): string {
  const base = basename(raw.trim() || 'file')
  const cleaned = base.replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, '_').replace(/^\.+/, '')
  return (cleaned || 'file').slice(0, 80)
}

export function inferMimeType(name: string, provided?: string): string {
  const clean = (provided ?? '').split(';')[0]?.trim().toLowerCase()
  if (clean && clean !== 'application/octet-stream') return clean
  const ext = extname(name).toLowerCase()
  if (ext === '.png') return 'image/png'
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.gif') return 'image/gif'
  if (ext === '.pdf') return 'application/pdf'
  if (ext === '.json') return 'application/json'
  if (ext === '.csv') return 'text/csv'
  if (ext === '.md' || ext === '.markdown') return 'text/markdown'
  if (ext === '.txt' || ext === '.log') return 'text/plain'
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
  const buffer = Buffer.from(rawB64.trim(), 'base64')
  if (buffer.length === 0) throw new Error('上传文件内容为空')
  if (buffer.length > MAX_UPLOAD_BYTES) {
    throw new Error(`文件过大（最大支持 ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB）`)
  }

  const id = `att_${randomUUID().slice(0, 12)}`
  const safeName = sanitizeFilename(input.name)
  const mimeType = inferMimeType(safeName, input.mimeType)
  const kind: 'image' | 'file' = IMAGE_MIMES.has(mimeType) ? 'image' : 'file'

  const uploadDir = join(config.workspace, '.telos-uploads')
  mkdirSync(uploadDir, { recursive: true })
  const filename = `${Date.now()}-${id}-${safeName}`
  const absPath = join(uploadDir, filename)
  writeFileSync(absPath, buffer)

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
  const abs = resolve(config.workspace, attachment.workspacePath)
  const wsRoot = resolve(config.workspace)
  if (!abs.startsWith(wsRoot)) return null
  if (!existsSync(abs)) return null
  return readFileSync(abs)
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
