import { execFile } from 'node:child_process'
import { readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { mkdirSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import type {
  BlockerCode,
  CostTier,
  ModelTier,
  ResourceKind,
  Task,
  TaskAllocation,
  TaskPhase,
} from '../shared/protocol'
import type { ToolSchema } from './provider'

export interface ToolResult {
  text: string
}

export interface DelegateInput {
  taskId: string
  resourceId: string
  objective: string
  context?: string
  modelTier?: ModelTier
  modelId?: string
  maxSteps?: number
  maxTokens?: number
  resourceIds?: string[]
  rationale?: string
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
  /** 读技能正文：索引里只有一行，细节按需展开，避免主控上下文被 SOP 撑爆。 */
  readSkill(id: string): string
  delegate(input: DelegateInput): Promise<string>
}

export interface ToolDef extends ToolSchema {
  effect: 'read' | 'write'
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>
}

const TASK_PHASES: TaskPhase[] = ['pending', 'running', 'blocked', 'completed', 'cancelled']
const BLOCKERS: BlockerCode[] = ['needs_human', 'resource_offline', 'budget_exhausted', 'error']
const RESOURCE_KINDS: ResourceKind[] = ['model', 'agent', 'tool', 'skill', 'mcp', 'device']
const MODEL_TIERS: ModelTier[] = ['fast', 'balanced', 'strong']

function schema(props: Record<string, unknown>, required: string[] = []): Record<string, unknown> {
  return { type: 'object', properties: props, required, additionalProperties: false }
}

function str(v: unknown, field: string, required = true): string {
  if (typeof v !== 'string' || (required && !v.trim())) throw new Error(`参数 ${field} 必须是非空字符串`)
  return v
}

/** 所有文件与命令工作目录都被限制在工作区之内，越界直接拒绝，而不是“尽量解析”。 */
function safePath(workspace: string, input: string): string {
  const target = isAbsolute(input) ? resolve(input) : resolve(workspace, input)
  const rel = relative(workspace, target)
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`路径越界：${input} 不在工作区 ${workspace} 内`)
  }
  return target
}

