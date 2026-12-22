import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve, sep } from 'node:path'
import type { SpaceBundle, SpaceSnapshotMeta, SpaceSummary, UpsertSpaceBody } from '../shared/protocol'
import { config } from './config'

const MAX_HTML_BYTES = 512 * 1024
const MAX_DATA_BYTES = 2 * 1024 * 1024
const MAX_SNAPSHOTS = 10

const VALID_ACCENTS = new Set(['cyan', 'blue', 'indigo', 'purple', 'green', 'amber', 'rose'])

function spacesRoot(homeDir = config.home): string {
  const dir = join(homeDir, 'spaces')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

export function sanitizeSpaceId(raw?: string): string {
  const trimmed = (raw ?? '').trim().toLowerCase()
  if (!trimmed) return `spc-${randomUUID().slice(0, 8)}`
  if (trimmed.includes('..') || trimmed.includes('/') || trimmed.includes('\\')) {
    throw new Error(`非法空间 ID：${raw}`)
  }
  const slug = trimmed
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56)
  if (!slug) return `spc-${randomUUID().slice(0, 8)}`
  return slug.startsWith('spc-') ? slug : `spc-${slug}`
}

function spaceDir(id: string, homeDir = config.home): string {
  const cleanId = sanitizeSpaceId(id)
  const root = resolve(spacesRoot(homeDir))
  const target = resolve(root, cleanId)
  if (target !== root && !target.startsWith(root + sep)) {
    throw new Error(`空间路径越界：${id}`)
  }
  return target
}

function atomicWrite(filePath: string, content: string): void {
  const tmp = `${filePath}.${randomUUID().slice(0, 6)}.tmp`
  writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600 })
  renameSync(tmp, filePath)
}

function readJsonFile<T>(filePath: string, fallback: T): T {
  try {
    if (!existsSync(filePath)) return fallback
    return JSON.parse(readFileSync(filePath, 'utf8')) as T
  } catch {
    return fallback
  }
}

function normalizeDataObject(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>
  }
  return {}
}

function listSnapshotsInDir(dir: string): SpaceSnapshotMeta[] {
  const snapDir = join(dir, 'snapshots')
  if (!existsSync(snapDir)) return []
  const out: SpaceSnapshotMeta[] = []
  for (const name of readdirSync(snapDir)) {
    const match = /^v(\d+)\.html$/.exec(name)
    if (!match) continue
    const version = Number(match[1])
    if (!Number.isFinite(version)) continue
    const meta = readJsonFile<Partial<SpaceSnapshotMeta>>(join(snapDir, `v${version}.meta.json`), {})
    out.push({
      version,
      createdAt: typeof meta.createdAt === 'number' ? meta.createdAt : Date.now(),
      ...(typeof meta.note === 'string' && meta.note.trim() ? { note: meta.note.trim() } : {}),
    })
  }
  return out.sort((a, b) => b.version - a.version)
}

function saveSnapshot(dir: string, version: number, html: string, note?: string): SpaceSnapshotMeta[] {
  const snapDir = join(dir, 'snapshots')
  if (!existsSync(snapDir)) mkdirSync(snapDir, { recursive: true })
  atomicWrite(join(snapDir, `v${version}.html`), html)
  const meta: SpaceSnapshotMeta = {
    version,
    createdAt: Date.now(),
    ...(note?.trim() ? { note: note.trim().slice(0, 120) } : {}),
  }
  atomicWrite(join(snapDir, `v${version}.meta.json`), JSON.stringify(meta, null, 2))

  const all = listSnapshotsInDir(dir)
  for (const stale of all.slice(MAX_SNAPSHOTS)) {
    try {
      rmSync(join(snapDir, `v${stale.version}.html`), { force: true })
      rmSync(join(snapDir, `v${stale.version}.meta.json`), { force: true })
    } catch {
      // ignore cleanup error
    }
  }
  return listSnapshotsInDir(dir)
}

export function listSpaces(homeDir = config.home): SpaceSummary[] {
  const root = spacesRoot(homeDir)
  const out: SpaceSummary[] = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const dir = join(root, entry.name)
    const manifest = readJsonFile<SpaceSummary | null>(join(dir, 'manifest.json'), null)
    if (!manifest || !manifest.id || !manifest.name) continue
    const snaps = listSnapshotsInDir(dir)
    out.push({
      ...manifest,
      snapshotCount: snaps.length,
    })
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt)
}

