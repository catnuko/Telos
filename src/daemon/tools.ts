import { execFile } from 'node:child_process'
import { lookup } from 'node:dns/promises'
import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { config } from './config'
import type {
  BlockerCode,
  BudgetPreset,
  CostTier,
  ResourceKind,
  Schedule,
  Task,
  TaskAllocation,
  TaskPhase,
} from '../shared/protocol'
import { browserAct, browserOpen, browserScreenshot } from './browser'
import { callExternalTool, probeExternalServer } from './mcp-client'
import type { ToolSchema } from './provider'
import { getExternalServerById, recordExternalProbe } from './settings'

export interface ToolResult {
  text: string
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
  requestApproval(input: { tool: string; title: string; detail: string }): Promise<boolean>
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
    name: string
    description: string
    tags: string[]
    costTier?: CostTier
    online: boolean
  }>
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
    budgetPreset?: BudgetPreset | null
  }): Schedule
  updateSchedule(
    id: string,
    patch: { name?: string; prompt?: string; cron?: string; enabled?: boolean; budgetPreset?: BudgetPreset | null },
  ): Schedule
  deleteSchedule(id: string): void
}

export interface ToolDef extends ToolSchema {
  effect: 'read' | 'write'
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>
}

const TASK_PHASES: TaskPhase[] = ['pending', 'running', 'blocked', 'completed', 'cancelled']
const BLOCKERS: BlockerCode[] = ['needs_human', 'resource_offline', 'budget_exhausted', 'error']
const RESOURCE_KINDS: ResourceKind[] = ['model', 'agent', 'tool', 'skill', 'mcp', 'device']
const BUDGET_PRESETS: BudgetPreset[] = ['saver', 'balanced', 'max']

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

