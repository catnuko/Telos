import { spawn } from 'node:child_process'
import { lookup } from 'node:dns/promises'
import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { config } from './config'
import followUpPolicy from '../shared/followups.cjs'
import { getAttachmentById, MAX_UPLOAD_BYTES, saveChatImage } from './attachments'
import type {
  Attachment,
  BlockerCode,
  CostTier,
  GenerativeUIPayload,
  Resource,
  ResourceKind,
  RunAgent,
  Schedule,
  Session,
  SpaceBundle,
  SpaceSummary,
  Task,
  TaskAllocation,
  TaskPhase,
  UpdateSpaceDataBody,
  UpsertSpaceBody,
} from '../shared/protocol'
import { guardBrowserAction, browserAct, browserClose, browserOpen, browserScreenshot, type BrowserActAction } from './browser'
import { callExternalTool, probeExternalServer } from './mcp-client'
import type { ToolSchema } from './provider'
import { maskResourceSecret } from './resource-secrets'
import { getExternalServerById, recordExternalProbe } from './settings'

export interface ToolResult {
  text: string
  attachments?: Attachment[]
  ui?: GenerativeUIPayload
}

export interface SubagentTaskInput {
  title: string
  objective: string
  /** 可选：跨物理设备执行时指定远程设备资源 ID（如 dev-xxxx） */
  targetDeviceId?: string
}

export interface ToolContext {
  sessionId: string
  runId: string
  workspace: string
  agent?: RunAgent
  isBackground?: boolean
  signal?: AbortSignal
  requestApproval(input: {
    tool: string
    title: string
    detail: string
    ui?: GenerativeUIPayload
    alwaysAsk?: boolean
  }): Promise<boolean>
  createTask(input: {
    title: string
    objective: string
    parentId?: string | null
    resourceId?: string | null
    allocation?: TaskAllocation | null
  }): Task
  updateTask(input: {
    id: string
    phase?: TaskPhase
    resourceId?: string | null
    allocation?: TaskAllocation | null
    blockerCode?: BlockerCode | null
    blockerNote?: string | null
  }): Task
  listTasks(phase?: TaskPhase): Task[]
  listResources(kind?: ResourceKind): Array<{
    id: string
    kind: ResourceKind
    categoryLabel?: string
    icon?: string
    fields?: Record<string, string>
    name: string
    description: string
    content?: string
    envName?: string
    hasSecret?: boolean
    secretMask?: string
    tags: string[]
    costTier?: CostTier
    online: boolean
  }>
  readResource(id: string): Resource | null
  createResource(input: {
    kind: ResourceKind
    categoryLabel?: string
    icon?: string
    fields?: Record<string, string>
    name: string
    description: string
    content?: string
    envName?: string
    secret?: string
    tags?: string[]
    needsApproval?: boolean
  }): Resource
  updateResource(
    id: string,
    patch: {
      kind?: ResourceKind
      categoryLabel?: string
      icon?: string
      fields?: Record<string, string>
      name?: string
      description?: string
      content?: string
      envName?: string
      secret?: string
      tags?: string[]
      online?: boolean
      needsApproval?: boolean
    },
  ): Resource
  deleteResource(id: string): void
  getInjectedResourceEnv(): Record<string, string>
  readSkill(id: string): string
  readPersona(target: string): string
  writePersona(
    target: string,
    content: string,
    mode?: 'replace' | 'append',
  ): { canonical: string; bytes: number; assistantName: string }
  searchPersona(query: string): Array<{ target: string; snippet: string }>
  spawnSubagents(tasks: SubagentTaskInput[]): Promise<string>
  listSchedules(): Schedule[]
  createSchedule(input: {
    name: string
    prompt: string
    cron: string
    enabled?: boolean
  }): Schedule
  updateSchedule(
    id: string,
    patch: { name?: string; prompt?: string; cron?: string; enabled?: boolean },
  ): Schedule
  deleteSchedule(id: string): void
  listSpaces(): SpaceSummary[]
  getSpaceBundle(id: string): SpaceBundle | null
  upsertSpace(input: UpsertSpaceBody): SpaceBundle
  updateSpaceData(id: string, body: UpdateSpaceDataBody): SpaceBundle
  rollbackSpace(id: string, version?: number): SpaceBundle
  deleteSpace(id: string): boolean
  listSideChats(): Array<{
    id: string
    title: string
    updatedAt: number
    messageCount: number
    lastPreview: string
  }>
  createSideChat(input: {
    title: string
    initialMessage?: string
    promptToRun?: string
  }): Session
}

export interface ToolDef extends ToolSchema {
  effect: 'read' | 'write'
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>
}

const TASK_PHASES: TaskPhase[] = ['pending', 'running', 'blocked', 'completed', 'cancelled']
const BLOCKERS: BlockerCode[] = ['needs_human', 'resource_offline', 'budget_exhausted', 'error']
const RESOURCE_KIND_LABELS: Record<string, string> = {
  model: '单元模型的资源',
  api_key: 'API Key',
  device: '远程电脑设备的资源',
  skill: '技能以及工作流处理方法',
  mcp: '连接器',
  tool: '工具',
  agent: '子代理配置',
  database: '数据库连接',
  webhook: '通知与机器人',
  bookmark: '站点与账号入口',
  dataset: '数据集与知识源',
  prompt_template: '提示词与模板',
  cloud_storage: '云存储资源',
}

function labelForResource(kind: string, categoryLabel?: string): string {
  const clean = typeof categoryLabel === 'string' ? categoryLabel.trim() : ''
  if (clean) return clean
  return RESOURCE_KIND_LABELS[kind] ?? kind
}

function extractDynamicFields(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k.trim()
    if (!key || v === null || v === undefined) continue
    const val = String(v).trim()
    if (val) out[key] = val
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function schema(props: Record<string, unknown>, required: string[] = []): Record<string, unknown> {
  return { type: 'object', properties: props, required, additionalProperties: false }
}

function str(v: unknown, field: string, required = true): string {
  if (typeof v !== 'string' || (required && !v.trim())) throw new Error(`参数 ${field} 必须是非空字符串`)
  return v
}

function safePath(workspace: string, input: string): string {
  const wsRoot = resolve(workspace)
  const target = isAbsolute(input) ? resolve(input) : resolve(wsRoot, input)
  const rel = relative(wsRoot, target)
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`路径越界：${input} 不在工作区 ${workspace} 内`)
  }
  if (existsSync(wsRoot)) {
    const realRoot = realpathSync(wsRoot)
    let probe = target
    while (!existsSync(probe)) {
      const parent = dirname(probe)
      if (parent === probe) break
      probe = parent
    }
    if (existsSync(probe)) {
      const realProbe = realpathSync(probe)
      const realRel = relative(realRoot, realProbe)
      if (realRel === '..' || realRel.startsWith(`..${sep}`) || isAbsolute(realRel)) {
        throw new Error(`路径越界（符号链接指向工作区外部）：${input}`)
      }
    }
  }
  return target
}

function isBlockedInternalIp(ipRaw: string): boolean {
  const ip = ipRaw.trim().toLowerCase().replace(/^::ffff:/, '')
  const ver = isIP(ip)
  if (ver === 4) {
    const p = ip.split('.').map(Number)
    if (p[0] === 0 || p[0] === 10 || p[0] === 127) return true
    if (p[0] === 169 && p[1] === 254) return true
    if (p[0] === 172 && p[1]! >= 16 && p[1]! <= 31) return true
    if (p[0] === 192 && p[1] === 168) return true
    if (p[0] === 100 && p[1]! >= 64 && p[1]! <= 127) return true
    return false
  }
  if (ver === 6) {
    if (ip === '::' || ip === '::1') return true
    if (ip.startsWith('fe80:') || ip.startsWith('fc') || ip.startsWith('fd')) return true
    return false
  }
  return false
}

async function assertPublicFetchTarget(parsed: URL): Promise<void> {
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error(`安全拦截：web_fetch 不允许直接请求本机或内网地址（${host}）`)
  }
  if (isIP(host)) {
    if (isBlockedInternalIp(host)) {
      throw new Error(`安全拦截：web_fetch 不允许请求私有或元数据网段（${host}）`)
    }
    return
  }
  const records = await lookup(host, { all: true })
  for (const rec of records) {
    if (isBlockedInternalIp(rec.address)) {
      throw new Error(`安全拦截：目标域名解析指向私有或回环地址（${host} -> ${rec.address}）`)
    }
  }
}

async function fetchPublic(url: string, externalSignal?: AbortSignal): Promise<Response> {
  let current = new URL(url)
  const timeout = AbortSignal.timeout(15_000)
  const signal = externalSignal ? AbortSignal.any([timeout, externalSignal]) : timeout
  for (let hop = 0; hop < 5; hop++) {
    if (!['http:', 'https:'].includes(current.protocol) || current.username || current.password) {
      throw new Error('仅支持不含账号密码的 HTTP/HTTPS 地址')
    }
    await assertPublicFetchTarget(current)
    const response = await fetch(current.toString(), {
      headers: { 'user-agent': 'Telos/' + config.version },
      redirect: 'manual',
      signal,
    })
    if (response.ok) return response
    await response.body?.cancel()
    const location = response.headers.get('location')
    if (response.status < 300 || response.status >= 400 || !location) {
      throw new Error('HTTP ' + response.status + ' ' + response.statusText)
    }
    current = new URL(location, current)
  }
  throw new Error('重定向次数过多')
}