export function getSpaceBundle(id: string, homeDir = config.home): SpaceBundle | null {
  let dir: string
  try {
    dir = spaceDir(id, homeDir)
  } catch {
    return null
  }
  const manifestPath = join(dir, 'manifest.json')
  if (!existsSync(manifestPath)) return null
  const manifest = readJsonFile<SpaceSummary | null>(manifestPath, null)
  if (!manifest || !manifest.id) return null
  const htmlPath = join(dir, 'index.html')
  const html = existsSync(htmlPath) ? readFileSync(htmlPath, 'utf8') : ''
  const data = normalizeDataObject(readJsonFile<unknown>(join(dir, 'data.json'), {}))
  const snapshots = listSnapshotsInDir(dir)
  return {
    space: {
      ...manifest,
      snapshotCount: snapshots.length,
    },
    html,
    data,
    snapshots,
  }
}

export function exportAllSpaceBundles(homeDir = config.home): SpaceBundle[] {
  return listSpaces(homeDir)
    .map((s) => getSpaceBundle(s.id, homeDir))
    .filter((b): b is SpaceBundle => Boolean(b))
}

export interface UpsertSpaceOptions extends UpsertSpaceBody {
  scheduleId?: string | null
}

export function upsertSpace(input: UpsertSpaceOptions, homeDir = config.home): SpaceBundle {
  const id = sanitizeSpaceId(input.id)
  const dir = spaceDir(id, homeDir)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })

  const existing = getSpaceBundle(id, homeDir)
  const now = Date.now()

  const name = (input.name ?? existing?.space.name ?? '').trim()
  if (!name) throw new Error('空间名称 name 不能为空')

  const nextHtml = input.html !== undefined ? String(input.html) : (existing?.html ?? '')
  if (!nextHtml.trim()) {
    throw new Error('首次创建空间必须提供完整的 index.html 内容')
  }
  if (Buffer.byteLength(nextHtml, 'utf8') > MAX_HTML_BYTES) {
    throw new Error(`空间 HTML 体积超过上限（最大 ${Math.round(MAX_HTML_BYTES / 1024)} KB）`)
  }

  const nextData =
    input.data !== undefined ? normalizeDataObject(input.data) : (existing?.data ?? {})
  const dataJson = JSON.stringify(nextData, null, 2)
  if (Buffer.byteLength(dataJson, 'utf8') > MAX_DATA_BYTES) {
    throw new Error(`空间 data.json 体积超过上限（最大 ${Math.round(MAX_DATA_BYTES / 1024)} KB）`)
  }

  let snapshots = existing?.snapshots ?? []
  let nextVersion = existing ? existing.space.version : 1
  if (existing && input.html !== undefined && existing.html.trim() && existing.html !== nextHtml) {
    snapshots = saveSnapshot(dir, existing.space.version, existing.html, input.note)
    nextVersion = existing.space.version + 1
  } else if (existing && input.html === undefined) {
    nextVersion = existing.space.version
  }

  const accentCandidate = (input.accent ?? existing?.space.accent ?? 'blue').trim().toLowerCase()
  const accent = VALID_ACCENTS.has(accentCandidate) ? accentCandidate : 'blue'

  const summary: SpaceSummary = {
    id,
    name: name.slice(0, 60),
    description: (input.description ?? existing?.space.description ?? '').trim().slice(0, 240),
    icon: (input.icon ?? existing?.space.icon ?? 'sparkles').trim() || 'sparkles',
    accent,
    ...(input.summary !== undefined
      ? input.summary.trim()
        ? { summary: input.summary.trim().slice(0, 120) }
        : {}
      : existing?.space.summary
        ? { summary: existing.space.summary }
        : {}),
    ...(input.badge !== undefined
      ? input.badge.trim()
        ? { badge: input.badge.trim().slice(0, 40) }
        : {}
      : existing?.space.badge
        ? { badge: existing.space.badge }
        : {}),
    autoRefreshCron:
      input.autoRefreshCron !== undefined
        ? (input.autoRefreshCron?.trim() || null)
        : (existing?.space.autoRefreshCron ?? null),
    autoRefreshPrompt:
      input.autoRefreshPrompt !== undefined
        ? (input.autoRefreshPrompt?.trim() || null)
        : (existing?.space.autoRefreshPrompt ?? null),
    scheduleId:
      input.scheduleId !== undefined ? input.scheduleId : (existing?.space.scheduleId ?? null),
    version: nextVersion,
    snapshotCount: snapshots.length,
    createdAt: existing?.space.createdAt ?? now,
    updatedAt: now,
    dataUpdatedAt: input.data !== undefined ? now : (existing?.space.dataUpdatedAt ?? now),
  }

  atomicWrite(join(dir, 'index.html'), nextHtml)
  atomicWrite(join(dir, 'data.json'), dataJson)
  atomicWrite(join(dir, 'manifest.json'), JSON.stringify(summary, null, 2))

  return {
    space: summary,
    html: nextHtml,
    data: nextData,
    snapshots,
  }
}