function runShell(command: string, cwd: string, timeoutMs: number): Promise<string> {
  const isWin = process.platform === 'win32'
  const file = isWin ? 'powershell.exe' : '/bin/bash'
  const args = isWin ? ['-NoProfile', '-NonInteractive', '-Command', command] : ['-lc', command]
  return new Promise((resolvePromise, reject) => {
    execFile(
      file,
      args,
      { cwd, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        const out = `${stdout}${stderr}`.trim()
        if (error) {
          reject(new Error(out || error.message))
          return
        }
        resolvePromise(out || '(无输出)')
      },
    )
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
  const out = await runShell(command, cwd, timeoutMs)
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
    async run(args) {
      const url = str(args.url, 'url').trim()
      let parsed: URL
      try {
        parsed = new URL(url)
      } catch {
        throw new Error(`非法 URL：${url}`)
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error(`仅支持 http/https 协议：${parsed.protocol}`)
      }
      await assertPublicFetchTarget(parsed)
      let currentUrl = parsed
      let res: Response | null = null
      for (let hop = 0; hop < 5; hop++) {
        res = await fetch(currentUrl.toString(), {
          headers: { 'user-agent': `Telos/${config.version}` },
          redirect: 'manual',
          signal: AbortSignal.timeout(15_000),
        })
        if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
          currentUrl = new URL(res.headers.get('location')!, currentUrl)
          if (currentUrl.protocol !== 'http:' && currentUrl.protocol !== 'https:') {
            throw new Error(`重定向至不支持的协议：${currentUrl.protocol}`)
          }
          await assertPublicFetchTarget(currentUrl)
          continue
        }
        break
      }
      if (!res) throw new Error('请求未返回响应')
      if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`)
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
      '用本机持久化真实浏览器打开并渲染网页（保留登录态、支持动态 JS/SPA），画面实时同步到用户界面的「实时浏览器」视窗，返回标题、正文与可交互元素。',
    effect: 'read',
    parameters: schema({ url: { type: 'string', description: '完整 http/https 网页地址' } }, ['url']),
    async run(args) {
      const text = await browserOpen(str(args.url, 'url'))
      return { text }
    },
  },
  {
    name: 'browser_act',
    description:
      '在已打开的实时浏览器页面中点击、输入、按键、滚动或重新读取页面（遇到登录墙或验证码时，提示用户点开「实时浏览器 → 接管操作」完成后交还）。',
    effect: 'write',
    parameters: schema(
      {
        action: {
          type: 'string',
          enum: ['click_text', 'click_selector', 'click_xy', 'type', 'key', 'scroll', 'read'],
          description: '操作类型：按可见文字点击 / 按 CSS 选择器点击 / 按比例坐标点击 / 输入文本 / 按键 / 滚动 / 读取最新页面',
        },
        text: { type: 'string', description: 'click_text 的目标文字，或 type 要输入的文本' },
        selector: { type: 'string', description: 'click_selector 的 CSS 选择器' },
        xRatio: { type: 'number', description: 'click_xy 的横向比例坐标（0~1）' },
        yRatio: { type: 'number', description: 'click_xy 的纵向比例坐标（0~1）' },
        key: { type: 'string', description: 'key 操作的按键名，如 Enter、Tab、Escape、Backspace、ArrowDown' },
        deltaY: { type: 'number', description: 'scroll 的纵向像素偏移，正数向下、负数向上，默认 420' },
        submit: { type: 'boolean', description: 'type 输入后是否自动按回车提交' },
      },
      ['action'],
    ),
    async run(args, ctx) {
      const action = str(args.action, 'action') as
        | 'click_selector'
        | 'click_text'
        | 'click_xy'
        | 'type'
        | 'key'
        | 'scroll'
        | 'read'
      if (action !== 'read' && action !== 'scroll') {
        const ok = await ctx.requestApproval({
          tool: 'browser_act',
          title: `浏览器操作：${action}`,
          detail: JSON.stringify(args, null, 2),
        })
        if (!ok) throw new Error('用户拒绝浏览器交互操作')
      }
      const text = await browserAct({
        action,
        ...(typeof args.selector === 'string' ? { selector: args.selector } : {}),
        ...(typeof args.text === 'string' ? { text: args.text } : {}),
        ...(typeof args.xRatio === 'number' ? { xRatio: args.xRatio } : {}),
        ...(typeof args.yRatio === 'number' ? { yRatio: args.yRatio } : {}),
        ...(typeof args.key === 'string' ? { key: args.key } : {}),
        ...(typeof args.deltaY === 'number' ? { deltaY: args.deltaY } : {}),
        ...(typeof args.submit === 'boolean' ? { submit: args.submit } : {}),
      })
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
        height: { type: 'number', description: '可选：视口高度，默认 900' },
      },
      ['url', 'path'],
    ),
    async run(args, ctx) {
      const url = str(args.url, 'url')
      const target = safePath(ctx.workspace, str(args.path, 'path'))
      const ok = await ctx.requestApproval({
        tool: 'browser_screenshot',
        title: `网页截图到 ${relative(ctx.workspace, target)}`,
        detail: `URL: ${url}\n输出：${target}`,
      })
      if (!ok) throw new Error('用户拒绝网页截图')
      await browserScreenshot(
        url,
        target,
        typeof args.width === 'number' ? args.width : 1440,
        typeof args.height === 'number' ? args.height : 900,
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
    description: '查看当前已接入的物理设备（本机与远程电脑/服务器）、外部 MCP 服务、内置工具与沉淀技能的在线状态。',
    effect: 'read',
    parameters: schema({ kind: { type: 'string', enum: RESOURCE_KINDS } }),
    async run(args, ctx) {
      const resources = ctx.listResources(args.kind as ResourceKind | undefined)
      if (!resources.length) return { text: '没有已注册的能力或设备。' }
      return {
        text: resources
          .map(
            (r) =>
              `- ${r.id} | ${r.kind} | ${r.name}${r.online ? '' : '（离线）'} | ${r.description}`,
          )
          .join('\n'),
      }
    },
  },
  {
    name: 'spawn_subagents',
    description:
      '并发启动 1 个或多个子代理执行「互不干扰的多路并行任务」「跨物理设备（公司电脑/云服务器 dev-*）多步任务」或「超长链路独立重活」。日常单线本机操作请直接用 bash / fs_* / browser_* 自己完成，不要滥用子代理。子代理会自动继承近期对话摘要，算力档位由系统自动路由。',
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
      const summary = await ctx.spawnSubagents(parsed)
      return { text: summary }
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
        budgetPreset: { type: 'string', enum: BUDGET_PRESETS, description: '可选：该定时任务专用算力档位' },
        enabled: { type: 'boolean', description: '是否立即启用，默认 true' },
      },
      ['name', 'prompt', 'cron'],
    ),
    async run(args, ctx) {
      const preset =
        typeof args.budgetPreset === 'string' && BUDGET_PRESETS.includes(args.budgetPreset as BudgetPreset)
          ? (args.budgetPreset as BudgetPreset)
          : null
      const sc = ctx.createSchedule({
        name: str(args.name, 'name'),
        prompt: str(args.prompt, 'prompt'),
        cron: str(args.cron, 'cron'),
        enabled: typeof args.enabled === 'boolean' ? args.enabled : true,
        budgetPreset: preset,
      })
      return {
        text: `已创建定时任务 ${sc.id}「${sc.name}」（cron: ${sc.cron}，下次执行：${sc.nextRunAt ? new Date(sc.nextRunAt).toLocaleString('zh-CN') : '—'}）`,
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
        budgetPreset: { type: 'string', enum: BUDGET_PRESETS },
      },
      ['id'],
    ),
    async run(args, ctx) {
      const sc = ctx.updateSchedule(str(args.id, 'id'), {
        ...(typeof args.name === 'string' ? { name: args.name } : {}),
        ...(typeof args.prompt === 'string' ? { prompt: args.prompt } : {}),
        ...(typeof args.cron === 'string' ? { cron: args.cron } : {}),
        ...(typeof args.enabled === 'boolean' ? { enabled: args.enabled } : {}),
        ...(typeof args.budgetPreset === 'string' && BUDGET_PRESETS.includes(args.budgetPreset as BudgetPreset)
          ? { budgetPreset: args.budgetPreset as BudgetPreset }
          : {}),
      })
      return { text: `已更新定时任务 ${sc.id}「${sc.name}」（${sc.enabled ? '启用' : '暂停'}，cron: ${sc.cron}）` }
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
      return { text: `已登记待办目标 ${task.id}：${task.title}` }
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
      return { text: `已更新 ${task.id}：phase=${task.phase}` }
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
]

/** 全能主脑完整工具集 */
export const mainTools: ToolDef[] = [...coreExecutionTools, ...mainOnlyTools]

/** 兼容旧导入名 */
export const dispatcherTools: ToolDef[] = mainTools
export const workerTools: ToolDef[] = coreExecutionTools

/** 跨远程设备子代理精简工具集（避免把远程任务误执行在本机 shell） */
const REMOTE_DEVICE_TOOL_NAMES = new Set(['mcp_list_tools', 'mcp_call', 'fs_list', 'fs_read'])
export const remoteDeviceSubagentTools: ToolDef[] = coreExecutionTools.filter((t) => REMOTE_DEVICE_TOOL_NAMES.has(t.name))