export const dispatcherTools: ToolDef[] = [
  {
    name: 'skill_read',
    description: '读取一条已沉淀技能的正文（SOP 步骤与坑）。索引里只有一行摘要，需要判断能不能复用时才展开。',
    effect: 'read',
    parameters: schema({ id: { type: 'string', description: '技能 id，例如 skl-data-coder' } }, ['id']),
    async run(args, ctx) {
      return { text: ctx.readSkill(str(args.id, 'id')) }
    },
  },
  {
    name: 'task_create',
    description:
      '为一个有明确目标的工作单元建立任务记录（phase=pending）。仅在有明确目标时使用；闲聊、澄清、简单问答直接回复，不要建任务。',
    effect: 'write',
    parameters: schema(
      {
        title: { type: 'string', description: '简短的动作式标题，例如「整理工作区账单」' },
        objective: { type: 'string', description: '完成标准：做到什么程度算完成' },
        parentId: { type: 'string', description: '父任务 id（子任务时填写）' },
        resourceId: { type: 'string', description: '已确定执行者资源 id 时填写' },
      },
      ['title', 'objective'],
    ),
    async run(args, ctx) {
      const task = ctx.createTask({
        title: str(args.title, 'title'),
        objective: str(args.objective, 'objective'),
        parentId: args.parentId ? str(args.parentId, 'parentId') : null,
        resourceId: args.resourceId ? str(args.resourceId, 'resourceId') : null,
      })
      return { text: `已创建任务 ${task.id}（${task.phase}）：${task.title}` }
    },
  },
  {
    name: 'task_update',
    description: '更新任务状态。phase=blocked 时必须给 blockerCode；每次写入都会让 revision 自增。',
    effect: 'write',
    parameters: schema(
      {
        id: { type: 'string', description: '任务 id' },
        phase: { type: 'string', enum: TASK_PHASES },
        blockerCode: { type: 'string', enum: BLOCKERS },
        blockerNote: { type: 'string', description: '卡点的人类可读说明' },
        resourceId: { type: 'string', description: '改为该执行者资源 id' },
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
        resourceId: args.resourceId as string | undefined,
      })
      return { text: `已更新 ${task.id}：phase=${task.phase}, revision=${task.revision}` }
    },
  },
  {
    name: 'task_list',
    description: '读取任务库（可按状态过滤），含已分配的资源方案与消耗统计。',
    effect: 'read',
    parameters: schema({ phase: { type: 'string', enum: TASK_PHASES } }),
    async run(args, ctx) {
      const tasks = ctx.listTasks(args.phase as TaskPhase | undefined)
      if (!tasks.length) return { text: '任务库为空。' }
      const lines = tasks.map((t) => {
        const alloc = t.allocation ? ` | alloc:${t.allocation.modelTier}/${t.allocation.maxSteps}步` : ''
        const usage = t.usage ? ` | used:${t.usage.steps}步/${t.usage.tokenIn + t.usage.tokenOut}tok` : ''
        return `- ${t.id} [${t.phase}] ${t.title}${alloc}${usage}${t.blockerCode ? ` (blocked:${t.blockerCode})` : ''}`
      })
      return { text: `${tasks.length} 条任务：\n${lines.join('\n')}` }
    },
  },
  {
    name: 'resource_list',
    description:
      '列出统一资源池里的全部资源（模型脑力、执行者、工具、技能、MCP、设备），含成本档位与在线状态。派发前用它决定给任务分配哪些资源。',
    effect: 'read',
    parameters: schema({ kind: { type: 'string', enum: RESOURCE_KINDS } }),
    async run(args, ctx) {
      const resources = ctx.listResources(args.kind as ResourceKind | undefined)
      if (!resources.length) return { text: '没有已注册的资源。' }
      return {
        text: resources
          .map(
            (r) =>
              `- ${r.id} | ${r.kind}${r.costTier ? `(${r.costTier})` : ''} | ${r.name}${r.online ? '' : '（离线）'} | ${r.description}`,
          )
          .join('\n'),
      }
    },
  },
  {
    name: 'delegate_task',
    description:
      '为任务动态分配资源（模型档位/指定模型、执行者、步数与 token 预算）并派发执行。worker 拥有独立上下文，objective/context 必须自包含。',
    effect: 'write',
    parameters: schema(
      {
        taskId: { type: 'string', description: '要执行的任务 id' },
        resourceId: {
          type: 'string',
          description: '选中的执行者或技能资源 id（如 res-bash / res-worker / res-coder / res-researcher / skl-*）',
        },
        objective: { type: 'string', description: '自包含的目标与验收标准' },
        context: { type: 'string', description: '必要背景、约束、输入路径' },
        modelTier: {
          type: 'string',
          enum: MODEL_TIERS,
          description: '按任务难度自主决定分配哪档脑力：fast（简单低成本）/ balanced（常规）/ strong（复杂推理）',
        },
        modelId: { type: 'string', description: '可选：直接指定资源池里的某条 model 资源 id' },
        maxSteps: { type: 'number', description: '可选：给该任务分配的最大执行步数（1-30）' },
        maxTokens: { type: 'number', description: '可选：给该任务分配的最大总 token 预算' },
        resourceIds: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：本次任务额外绑定的资源 id 列表（如技能、设备、工具）',
        },
        rationale: { type: 'string', description: '简短说明为什么给该任务分配这套资源与预算' },
      },
      ['taskId', 'resourceId', 'objective'],
    ),
    async run(args, ctx) {
      const modelTier =
        args.modelTier !== undefined && MODEL_TIERS.includes(args.modelTier as ModelTier)
          ? (args.modelTier as ModelTier)
          : undefined
      const maxSteps =
        typeof args.maxSteps === 'number' && Number.isFinite(args.maxSteps) && args.maxSteps > 0
          ? Math.min(30, Math.round(args.maxSteps))
          : undefined
      const maxTokens =
        typeof args.maxTokens === 'number' && Number.isFinite(args.maxTokens) && args.maxTokens > 0
          ? Math.round(args.maxTokens)
          : undefined
      const resourceIds = Array.isArray(args.resourceIds)
        ? args.resourceIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        : undefined
      const summary = await ctx.delegate({
        taskId: str(args.taskId, 'taskId'),
        resourceId: str(args.resourceId, 'resourceId'),
        objective: str(args.objective, 'objective'),
        context: args.context ? str(args.context, 'context') : undefined,
        modelTier,
        modelId: typeof args.modelId === 'string' && args.modelId.trim() ? args.modelId.trim() : undefined,
        maxSteps,
        maxTokens,
        resourceIds,
        rationale: typeof args.rationale === 'string' && args.rationale.trim() ? args.rationale.trim() : undefined,
      })
      return { text: `已按分配方案执行完成，回报如下：\n${summary}` }
    },
  },
]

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
    title: '执行终端命令',
    detail: `${command}\n\ncwd: ${cwd}`,
  })
  if (!ok) throw new Error('用户拒绝执行命令')
  const out = await runShell(command, cwd, timeoutMs)
  return { text: out.slice(0, 12_000) }
}

export const workerTools: ToolDef[] = [
  {
    name: 'bash',
    description:
      '在工作区内执行一条 shell 命令（macOS/Linux 用 bash，Windows 用 PowerShell）并返回输出。可用于文件读写、脚本执行、数据处理与系统工具调用；不要运行交互式程序。',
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
    description: '列出工作区内某个目录的文件与子目录（含大小）。',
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
    description: '读取工作区内的文本文件内容（默认最多 32KB）。',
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
    description: '在工作区内写入文件（覆盖）。需要人工批准。',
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
    name: 'shell_exec',
    description: '在工作区内执行一条 shell 命令并返回合并输出。需要人工批准。不要执行交互式命令。',
    effect: 'write',
    parameters: schema({ command: { type: 'string' }, cwd: { type: 'string' } }, ['command']),
    run(args, ctx) {
      return execBashTool(args, ctx, 'shell_exec')
    },
  },
  {
    name: 'web_fetch',
    description: '抓取一个公开网页并返回纯文本（最多 12KB）。',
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
      const res = await fetch(parsed.toString(), {
        headers: { 'user-agent': 'Telos/0.2' },
        signal: AbortSignal.timeout(15_000),
      })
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
]