export function updateSpaceData(
  id: string,
  dataPatch: Record<string, unknown>,
  opts?: { mode?: 'merge' | 'replace'; summary?: string; badge?: string },
  homeDir = config.home,
): SpaceBundle {
  const existing = getSpaceBundle(id, homeDir)
  if (!existing) throw new Error(`空间不存在：${id}`)
  const dir = spaceDir(id, homeDir)
  const mode = opts?.mode === 'replace' ? 'replace' : 'merge'
  const cleanPatch = normalizeDataObject(dataPatch)
  const nextData = mode === 'replace' ? cleanPatch : { ...existing.data, ...cleanPatch }
  const dataJson = JSON.stringify(nextData, null, 2)
  if (Buffer.byteLength(dataJson, 'utf8') > MAX_DATA_BYTES) {
    throw new Error(`空间 data.json 体积超过上限（最大 ${Math.round(MAX_DATA_BYTES / 1024)} KB）`)
  }

  const now = Date.now()
  const nextSummary: SpaceSummary = {
    ...existing.space,
    ...(opts?.summary !== undefined
      ? opts.summary.trim()
        ? { summary: opts.summary.trim().slice(0, 120) }
        : {}
      : {}),
    ...(opts?.badge !== undefined
      ? opts.badge.trim()
        ? { badge: opts.badge.trim().slice(0, 40) }
        : {}
      : {}),
    updatedAt: now,
    dataUpdatedAt: now,
  }
  if (opts?.summary !== undefined && !opts.summary.trim()) {
    delete nextSummary.summary
  }
  if (opts?.badge !== undefined && !opts.badge.trim()) {
    delete nextSummary.badge
  }

  atomicWrite(join(dir, 'data.json'), dataJson)
  atomicWrite(join(dir, 'manifest.json'), JSON.stringify(nextSummary, null, 2))

  return {
    space: nextSummary,
    html: existing.html,
    data: nextData,
    snapshots: existing.snapshots,
  }
}

export function rollbackSpace(id: string, targetVersion?: number, homeDir = config.home): SpaceBundle {
  const existing = getSpaceBundle(id, homeDir)
  if (!existing) throw new Error(`空间不存在：${id}`)
  if (existing.snapshots.length === 0) {
    throw new Error(`空间「${existing.space.name}」暂无可回滚的历史版本`)
  }
  const dir = spaceDir(id, homeDir)
  const chosen =
    targetVersion !== undefined
      ? existing.snapshots.find((s) => s.version === targetVersion)
      : existing.snapshots[0]
  if (!chosen) {
    throw new Error(`未找到版本号 v${targetVersion} 的历史快照`)
  }
  const snapFile = join(dir, 'snapshots', `v${chosen.version}.html`)
  if (!existsSync(snapFile)) {
    throw new Error(`历史快照文件缺失：v${chosen.version}`)
  }
  const restoredHtml = readFileSync(snapFile, 'utf8')
  const snapshots = saveSnapshot(
    dir,
    existing.space.version,
    existing.html,
    `回滚至 v${chosen.version} 前自动备份`,
  )
  const now = Date.now()
  const nextSummary: SpaceSummary = {
    ...existing.space,
    version: existing.space.version + 1,
    snapshotCount: snapshots.length,
    updatedAt: now,
  }
  atomicWrite(join(dir, 'index.html'), restoredHtml)
  atomicWrite(join(dir, 'manifest.json'), JSON.stringify(nextSummary, null, 2))

  return {
    space: nextSummary,
    html: restoredHtml,
    data: existing.data,
    snapshots,
  }
}

export function deleteSpace(id: string, homeDir = config.home): SpaceSummary | null {
  const existing = getSpaceBundle(id, homeDir)
  if (!existing) return null
  const dir = spaceDir(id, homeDir)
  rmSync(dir, { recursive: true, force: true })
  return existing.space
}

export function mergeStandaloneSpaceBundle(bundle: SpaceBundle, homeDir = config.home): SpaceBundle | null {
  if (!bundle?.space?.id || !bundle.space.name || !bundle.html?.trim()) return null
  const id = sanitizeSpaceId(bundle.space.id)
  const cur = getSpaceBundle(id, homeDir)
  if (cur && cur.space.updatedAt >= bundle.space.updatedAt) {
    return null
  }
  return upsertSpace(
    {
      id,
      name: bundle.space.name,
      description: bundle.space.description,
      icon: bundle.space.icon,
      accent: bundle.space.accent,
      summary: bundle.space.summary,
      badge: bundle.space.badge,
      html: bundle.html,
      data: bundle.data,
      autoRefreshCron: bundle.space.autoRefreshCron,
      autoRefreshPrompt: bundle.space.autoRefreshPrompt,
      note: '来自手机单机模式自动合并',
    },
    homeDir,
  )
}