async function chatImage(source: string, workspace: string): Promise<Attachment> {
  const tooLarge = '单张图片不能超过 10 MB'
  if (/^https?:\/\//i.test(source)) {
    const response = await fetchPublic(source)
    if (!response.body) throw new Error('图片内容为空')
    if (Number(response.headers.get('content-length')) > MAX_UPLOAD_BYTES) {
      await response.body.cancel()
      throw new Error(tooLarge)
    }
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > MAX_UPLOAD_BYTES) throw new Error(tooLarge)
        chunks.push(value)
      }
    } finally {
      await reader.cancel().catch(() => {})
    }
    return saveChatImage(basename(new URL(source).pathname), Buffer.concat(chunks, size))
  }
  const id = source.match(/^(?:\/api\/attachments\/)?(att_[\w-]+)$/)?.[1]
  const existing = id ? getAttachmentById(id) : null
  if (id && !existing) throw new Error('找不到图片附件')
  const target = safePath(workspace, existing?.workspacePath ?? source)
  const info = await stat(target)
  if (!info.isFile()) throw new Error('请选择图片文件')
  if (info.size > MAX_UPLOAD_BYTES) throw new Error(tooLarge)
  return saveChatImage(existing?.name ?? basename(target), await readFile(target), existing ?? undefined)
}

function runShell(
  command: string, cwd: string, timeoutMs: number, extraEnv?: Record<string, string>, signal?: AbortSignal,
): Promise<string> {
  const isWin = process.platform === 'win32'
  const file = isWin ? 'powershell.exe' : '/bin/bash'
  const args = isWin ? ['-NoProfile', '-NonInteractive', '-Command', command] : ['-lc', command]
  const env = extraEnv && Object.keys(extraEnv).length > 0 ? { ...process.env, ...extraEnv } : process.env
  return new Promise((resolvePromise, reject) => {
    if (signal?.aborted) { reject(new Error('已取消')); return }
    const child = spawn(file, args, { cwd, env, windowsHide: true, detached: !isWin, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    let bytes = 0
    let failure: Error | undefined
    const terminate = (reason: string) => {
      if (failure) return
      failure = new Error(reason)
      // Kill the process group, not just bash; a long-running CLI often has children.
      try {
        if (!isWin && child.pid) process.kill(-child.pid, 'SIGKILL')
        else child.kill('SIGKILL')
      } catch { child.kill('SIGKILL') }
    }
    const onAbort = () => terminate('已取消终端命令')
    const timer = setTimeout(() => terminate('终端命令超时'), timeoutMs)
    signal?.addEventListener('abort', onAbort, { once: true })
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort) }
    const append = (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > 4 * 1024 * 1024) terminate('终端输出超出限制')
      else output += chunk.toString()
    }
    child.stdout.on('data', append)
    child.stderr.on('data', append)
    child.once('error', error => { cleanup(); reject(error) })
    child.once('close', code => {
      cleanup()
      const out = output.trim()
      if (failure) reject(failure)
      else if (code !== 0) reject(new Error(out || `命令退出：${code}`))
      else resolvePromise(out || '(无输出)')
    })
  })
}

async function execBashTool(args: Record<string, unknown>, ctx: ToolContext, toolName: string): Promise<ToolResult> {
  const command = str(args.command, 'command')
  const cwd = args.cwd ? safePath(ctx.workspace, str(args.cwd, 'cwd')) : ctx.workspace
  const timeoutMs =
    typeof args.timeoutMs === 'number' && Number.isFinite(args.timeoutMs) && args.timeoutMs > 0
      ? Math.min(300_000, Math.round(args.timeoutMs))
      : 120_000
  const ok = await ctx.requestApproval({
    tool: toolName,
    title: '执行本机终端命令',
    detail: `${command}\n\ncwd: ${cwd}`,
  })
  if (!ok) throw new Error('用户拒绝执行命令')
  const out = await runShell(command, cwd, timeoutMs, ctx.getInjectedResourceEnv(), ctx.signal)
  return { text: out.slice(0, 12_000) }
}

/* ── 原子实操工具（主脑与子代理共享，零二道贩子损耗） ────────── */

export const coreExecutionTools: ToolDef[] = [
  {
    name: 'bash',
    description:
      '在本机工作区内执行一条 shell 命令（macOS/Linux 用 bash，Windows 用 PowerShell）并返回输出。可用于文件处理、Python/Node 脚本执行、系统信息查询与本地工作流；不要运行阻塞式交互程序。',
    effect: 'write',
    parameters: schema(
      {
        command: { type: 'string', description: '要执行的命令字符串' },
        cwd: { type: 'string', description: '可选：相对工作区的子目录，默认工作区根目录' },
        timeoutMs: { type: 'number', description: '可选：超时毫秒数，默认 120000，最大 300000' },
      },
      ['command'],
    ),
    run(args, ctx) {
      return execBashTool(args, ctx, 'bash')
    },
  },
  {
    name: 'fs_list',
    description: '列出本机工作区内某个目录的文件与子目录（含大小，只读免审批）。',
    effect: 'read',
    parameters: schema({ path: { type: 'string', description: '相对工作区的路径，默认 .' } }),
    async run(args, ctx) {
      const target = safePath(ctx.workspace, args.path ? str(args.path, 'path') : '.')
      const entries = await readdir(target, { withFileTypes: true })
      if (!entries.length) return { text: '（空目录）' }
      const rows = await Promise.all(
        entries.slice(0, 100).map(async (e) => {
          const full = resolve(target, e.name)
          if (e.isDirectory()) return `${e.name}/`
          const info = await stat(full).catch(() => null)
          return `${e.name} (${info ? info.size : 0}B)`
        }),
      )
      return { text: rows.join('\n') }
    },
  },
  {
    name: 'fs_read',
    description: '读取本机工作区内的文本文件内容（只读免审批，默认最多 32KB；也可读取 system/system_prompt.md）。',
    effect: 'read',
    parameters: schema({ path: { type: 'string' }, maxBytes: { type: 'number' } }, ['path']),
    async run(args, ctx) {
      const target = safePath(ctx.workspace, str(args.path, 'path'))
      const limit = typeof args.maxBytes === 'number' ? Math.min(args.maxBytes, 256 * 1024) : 32 * 1024
      const buf = await readFile(target)
      const text = buf.subarray(0, limit).toString('utf8')
      return { text: buf.length > limit ? `${text}\n…（已截断，文件共 ${buf.length}B）` : text }
    },
  },
  {
    name: 'fs_write',
    description: '在本机工作区内创建或覆盖写入文本文件。',
    effect: 'write',
    parameters: schema({ path: { type: 'string' }, content: { type: 'string' } }, ['path', 'content']),
    async run(args, ctx) {
      const target = safePath(ctx.workspace, str(args.path, 'path'))
      const content = str(args.content, 'content', false)
      const ok = await ctx.requestApproval({
        tool: 'fs_write',
        title: `写入 ${relative(ctx.workspace, target)}`,
        detail: `${content.length} 字符，目标：${target}`,
      })
      if (!ok) throw new Error('用户拒绝写入')
      mkdirSync(dirname(target), { recursive: true })
      await writeFile(target, content, 'utf8')
      return { text: `已写入 ${relative(ctx.workspace, target)}（${content.length} 字符）` }
    },
  },
  {
    name: 'web_fetch',
    description: '快速抓取公开静态网页并返回纯文本（最多 12KB）。遇到需要 JS 渲染或登录态的动态页面请用 browser_open。',
    effect: 'read',
    parameters: schema({ url: { type: 'string' } }, ['url']),
    async run(args, ctx) {
      const res = await fetchPublic(str(args.url, 'url').trim(), ctx.signal)
      const raw = await res.text()
      const plain = raw
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
      return { text: plain.slice(0, 12_000) || '(页面无文本内容)' }
    },
  },
  {
    name: 'browser_open',
    description:
      '用当前浏览器配置 直接打开任意 HTTP/HTTPS 网页或搜索结果页（保留登录态、支持动态 JS/SPA），返回页面正文及带确定性 @eN 引用的无障碍可交互元素快照。',
    effect: 'read',
    parameters: schema({ url: { type: 'string', description: '完整 http/https 网页地址' } }, ['url']),
    async run(args, ctx) {
      const text = await browserOpen(str(args.url, 'url'), ctx)
      return { text }
    },
  },
  {
    name: 'browser_act',
    description:
      '基于无障碍快照中的 @eN 引用（如 "@e1"）精准操控实时浏览器：支持 click（点击 @eN 或文字）、fill（清空并填入输入框，完美支持 React/Vue 表单）、select（选择下拉框）、key（按键）、scroll（滚动）、wait（等待文本或渲染）、snapshot/read（重新获取最新 @eN 快照）。遇到登录墙或二次验证时提示用户打开「实时浏览器」接管操作。new_tab 的 text 为网址，switch_tab 的 text 为 tabs 返回的标签，upload/download 需指定 ref 和 path。',
    effect: 'write',
    parameters: schema(
      {
        action: {
          type: 'string',
          enum: [
            'snapshot',
            'click',
            'fill',
            'select',
            'wait',
            'click_text',
            'click_selector',
            'click_xy',
            'type',
            'key',
            'scroll',
            'read','back','forward','reload','new_tab','switch_tab','close_tab','tabs','upload','download',
          ],
          description:
            '推荐优先用 click（配 ref="@eN"）和 fill（配 ref="@eN" + text）；页面变化后用 snapshot 刷新 @eN 引用',
        },
        path: { type:'string',description:'上传或下载文件的工作区相对路径' },
        ref: { type: 'string', description: '快照中的元素引用，如 "@e1" 或 "e1"（强烈推荐优先使用）' },
        text: { type: 'string', description: 'fill/type 要填写的文本、select 的选项名、wait 等待出现的文字，或 click_text 的目标文字' },
        selector: { type: 'string', description: '可选：备用 CSS 选择器（优先用 ref）' },
        xRatio: { type: 'number', description: 'click_xy 的横向比例坐标（0~1）' },
        yRatio: { type: 'number', description: 'click_xy 的纵向比例坐标（0~1）' },
        key: { type: 'string', description: 'key 操作的按键名，如 Enter、Tab、Escape、Backspace、ArrowDown' },
        deltaY: { type: 'number', description: 'scroll 的纵向像素偏移，正数向下、负数向上，默认 480' },
        waitMs: { type: 'number', description: 'wait 操作等待毫秒数（默认 1500，上限 6000）' },
        submit: { type: 'boolean', description: 'fill/type 输入后是否自动按回车提交' },
      },
      ['action'],
    ),
    async run(args, ctx) {
      const action = str(args.action, 'action') as BrowserActAction
      const guard=guardBrowserAction(ctx)
      const browsing = ['read', 'tabs', 'snapshot', 'scroll', 'wait', 'new_tab', 'switch_tab']
      if (!browsing.includes(action)) {
        const ok = await ctx.requestApproval({
          tool: 'browser_act', alwaysAsk: true,
          title: `浏览器操作：${action}${typeof args.ref === 'string' ? ` (${args.ref})` : ''}`,
          detail: JSON.stringify(args, null, 2),
        })
        if (!ok) throw new Error('用户拒绝浏览器交互操作')
      }
      guard()
      const file=action==='upload'||action==='download'?safePath(ctx.workspace,str(args.path,'path')):undefined
      if(file && action==='download' && existsSync(file)) throw Error('请指定未使用的文件名')
      const text = await browserAct({
        file,
        action,
        ...(typeof args.ref === 'string' ? { ref: args.ref } : {}),
        ...(typeof args.selector === 'string' ? { selector: args.selector } : {}),
        ...(typeof args.text === 'string' ? { text: args.text } : {}),
        ...(typeof args.xRatio === 'number' ? { xRatio: args.xRatio } : {}),
        ...(typeof args.yRatio === 'number' ? { yRatio: args.yRatio } : {}),
        ...(typeof args.key === 'string' ? { key: args.key } : {}),
        ...(typeof args.deltaY === 'number' ? { deltaY: args.deltaY } : {}),
        ...(typeof args.waitMs === 'number' ? { waitMs: args.waitMs } : {}),
        ...(typeof args.submit === 'boolean' ? { submit: args.submit } : {}),
      }, ctx)
      return { text }
    },
  },
  {
    name: 'browser_close',
    description: '网页查阅或自动化操作完成后主动释放当前浏览器任务页面，释放内存并节省流量。',
    effect: 'read',
    parameters: schema({}, []),
    async run(_args, ctx) {
      const text = await browserClose(ctx)
      return { text }
    },
  },
  {
    name: 'browser_screenshot',
    description: '用真实浏览器打开网页并保存 PNG 截图到工作区指定路径。',
    effect: 'write',
    parameters: schema(
      {
        url: { type: 'string', description: '完整 http/https 网页地址' },
        path: { type: 'string', description: '相对工作区的输出路径，如 screenshots/page.png' },
        width: { type: 'number', description: '可选：视口宽度，默认 1440' },
        height: { type: 'number', description: '兼容参数，保持任务页面实际比例' },
      },
      ['url', 'path'],
    ),
    async run(args, ctx) {
      const url = str(args.url, 'url')
      const target = safePath(ctx.workspace, str(args.path, 'path'))
      const ok = await ctx.requestApproval({
        tool: 'browser_screenshot', alwaysAsk: true,
        title: `网页截图到 ${relative(ctx.workspace, target)}`,
        detail: `URL: ${url}\n输出：${target}`,
      })
      if (!ok) throw new Error('用户拒绝网页截图')
      await browserScreenshot(
        url,
        target,
        typeof args.width === 'number' ? args.width : 1440,
        typeof args.height === 'number' ? args.height : 900, ctx,
      )
      return { text: `已保存网页截图：${relative(ctx.workspace, target)}` }
    },
  },
  {
    name: 'mcp_list_tools',
    description: '查看某个已连接的远程物理设备（dev-*）或外部 MCP 服务（mcp-*）上有哪些可调用工具。',
    effect: 'read',
    parameters: schema(
      { resourceId: { type: 'string', description: '远程设备或外部 MCP 服务的资源 id（如 dev-xxxx / mcp-xxxx）' } },
      ['resourceId'],
    ),
    async run(args) {
      const id = str(args.resourceId, 'resourceId')
      const server = getExternalServerById(id)
      if (!server) throw new Error(`未找到远程设备 / 外部服务：${id}`)
      if (!server.enabled) throw new Error(`该资源已停用：${server.name}`)
      let tools = server.tools ?? []
      if (!tools.length) {
        const probe = await probeExternalServer(server)
        recordExternalProbe(id, probe)
        if (!probe.ok) throw new Error(probe.error ?? '探测失败')
        tools = probe.tools
      }
      if (!tools.length) return { text: `${server.name} 在线，但未暴露任何工具。` }
      return {
        text: `${server.name}（${tools.length} 个工具）：\n${tools
          .map((t) => `- ${t.name}${t.description ? `：${t.description.slice(0, 120)}` : ''}`)
          .join('\n')}`,
      }
    },
  },
  {
    name: 'mcp_call',
    description: '调用已连接的远程物理设备（如公司电脑、云服务器 dev-*）或外部 MCP 服务上的指定工具。',
    effect: 'write',
    parameters: schema(
      {
        resourceId: { type: 'string', description: '远程设备或外部 MCP 服务的资源 id' },
        toolName: { type: 'string', description: '工具名称' },
        arguments: { type: 'object', description: '传给该工具的 JSON 参数对象' },
      },
      ['resourceId', 'toolName'],
    ),
    async run(args, ctx) {
      const id = str(args.resourceId, 'resourceId')
      const toolName = str(args.toolName, 'toolName')
      const server = getExternalServerById(id)
      if (!server) throw new Error(`未找到远程设备 / 外部服务：${id}`)
      if (!server.enabled) throw new Error(`该资源已停用：${server.name}`)
      const toolArgs =
        args.arguments && typeof args.arguments === 'object' && !Array.isArray(args.arguments)
          ? (args.arguments as Record<string, unknown>)
          : {}
      if (server.needsApproval) {
        const ok = await ctx.requestApproval({
          tool: 'mcp_call',
          title: `调用「${server.name}」的 ${toolName}`,
          detail: `目标：${server.url}\n工具：${toolName}\n参数：${JSON.stringify(toolArgs, null, 2)}`,
        })
        if (!ok) throw new Error('用户拒绝调用外部资源')
      }
      const text = await callExternalTool(server, toolName, toolArgs)
      return { text }
    },
  },
]

/* ── 主脑专属协调、记忆、跨设备/并行子代理与定时工具 ────────── */

export const mainOnlyTools: ToolDef[] = [
  {
    name: 'follow_up',
    description: '管理主动跟进。track 新建或更新，close 结束。用相同简短 topic 关联后续回复。track 必填 known（已知）、missing（待确认）、hours（多少小时后复查），有对应事务时带 taskId。只有重要、临期或受阻才标 important。',
    effect: 'write',
    parameters: schema({
      action: { type: 'string', enum: ['track', 'close'] }, topic: { type: 'string' },
      known: { type: 'string' }, missing: { type: 'string' }, hours: { type: 'number' },
      important: { type: 'boolean' }, taskId: { type: 'string' },
    }, ['action', 'topic']),
    async run(args) {
      const error = followUpPolicy.validate(args)
      if (error) throw new Error(error)
      // The successful tool event itself is the durable record, also synced to iOS.
      return { text: args.action === 'close' ? '已结束跟进' : '已记录，届时仅在值得询问时主动联系' }
    },
  },
  {
    name: 'send_image',
    description: '把一张图片附到当前聊天的最终回复，支持 PNG/JPEG/GIF/WebP，单张最大 10 MB。多张请分别调用。只发送用户需要的图片。',
    effect: 'write',
    parameters: schema({
      source: { type: 'string', description: '图片的工作区路径、公开 HTTP/HTTPS 图片直链，或已有附件 ID（att_ 开头）。不要传 Base64。' },
    }, ['source']),
    async run(args, ctx) {
      const image = await chatImage(str(args.source, 'source').trim(), ctx.workspace)
      return { text: '已附上图片 ' + image.name + '，最终回复无需重复链接。', attachments: [image] }
    },
  },
  {
    name: 'memory_read',
    description:
      '读取个人灵魂、身份、主人画像、长期记忆或人脉/群组关系档案（SOUL.md / IDENTITY.md / USER.md / MEMORY.md / CUSTOM_PROMPT.md / AGENTS.md / PROACTIVE_PREFERENCES.md / people/<姓名>.md / groups/<名称>.md）。',
    effect: 'read',
    parameters: schema(
      {
        target: {
          type: 'string',
          description: '档案路径，如 MEMORY.md、USER.md、SOUL.md、people/张三.md 或 groups/家庭群.md',
        },
      },
      ['target'],
    ),
    async run(args, ctx) {
      return { text: ctx.readPersona(str(args.target, 'target')) }
    },
  },
  {
    name: 'memory_write',
    description:
      '创建、覆盖更新或追加个人灵魂、身份、主人画像、长期记忆或人脉/群组档案（SOUL.md / IDENTITY.md / USER.md / MEMORY.md / AGENTS.md / PROACTIVE_PREFERENCES.md / people/<姓名>.md / groups/<名称>.md）。用于持久化跨对话有价值的信息，不记临时命令流水账。',
    effect: 'write',
    parameters: schema(
      {
        target: {
          type: 'string',
          description: '目标档案，如 MEMORY.md、USER.md、SOUL.md、IDENTITY.md、people/李四.md、groups/研发组.md',
        },
        content: { type: 'string', description: '要写入或追加的 Markdown 内容' },
        mode: {
          type: 'string',
          enum: ['replace', 'append'],
          description: 'replace 覆盖整篇（修正旧事实/消解冲突时使用，默认）；append 追加到末尾',
        },
      },
      ['target', 'content'],
    ),
    async run(args, ctx) {
      const mode = args.mode === 'append' ? 'append' : 'replace'
      const res = ctx.writePersona(str(args.target, 'target'), str(args.content, 'content'), mode)
      return { text: `已更新档案 ${res.canonical}（${res.bytes} 字节）` }
    },
  },
  {
    name: 'memory_search',
    description: '按关键词在全部个人档案（USER/MEMORY/SOUL 等）、人脉群组图谱（people/、groups/）与已沉淀技能中快速检索相关记忆片段。',
    effect: 'read',
    parameters: schema({ query: { type: 'string', description: '检索关键词，多个词用空格分隔' } }, ['query']),
    async run(args, ctx) {
      const hits = ctx.searchPersona(str(args.query, 'query'))
      if (!hits.length) return { text: '未在个人记忆与人脉档案中检索到匹配条目。' }
      return {
        text: hits.map((h) => `- [${h.target}] ${h.snippet}`).join('\n'),
      }
    },
  },
  {
    name: 'skill_read',
    description: '读取一条已沉淀技能的正文（SOP 步骤与避坑经验）。',
    effect: 'read',
    parameters: schema({ id: { type: 'string', description: '技能 id，例如 skl-grok-bot-discovery' } }, ['id']),
    async run(args, ctx) {
      return { text: ctx.readSkill(str(args.id, 'id')) }
    },
  },
  {
    name: 'resource_list',
    description:
      '查看统一资源库中当前已登记的全部动态资源（既含 model / api_key / device / skill 等常用类型，也含任意对话动态定义的新类型，如 database / webhook / bookmark / dataset 等）。',
    effect: 'read',
    parameters: schema({
      kind: { type: 'string', description: '可选：按资源类型标识筛选（如 model、api_key、device、skill、database 等）' },
    }),
    async run(args, ctx) {
      const filterKind = typeof args.kind === 'string' && args.kind.trim() ? args.kind.trim().toLowerCase() : undefined
      const resources = ctx.listResources(filterKind)
      if (!resources.length) {
        return {
          text: '当前资源库为空。在对话中识别到任何可复用资源（单元模型、API Key、远程电脑、技能工作流，或数据库、通知机器人、常用站点等任意新类型）时，可调用 resource_create 弹出卡片询问用户并创建。',
        }
      }
      return {
        text: resources
          .map((r) => {
            const cat = labelForResource(r.kind, r.categoryLabel)
            const envTag = r.envName ? ` | env:$${r.envName}` : ''
            const secTag = r.hasSecret ? ` (${r.secretMask ?? '已加密存储'})` : ''
            const fieldSummary =
              r.fields && Object.keys(r.fields).length
                ? ` | ${Object.entries(r.fields)
                    .slice(0, 3)
                    .map(([k, v]) => `${k}=${v}`)
                    .join(', ')}`
                : ''
            return `- ${r.id} | ${r.kind} (${cat}) | ${r.name}${r.online ? '' : '（已停用/离线）'}${envTag}${secTag}${fieldSummary} | ${r.description}`
          })
          .join('\n'),
      }
    },
  },
  {
    name: 'resource_read',
    description: '读取某条统一资源的完整配置、动态字段（fields）、规格说明或工作流正文（绝不返回明文密钥）。',
    effect: 'read',
    parameters: schema({ id: { type: 'string', description: '资源 ID，如 res-xxxx' } }, ['id']),
    async run(args, ctx) {
      const id = str(args.id, 'id')
      const res = ctx.readResource(id)
      if (!res) throw new Error(`未找到资源：${id}`)
      const fieldLines =
        res.fields && Object.keys(res.fields).length
          ? ['动态字段:', ...Object.entries(res.fields).map(([k, v]) => `  - ${k}: ${v}`)].join('\n')
          : ''
      const lines = [
        `ID: ${res.id}`,
        `类型: ${res.kind}（${labelForResource(res.kind, res.categoryLabel)}）`,
        `名称: ${res.name}`,
        `状态: ${res.online ? '启用/在线' : '停用/离线'}`,
        `简介: ${res.description}`,
        fieldLines,
        res.envName ? `注入环境变量: $${res.envName}（在 bash 工具中可直接读取）` : '',
        res.hasSecret ? `加密凭据: ${res.secretMask ?? '已存入系统保险箱'}` : '',
        res.tags.length ? `标签: ${res.tags.join(', ')}` : '',
        res.content ? `\n--- 详细规格 / 工作流内容 ---\n${res.content}` : '',
      ].filter(Boolean)
      return { text: lines.join('\n') }
    },
  },
  {
    name: 'resource_create',
    description:
      '向用户询问并动态创建一条统一资源。支持开放式动态类型：既可使用常用基类（model 单元模型、api_key API Key、device 远程电脑设备、skill 技能与工作流），也可根据语境动态定义任意新类型（如 database 数据库连接、webhook 通知机器人、bookmark 常用站点、dataset 数据源、prompt_template 模板等），通过 categoryLabel 定义中文分类名、fields 定义专属结构化字段。调用后会在聊天流生成原生 Generative UI 资源确认卡，用户确认后原地变为可交互资源小卡片。',
    effect: 'write',
    parameters: schema(
      {
        kind: {
          type: 'string',
          description: '开放式资源类型英文标识（如 model、api_key、device、skill，或任意自定义新类型如 database、webhook、bookmark、dataset、cloud_storage 等）',
        },
        categoryLabel: {
          type: 'string',
          description: '该资源类型的中文分类显示名（如「单元模型的资源」「API Key」「远程电脑设备的资源」「技能以及工作流处理方法」「数据库连接」「通知机器人」等，资源页将按此动态分组）',
        },
        icon: {
          type: 'string',
          description: '可选：图标语义提示（如 cpu、key、desktop、sparkles、database、bell、globe、folder、doc、cloud、terminal、link）',
        },
        fields: {
          type: 'object',
          additionalProperties: { type: 'string' },
          description: '可选：随该资源类型动态定义的结构化键值属性对象，如 {"地址": "db.local:5432", "数据库": "prod"} 或 {"Base URL": "...", "Model": "..."}',
        },
        name: { type: 'string', description: '简洁清晰的资源名称' },
        description: { type: 'string', description: '一句话说明该资源的用途与适用场景' },
        content: {
          type: 'string',
          description: '可选：结构化详情或 Markdown 正文（如调用说明、SSH 配置、SQL/接口约定或分步工作流 SOP）',
        },
        envName: {
          type: 'string',
          description: '可选：注入终端命令的大写环境变量名（如 DEEPSEEK_API_KEY），便于脚本通过 $ENV_NAME 安全读取',
        },
        secret: {
          type: 'string',
          description: '可选：需加密保存的 API Key、密码或 Token（加密存入系统保险箱，绝不明文落盘或回显）',
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：简短标签列表',
        },
        needsApproval: {
          type: 'boolean',
          description: '可选：后续敏感操作是否需要审批',
        },
      },
      ['kind', 'name', 'description'],
    ),
    async run(args, ctx) {
      const rawKind = str(args.kind, 'kind').trim().toLowerCase().replace(/\s+/g, '_')
      const categoryLabel = labelForResource(
        rawKind,
        typeof args.categoryLabel === 'string' ? args.categoryLabel : undefined,
      )
      const icon = typeof args.icon === 'string' && args.icon.trim() ? args.icon.trim() : undefined
      const fields = extractDynamicFields(args.fields)
      const name = str(args.name, 'name').trim()
      const description = str(args.description, 'description').trim()
      const content = typeof args.content === 'string' && args.content.trim() ? args.content.trim() : undefined
      const envName = typeof args.envName === 'string' && args.envName.trim() ? args.envName.trim() : undefined
      const secret = typeof args.secret === 'string' && args.secret.trim() ? args.secret.trim() : undefined
      const masked = secret ? maskResourceSecret(secret) : undefined
      const tags = Array.isArray(args.tags)
        ? args.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
        : undefined

      const fieldPreview =
        fields && Object.keys(fields).length
          ? Object.entries(fields)
              .map(([k, v]) => `${k}：${v}`)
              .join('\n')
          : ''

      const previewLines = [
        `分类：${categoryLabel} (${rawKind})`,
        `名称：${name}`,
        `用途：${description}`,
        fieldPreview,
        envName ? `环境变量：$${envName}` : '',
        masked ? `加密凭据：${masked}（确认后存入保险箱）` : '',
        content ? `正文摘要：${content.slice(0, 220)}${content.length > 220 ? '…' : ''}` : '',
      ].filter(Boolean)

      const proposedSnapshot = {
        kind: rawKind,
        categoryLabel,
        ...(icon ? { icon } : {}),
        name,
        description,
        ...(fields ? { fields } : {}),
        ...(envName ? { envName } : {}),
        ...(masked ? { hasSecret: true, secretMask: masked } : {}),
        ...(content ? { contentPreview: content.slice(0, 220) } : {}),
        online: true,
      }

      const ok = await ctx.requestApproval({
        tool: 'resource_create',
        title: `是否创建「${categoryLabel}」资源：${name}？`,
        detail: previewLines.join('\n'),
        ui: {
          kind: 'resource_card',
          action: 'proposed',
          resource: proposedSnapshot,
        },
        alwaysAsk: true,
      })
      if (!ok) throw new Error('用户拒绝创建该资源')

      const created = ctx.createResource({
        kind: rawKind,
        categoryLabel,
        ...(icon ? { icon } : {}),
        ...(fields ? { fields } : {}),
        name,
        description,
        ...(content ? { content } : {}),
        ...(envName ? { envName } : {}),
        ...(secret ? { secret } : {}),
        ...(tags ? { tags } : {}),
        ...(typeof args.needsApproval === 'boolean' ? { needsApproval: args.needsApproval } : {}),
      })
      return {
        text: `已创建「${created.categoryLabel ?? categoryLabel}」资源 ${created.id}「${created.name}」${created.envName ? `（环境变量 $${created.envName} 已就绪）` : ''}`,
        ui: {
          kind: 'resource_card',
          action: 'created',
          resource: {
            id: created.id,
            kind: created.kind,
            categoryLabel: created.categoryLabel ?? categoryLabel,
            ...(created.icon ? { icon: created.icon } : {}),
            name: created.name,
            description: created.description,
            ...(created.fields ? { fields: created.fields } : {}),
            ...(created.envName ? { envName: created.envName } : {}),
            ...(created.hasSecret ? { hasSecret: true, secretMask: created.secretMask } : {}),
            ...(created.content ? { contentPreview: created.content.slice(0, 220) } : {}),
            online: created.online,
          },
        },
      }
    },
  },
  {
    name: 'resource_update',
    description: '修改已登记资源的名称、描述、动态类型（kind / categoryLabel / icon）、动态字段（fields）、正文（content）、环境变量名、加密密钥或启用状态，并在聊天流附上最新资源卡片。',
    effect: 'write',
    parameters: schema(
      {
        id: { type: 'string', description: '要修改的资源 ID' },
        kind: { type: 'string', description: '可选：新的动态资源类型标识' },
        categoryLabel: { type: 'string', description: '可选：新的中文分类名称' },
        icon: { type: 'string', description: '可选：新的图标语义提示' },
        fields: {
          type: 'object',
          additionalProperties: { type: 'string' },
          description: '可选：更新后的动态键值属性（传空对象可清空）',
        },
        name: { type: 'string' },
        description: { type: 'string' },
        content: { type: 'string', description: '更新后的规格详情或工作流 SOP；传空字符串可清空' },
        envName: { type: 'string' },
        secret: { type: 'string', description: '新的密钥值（加密存储）；传空字符串可清除已保存密钥' },
        tags: { type: 'array', items: { type: 'string' } },
        online: { type: 'boolean', description: '启用（true）或停用（false）该资源' },
        needsApproval: { type: 'boolean' },
      },
      ['id'],
    ),
    async run(args, ctx) {
      const id = str(args.id, 'id')
      const hasFieldsArg = args.fields !== undefined && typeof args.fields === 'object' && !Array.isArray(args.fields)
      const updated = ctx.updateResource(id, {
        ...(typeof args.kind === 'string' && args.kind.trim() ? { kind: args.kind.trim() } : {}),
        ...(typeof args.categoryLabel === 'string' ? { categoryLabel: args.categoryLabel } : {}),
        ...(typeof args.icon === 'string' ? { icon: args.icon } : {}),
        ...(hasFieldsArg ? { fields: (extractDynamicFields(args.fields) ?? {}) } : {}),
        ...(typeof args.name === 'string' ? { name: args.name } : {}),
        ...(typeof args.description === 'string' ? { description: args.description } : {}),
        ...(typeof args.content === 'string' ? { content: args.content } : {}),
        ...(typeof args.envName === 'string' ? { envName: args.envName } : {}),
        ...(typeof args.secret === 'string' ? { secret: args.secret } : {}),
        ...(Array.isArray(args.tags)
          ? { tags: args.tags.filter((t): t is string => typeof t === 'string') }
          : {}),
        ...(typeof args.online === 'boolean' ? { online: args.online } : {}),
        ...(typeof args.needsApproval === 'boolean' ? { needsApproval: args.needsApproval } : {}),
      })
      return {
        text: `已更新资源 ${updated.id}「${updated.name}」（${updated.online ? '启用' : '停用'}）`,
        ui: {
          kind: 'resource_card',
          action: 'updated',
          resource: {
            id: updated.id,
            kind: updated.kind,
            categoryLabel: labelForResource(updated.kind, updated.categoryLabel),
            ...(updated.icon ? { icon: updated.icon } : {}),
            name: updated.name,
            description: updated.description,
            ...(updated.fields ? { fields: updated.fields } : {}),
            ...(updated.envName ? { envName: updated.envName } : {}),
            ...(updated.hasSecret ? { hasSecret: true, secretMask: updated.secretMask } : {}),
            ...(updated.content ? { contentPreview: updated.content.slice(0, 220) } : {}),
            online: updated.online,
          },
        },
      }
    },
  },
  {
    name: 'resource_delete',
    description: '从统一资源库中删除一条指定资源（并同步清除其关联的加密密钥）。',
    effect: 'write',
    parameters: schema({ id: { type: 'string', description: '要删除的资源 ID' } }, ['id']),
    async run(args, ctx) {
      const id = str(args.id, 'id')
      const existing = ctx.readResource(id)
      ctx.deleteResource(id)
      return { text: `已删除资源 ${id}${existing ? `「${existing.name}」` : ''}` }
    },
  },
  {
    name: 'spawn_subagents',
    description:
      '并发启动 1 个或多个子代理执行「互不干扰的多路并行任务」「跨物理设备（公司电脑/云服务器 dev-*）多步任务」或「超长链路独立重活」。日常单线本机操作请直接用 bash / fs_* / browser_* 自己完成，不要滥用子代理。子代理会自动继承近期对话摘要，使用当前默认模型。',
    effect: 'write',
    parameters: schema(
      {
        tasks: {
          type: 'array',
          description: '要并发执行的子任务列表（1~6 项，多项会真正并行运行）',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', description: '简短子任务标题，如「抓取竞品 A 定价」或「在公司电脑跑编译」' },
              objective: { type: 'string', description: '清晰的目标、预期产物与特殊约束' },
              targetDeviceId: {
                type: 'string',
                description: '可选：若该任务需在特定远程物理设备（如 dev-xxxx）上执行，填入该设备的 resourceId',
              },
            },
            required: ['title', 'objective'],
            additionalProperties: false,
          },
        },
      },
      ['tasks'],
    ),
    async run(args, ctx) {
      if (!Array.isArray(args.tasks) || args.tasks.length === 0) {
        throw new Error('参数 tasks 必须是非空数组')
      }
      const parsed: SubagentTaskInput[] = args.tasks.slice(0, 6).map((raw, idx) => {
        if (!raw || typeof raw !== 'object') throw new Error(`tasks[${idx}] 必须是对象`)
        const item = raw as Record<string, unknown>
        return {
          title: str(item.title, `tasks[${idx}].title`),
          objective: str(item.objective, `tasks[${idx}].objective`),
          ...(typeof item.targetDeviceId === 'string' && item.targetDeviceId.trim()
            ? { targetDeviceId: item.targetDeviceId.trim() }
            : {}),
        }
      })
      const beforeIds = new Set(ctx.listTasks().map((t) => t.id))
      const summary = await ctx.spawnSubagents(parsed)
      const createdTasks = ctx
        .listTasks()
        .filter((t) => !beforeIds.has(t.id))
        .reverse()
      return {
        text: summary,
        ...(createdTasks.length
          ? {
              ui: {
                kind: 'task_card',
                action: 'delegated',
                tasks: createdTasks.map((t) => ({
                  id: t.id,
                  title: t.title,
                  objective: t.objective,
                  phase: t.phase,
                })),
              },
            }
          : {}),
      }
    },
  },
  {
    name: 'schedule_list',
    description: '列出所有后台定时 / 持续追踪任务（含 cron、开关、下次触发时间与上次结果）。',
    effect: 'read',
    parameters: schema({}),
    async run(_args, ctx) {
      const list = ctx.listSchedules()
      if (!list.length) return { text: '当前没有定时任务。' }
      return {
        text: list
          .map(
            (s) =>
              `- ${s.id} | ${s.enabled ? '启用' : '暂停'} | cron="${s.cron}" | ${s.name} | 已跑 ${s.runCount} 次 (${s.lastStatus})`,
          )
          .join('\n'),
      }
    },
  },
  {
    name: 'schedule_create',
    description: '创建一个持久化后台定时 / 追踪任务（标准 5 位 cron，例如 "0 8 * * *" 每天 8 点，"*/30 * * * *" 每 30 分钟）。',
    effect: 'write',
    parameters: schema(
      {
        name: { type: 'string', description: '定时任务名称，如「每日早报」' },
        prompt: { type: 'string', description: '每次触发时要交给助手执行的完整自包含指令' },
        cron: { type: 'string', description: '标准 5 位 cron 表达式（分 时 日 月 周）' },
        enabled: { type: 'boolean', description: '是否立即启用，默认 true' },
      },
      ['name', 'prompt', 'cron'],
    ),
    async run(args, ctx) {
      const sc = ctx.createSchedule({
        name: str(args.name, 'name'),
        prompt: str(args.prompt, 'prompt'),
        cron: str(args.cron, 'cron'),
        enabled: typeof args.enabled === 'boolean' ? args.enabled : true,
      })
      return {
        text: `已创建定时任务 ${sc.id}「${sc.name}」（cron: ${sc.cron}，下次执行：${sc.nextRunAt ? new Date(sc.nextRunAt).toLocaleString('zh-CN') : '—'}）`,
        ui: {
          kind: 'schedule_card',
          action: 'created',
          schedule: {
            id: sc.id,
            name: sc.name,
            cron: sc.cron,
            enabled: sc.enabled,
            nextRunAt: sc.nextRunAt,
          },
        },
      }
    },
  },
  {
    name: 'schedule_update',
    description: '暂停、启用或修改某条后台定时任务。',
    effect: 'write',
    parameters: schema(
      {
        id: { type: 'string', description: '定时任务 id' },
        name: { type: 'string' },
        prompt: { type: 'string' },
        cron: { type: 'string' },
        enabled: { type: 'boolean' },
      },
      ['id'],
    ),
    async run(args, ctx) {
      const sc = ctx.updateSchedule(str(args.id, 'id'), {
        ...(typeof args.name === 'string' ? { name: args.name } : {}),
        ...(typeof args.prompt === 'string' ? { prompt: args.prompt } : {}),
        ...(typeof args.cron === 'string' ? { cron: args.cron } : {}),
        ...(typeof args.enabled === 'boolean' ? { enabled: args.enabled } : {}),
      })
      return {
        text: `已更新定时任务 ${sc.id}「${sc.name}」（${sc.enabled ? '启用' : '暂停'}，cron: ${sc.cron}）`,
        ui: {
          kind: 'schedule_card',
          action: 'updated',
          schedule: {
            id: sc.id,
            name: sc.name,
            cron: sc.cron,
            enabled: sc.enabled,
            nextRunAt: sc.nextRunAt,
          },
        },
      }
    },
  },
  {
    name: 'schedule_delete',
    description: '删除一条后台定时任务。',
    effect: 'write',
    parameters: schema({ id: { type: 'string', description: '定时任务 id' } }, ['id']),
    async run(args, ctx) {
      const id = str(args.id, 'id')
      ctx.deleteSchedule(id)
      return { text: `已删除定时任务 ${id}` }
    },
  },
  {
    name: 'task_create',
    description: '仅在用户要求长期跟踪某个多阶段目标或待办事项时建立看板记录；普通对话与单次实操不要调用。',
    effect: 'write',
    parameters: schema(
      {
        title: { type: 'string', description: '简短目标标题' },
        objective: { type: 'string', description: '完成标准' },
        parentId: { type: 'string' },
      },
      ['title', 'objective'],
    ),
    async run(args, ctx) {
      const task = ctx.createTask({
        title: str(args.title, 'title'),
        objective: str(args.objective, 'objective'),
        parentId: args.parentId ? str(args.parentId, 'parentId') : null,
      })
      return {
        text: `已登记事务 ${task.id}：${task.title}`,
        ui: {
          kind: 'task_card',
          action: 'created',
          tasks: [{ id: task.id, title: task.title, objective: task.objective, phase: task.phase }],
        },
      }
    },
  },
  {
    name: 'task_update',
    description: '更新长期目标或待办事项状态。',
    effect: 'write',
    parameters: schema(
      {
        id: { type: 'string', description: '任务 id' },
        phase: { type: 'string', enum: TASK_PHASES },
        blockerCode: { type: 'string', enum: BLOCKERS },
        blockerNote: { type: 'string' },
      },
      ['id'],
    ),
    async run(args, ctx) {
      if (args.phase !== undefined && !TASK_PHASES.includes(args.phase as TaskPhase)) {
        throw new Error(`非法 phase：${String(args.phase)}`)
      }
      if (args.blockerCode !== undefined && !BLOCKERS.includes(args.blockerCode as BlockerCode)) {
        throw new Error(`非法 blockerCode：${String(args.blockerCode)}`)
      }
      const task = ctx.updateTask({
        id: str(args.id, 'id'),
        phase: args.phase as TaskPhase | undefined,
        blockerCode: args.blockerCode as BlockerCode | undefined,
        blockerNote: args.blockerNote as string | undefined,
      })
      return {
        text: `已更新事务 ${task.id}：phase=${task.phase}`,
        ui: {
          kind: 'task_card',
          action: 'updated',
          tasks: [{ id: task.id, title: task.title, objective: task.objective, phase: task.phase }],
        },
      }
    },
  },
  {
    name: 'task_list',
    description: '查看当前登记的目标与子任务状态。',
    effect: 'read',
    parameters: schema({ phase: { type: 'string', enum: TASK_PHASES } }),
    async run(args, ctx) {
      const tasks = ctx.listTasks(args.phase as TaskPhase | undefined)
      if (!tasks.length) return { text: '当前没有登记的事务。' }
      const lines = tasks.map((t) => `- ${t.id} [${t.phase}] ${t.title}`)
      return { text: `${tasks.length} 条事务：\n${lines.join('\n')}` }
    },
  },
  {
    name: 'space_list',
    description: '列出「空间」Tab 中已创建的全部交互式个人 Web 空间（包含 id、名称、摘要、版本、定时刷新规则与数据更新时间）。',
    effect: 'read',
    parameters: schema({}),
    async run(_args, ctx) {
      const list = ctx.listSpaces()
      if (list.length === 0) {
        return { text: '当前「空间」Tab 尚未创建任何交互式应用。可直接调用 space_upsert 为用户量身打造。' }
      }
      const lines = list.map((s) => {
        const meta = [
          `id=${s.id}`,
          `v${s.version}`,
          s.autoRefreshCron ? `cron=${s.autoRefreshCron}` : null,
          s.summary ? `摘要: ${s.summary}` : null,
        ]
          .filter(Boolean)
          .join(' | ')
        return `- 「${s.name}」(${meta})：${s.description || '交互式个人空间'}`
      })
      return { text: `当前共有 ${list.length} 个空间：\n${lines.join('\n')}` }
    },
  },
  {
    name: 'space_read',
    description: '读取指定空间的元信息、最新 data.json 数据与历史快照列表；需要修改页面 UI 时可传 includeHtml=true 读取 index.html。',
    effect: 'read',
    parameters: schema(
      {
        id: { type: 'string', description: '空间 ID（如 spc-resource-ledger）' },
        includeHtml: { type: 'boolean', description: '是否一并返回当前 index.html 源码（默认 false，省 token）' },
      },
      ['id'],
    ),
    async run(args, ctx) {
      const id = str(args.id, 'id').trim()
      const bundle = ctx.getSpaceBundle(id)
      if (!bundle) throw new Error(`未找到空间：${id}`)
      const includeHtml = Boolean(args.includeHtml)
      const parts = [
        `空间「${bundle.space.name}」(${bundle.space.id}, v${bundle.space.version})`,
        bundle.space.summary ? `摘要：${bundle.space.summary}` : '',
        bundle.space.autoRefreshCron ? `自动刷新 Cron：${bundle.space.autoRefreshCron}` : '',
        bundle.snapshots.length
          ? `历史快照：${bundle.snapshots.map((s) => `v${s.version}${s.note ? `(${s.note})` : ''}`).join(', ')}`
          : '历史快照：暂无',
        `data.json：\n${JSON.stringify(bundle.data, null, 2)}`,
      ].filter(Boolean)
      if (includeHtml) {
        parts.push(`index.html：\n${bundle.html}`)
      }
      return { text: parts.join('\n\n') }
    },
  },
  {
    name: 'space_upsert',
    description:
      '创建或更新一个交互式个人 Web 空间（直接呈现在 iOS「空间」Tab，并自动在聊天流生成「打开空间」卡片）。更新 HTML 时会自动保存旧版本快照以防改坏；若传入 autoRefreshCron 与 autoRefreshPrompt 会自动挂载后台静默定时刷新任务。注意：index.html 必须单文件内联 CSS/JS，严禁外链 CDN 脚本，使用 --telos-* 视觉变量并通过 window.telos Bridge 读写 data.json 与触发刷新。',
    effect: 'write',
    parameters: schema(
      {
        id: { type: 'string', description: '可选：空间 ID（更新已有空间时必填；新建时可传英文 slug 如 resource-ledger 或留空自动生成）' },
        name: { type: 'string', description: '空间显示名称（如「个人资源台账」「订阅到期雷达」）' },
        description: { type: 'string', description: '简短描述该空间用途' },
        icon: { type: 'string', description: '可选：语义图标或 SF Symbol 名称（如 sparkles、server、chart、calendar、checklist、globe、bolt、shield、folder、creditcard）' },
        accent: { type: 'string', enum: ['cyan', 'blue', 'indigo', 'purple', 'green', 'amber', 'rose'], description: '可选：空间主题色' },
        summary: { type: 'string', description: '可选：显示在空间首页卡片上的实时摘要（如「共 45 项 · 2 项明日截止」）' },
        badge: { type: 'string', description: '可选：右上角状态小标签（如「每日自动刷新」「2 项临近」）' },
        html: { type: 'string', description: '完整自包含的单文件 index.html（新建必填，更新已有空间时若不改 UI 可省略）。禁止外链 CDN，推荐用 await window.telos.getData() 渲染数据并监听 telos:dataUpdated 事件。' },
        data: { type: 'object', description: '可选：该空间的结构化初始/更新数据（持久化到 data.json，与 UI 解耦）' },
        autoRefreshCron: { type: 'string', description: '可选：标准 5 位 Cron（如 "0 8 * * *" 每天早 8 点自动刷新）；传空字符串可取消自动刷新' },
        autoRefreshPrompt: { type: 'string', description: '可选：触发自动刷新或用户点击「立即刷新」时助手执行的采集与更新说明' },
        note: { type: 'string', description: '可选：本次修改备注（记入历史快照）' },
      },
      ['name'],
    ),
    async run(args, ctx) {
      const idArg = typeof args.id === 'string' && args.id.trim() ? args.id.trim() : undefined
      const existed = Boolean(idArg && ctx.getSpaceBundle(idArg))
      const bundle = ctx.upsertSpace({
        id: idArg,
        name: str(args.name, 'name'),
        ...(typeof args.description === 'string' ? { description: args.description } : {}),
        ...(typeof args.icon === 'string' ? { icon: args.icon } : {}),
        ...(typeof args.accent === 'string' ? { accent: args.accent } : {}),
        ...(typeof args.summary === 'string' ? { summary: args.summary } : {}),
        ...(typeof args.badge === 'string' ? { badge: args.badge } : {}),
        ...(typeof args.html === 'string' ? { html: args.html } : {}),
        ...(args.data && typeof args.data === 'object' && !Array.isArray(args.data)
          ? { data: args.data as Record<string, unknown> }
          : {}),
        ...(typeof args.autoRefreshCron === 'string' ? { autoRefreshCron: args.autoRefreshCron } : {}),
        ...(typeof args.autoRefreshPrompt === 'string' ? { autoRefreshPrompt: args.autoRefreshPrompt } : {}),
        ...(typeof args.note === 'string' ? { note: args.note } : {}),
      })
      const sp = bundle.space
      const isForeground = !ctx.isBackground && (ctx.agent ?? 'dispatcher') === 'dispatcher'
      return {
        text: `${existed ? '已更新' : '已创建'}空间「${sp.name}」（id=${sp.id}, v${sp.version}${sp.autoRefreshCron ? `, 自动刷新: ${sp.autoRefreshCron}` : ''}）`,
        ...(isForeground
          ? {
              ui: {
                kind: 'space_card' as const,
                action: existed ? ('updated' as const) : ('created' as const),
                title: sp.name,
                subtitle: sp.summary || sp.description,
                badge: sp.badge || `v${sp.version}`,
                icon: sp.icon,
                accent: sp.accent,
                space: {
                  id: sp.id,
                  name: sp.name,
                  description: sp.description,
                  icon: sp.icon,
                  accent: sp.accent,
                  summary: sp.summary,
                  badge: sp.badge,
                  version: sp.version,
                  autoRefreshCron: sp.autoRefreshCron,
                  dataUpdatedAt: sp.dataUpdatedAt,
                },
              },
            }
          : {}),
      }
    },
  },
  {
    name: 'space_update_data',
    description: '轻量更新指定空间的 data.json 数据与首页摘要（无需重写 index.html，也不会在主聊重复刷出空间小卡片），适合日常台账刷新、空间内按钮交互与定时自动刷新。',
    effect: 'write',
    parameters: schema(
      {
        id: { type: 'string', description: '空间 ID' },
        data: { type: 'object', description: '要合并或替换到 data.json 的 JSON 对象' },
        mode: { type: 'string', enum: ['merge', 'replace'], description: 'merge（默认，顶层合并）或 replace（整体替换）' },
        summary: { type: 'string', description: '可选：同步更新空间首页卡片上的实时摘要文字' },
        badge: { type: 'string', description: '可选：同步更新空间卡片状态徽章' },
      },
      ['id', 'data'],
    ),
    async run(args, ctx) {
      const id = str(args.id, 'id').trim()
      if (!args.data || typeof args.data !== 'object' || Array.isArray(args.data)) {
        throw new Error('data 必须是 JSON 对象')
      }
      const mode = args.mode === 'replace' ? 'replace' : 'merge'
      const bundle = ctx.updateSpaceData(id, {
        data: args.data as Record<string, unknown>,
        mode,
        ...(typeof args.summary === 'string' ? { summary: args.summary } : {}),
        ...(typeof args.badge === 'string' ? { badge: args.badge } : {}),
      })
      const sp = bundle.space
      // 仅更新 data.json 与实时绑定的现有空间摘要，绝不重复向聊天流刷出新的 space_card
      return {
        text: `已刷新空间「${sp.name}」（${sp.id}）的 data.json${sp.summary ? `，当前摘要：${sp.summary}` : ''}`,
      }
    },
  },
  {
    name: 'space_rollback',
    description: '将指定空间的界面（index.html）回滚到之前的历史快照版本，防止迭代修改把页面改坏。',
    effect: 'write',
    parameters: schema(
      {
        id: { type: 'string', description: '空间 ID' },
        version: { type: 'number', description: '可选：要恢复的目标版本号，留空则回滚到最近一次快照' },
      },
      ['id'],
    ),
    async run(args, ctx) {
      const id = str(args.id, 'id').trim()
      const version = typeof args.version === 'number' ? args.version : undefined
      const bundle = ctx.rollbackSpace(id, version)
      const sp = bundle.space
      const isForeground = !ctx.isBackground && (ctx.agent ?? 'dispatcher') === 'dispatcher'
      return {
        text: `已将空间「${sp.name}」（${sp.id}）回滚恢复并发布为 v${sp.version}`,
        ...(isForeground
          ? {
              ui: {
                kind: 'space_card' as const,
                action: 'updated' as const,
                title: sp.name,
                subtitle: sp.summary || sp.description,
                badge: `已回滚至 v${sp.version}`,
                icon: sp.icon,
                accent: sp.accent,
                space: {
                  id: sp.id,
                  name: sp.name,
                  description: sp.description,
                  icon: sp.icon,
                  accent: sp.accent,
                  summary: sp.summary,
                  badge: sp.badge,
                  version: sp.version,
                  autoRefreshCron: sp.autoRefreshCron,
                  dataUpdatedAt: sp.dataUpdatedAt,
                },
              },
            }
          : {}),
      }
    },
  },
  {
    name: 'space_delete',
    description: '删除一个不再需要的空间（同时自动清理它关联的自动刷新定时任务）。',
    effect: 'write',
    parameters: schema(
      {
        id: { type: 'string', description: '要删除的空间 ID' },
      },
      ['id'],
    ),
    async run(args, ctx) {
      const id = str(args.id, 'id').trim()
      const ok = ctx.deleteSpace(id)
      if (!ok) throw new Error(`未找到空间：${id}`)
      return { text: `已删除空间 ${id}` }
    },
  },
  {
    name: 'side_chat_list',
    description: '列出当前已有的全部「旁聊」（平行分支对话，不含主聊），包含旁聊 ID、标题、消息数与最近摘要，避免重复创建同名旁聊。',
    effect: 'read',
    parameters: schema({}),
    async run(_args, ctx) {
      const list = ctx.listSideChats()
      if (list.length === 0) {
        return { text: '当前还没有任何旁聊，主聊是唯一活跃会话。可直接调用 side_chat_create 为用户创建新旁聊。' }
      }
      const lines = list.map(
        (s) =>
          `- 「${s.title}」(id=${s.id}, ${s.messageCount} 条消息)${s.lastPreview ? `：${s.lastPreview}` : ''}`,
      )
      return { text: `当前共有 ${list.length} 个旁聊：\n${lines.join('\n')}` }
    },
  },
  {
    name: 'side_chat_create',
    description:
      '为用户自主创建一个新的「旁聊」（平行独立分支会话，不会冲刷当前主聊上下文），并在当前对话流生成一张一键「进入旁聊」交互卡片。可传入 initialMessage 作为新旁聊的开场背景说明，或传入 promptToRun 让助手立即在该新旁聊中启动思考并给出首轮回复。',
    effect: 'write',
    parameters: schema(
      {
        title: {
          type: 'string',
          description: '旁聊标题（简明清晰，如「日本关西行程规划」「论文实验对比」「周末菜单灵感」）',
        },
        initialMessage: {
          type: 'string',
          description: '可选：写入新旁聊首条助手开场说明或上下文摘要（不需要立即跑长任务时使用）',
        },
        promptToRun: {
          type: 'string',
          description: '可选：创建旁聊后立即在该新旁聊中自动启动处理的任务指令（传入后助手会在新旁聊里直接生成首轮回复）',
        },
      },
      ['title'],
    ),
    async run(args, ctx) {
      const title = str(args.title, 'title').trim() || '新旁聊'
      const initialMessage =
        typeof args.initialMessage === 'string' && args.initialMessage.trim()
          ? args.initialMessage.trim()
          : undefined
      const promptToRun =
        typeof args.promptToRun === 'string' && args.promptToRun.trim()
          ? args.promptToRun.trim()
          : undefined
      const side = ctx.createSideChat({ title, initialMessage, promptToRun })
      const preview = initialMessage || (promptToRun ? `正在围绕「${title}」准备首轮内容…` : '已承接近期对话 · 点击进入旁聊')
      const isForeground = !ctx.isBackground && (ctx.agent ?? 'dispatcher') === 'dispatcher'
      return {
        text: `已创建旁聊「${side.title}」（id=${side.id}）${promptToRun ? '，并已在该旁聊中启动首轮回复' : ''}`,
        ...(isForeground
          ? {
              ui: {
                kind: 'side_chat_card' as const,
                action: 'created' as const,
                title: side.title,
                subtitle: preview,
                badge: promptToRun ? '已在旁聊展开' : '新旁聊',
                icon: 'bubble.left.and.bubble.right.fill',
                accent: 'indigo',
                sideChat: {
                  id: side.id,
                  title: side.title,
                  preview,
                },
              },
            }
          : {}),
      }
    },
  },
  {
    name: 'render_ui_card',
    description:
      '在聊天流中动态生成一张原生 SwiftUI 交互式 Generative UI 小卡片（免审批即时渲染）。适用于展示结构化概览指标（metrics）、参数对比清单（items）、状态面板，或给用户提供可一键点选回复的快捷操作按钮（actions）。注意：resource_create / task_create / schedule_create 已自带专属实体卡片，无需重复调用本工具。',
    effect: 'read',
    parameters: schema(
      {
        title: { type: 'string', description: '卡片主标题' },
        subtitle: { type: 'string', description: '可选：简短副标题' },
        badge: { type: 'string', description: '可选：右上角小徽章文字，如「方案对比」「系统体检」「待选择」' },
        icon: {
          type: 'string',
          description: '可选：图标语义名（如 sparkles、cpu、chart、check、bolt、globe、folder、shield、bell）',
        },
        accent: {
          type: 'string',
          enum: ['cyan', 'blue', 'indigo', 'purple', 'green', 'amber', 'rose'],
          description: '可选：毛玻璃卡片主题色调',
        },
        body: { type: 'string', description: '可选：卡片补充说明文字' },
        metrics: {
          type: 'array',
          description: '可选：2~4 个核心指标色块',
          items: {
            type: 'object',
            properties: {
              label: { type: 'string' },
              value: { type: 'string' },
              trend: { type: 'string', description: '可选：变化趋势或小字备注' },
            },
            required: ['label', 'value'],
            additionalProperties: false,
          },
        },
        items: {
          type: 'array',
          description: '可选：结构化键值行或要点列表',
          items: {
            type: 'object',
            properties: {
              label: { type: 'string' },
              value: { type: 'string' },
              hint: { type: 'string' },
            },
            required: ['label', 'value'],
            additionalProperties: false,
          },
        },
        actions: {
          type: 'array',
          description: '可选：1~4 个可点击交互按钮，用户点击后会将 prompt 作为消息直接发回对话推进下一步',
          items: {
            type: 'object',
            properties: {
              label: { type: 'string', description: '按钮显示文字，如「采用方案 A」「立即清理」' },
              prompt: { type: 'string', description: '用户点击该按钮后发送给助手的明确指令' },
              style: { type: 'string', enum: ['primary', 'secondary', 'destructive'] },
            },
            required: ['label', 'prompt'],
            additionalProperties: false,
          },
        },
      },
      ['title'],
    ),
    async run(args) {
      const title = str(args.title, 'title').trim()
      const metrics = Array.isArray(args.metrics)
        ? args.metrics
            .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
            .slice(0, 4)
            .map((m) => ({
              label: String(m.label ?? '').trim(),
              value: String(m.value ?? '').trim(),
              ...(typeof m.trend === 'string' && m.trend.trim() ? { trend: m.trend.trim() } : {}),
            }))
            .filter((m) => m.label && m.value)
        : undefined
      const items = Array.isArray(args.items)
        ? args.items
            .filter((it): it is Record<string, unknown> => Boolean(it && typeof it === 'object'))
            .slice(0, 10)
            .map((it) => ({
              label: String(it.label ?? '').trim(),
              value: String(it.value ?? '').trim(),
              ...(typeof it.hint === 'string' && it.hint.trim() ? { hint: it.hint.trim() } : {}),
            }))
            .filter((it) => it.label && it.value)
        : undefined
      const actions = Array.isArray(args.actions)
        ? args.actions
            .filter((ac): ac is Record<string, unknown> => Boolean(ac && typeof ac === 'object'))
            .slice(0, 4)
            .map((ac) => ({
              label: String(ac.label ?? '').trim(),
              prompt: String(ac.prompt ?? '').trim(),
              ...(ac.style === 'primary' || ac.style === 'secondary' || ac.style === 'destructive'
                ? { style: ac.style as 'primary' | 'secondary' | 'destructive' }
                : {}),
            }))
            .filter((ac) => ac.label && ac.prompt)
        : undefined

      return {
        text: `已在聊天流渲染动态交互卡片「${title}」`,
        ui: {
          kind: 'custom_card',
          title,
          ...(typeof args.subtitle === 'string' && args.subtitle.trim() ? { subtitle: args.subtitle.trim() } : {}),
          ...(typeof args.badge === 'string' && args.badge.trim() ? { badge: args.badge.trim() } : {}),
          ...(typeof args.icon === 'string' && args.icon.trim() ? { icon: args.icon.trim() } : {}),
          ...(typeof args.accent === 'string' && args.accent.trim() ? { accent: args.accent.trim() } : {}),
          ...(typeof args.body === 'string' && args.body.trim() ? { body: args.body.trim() } : {}),
          ...(metrics?.length ? { metrics } : {}),
          ...(items?.length ? { items } : {}),
          ...(actions?.length ? { actions } : {}),
        },
      }
    },
  },
]

/** 全能主脑完整工具集 */
export const mainTools: ToolDef[] = [...coreExecutionTools, ...mainOnlyTools]

/** 兼容旧导入名 */
export const dispatcherTools: ToolDef[] = mainTools
export const workerTools: ToolDef[] = coreExecutionTools

/** 跨远程设备子代理精简工具集（避免把远程任务误执行在本机 shell） */
const REMOTE_DEVICE_TOOL_NAMES = new Set(['mcp_list_tools', 'mcp_call', 'fs_list', 'fs_read'])
export const remoteDeviceSubagentTools: ToolDef[] = coreExecutionTools.filter((t) => REMOTE_DEVICE_TOOL_NAMES.has(t.name))
