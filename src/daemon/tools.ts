import { execFile } from 'node:child_process'
import { readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { mkdirSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import type {
  BlockerCode,
  BudgetPreset,
  CostTier,
  ModelTier,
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
  readSkill(id: string): string
  readPersona(target: string): string
  writePersona(
    target: string,
    content: string,
    mode?: 'replace' | 'append',
  ): { canonical: string; bytes: number; assistantName: string }
  searchPersona(query: string): Array<{ target: string; snippet: string }>
  delegate(input: DelegateInput): Promise<string>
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
const MODEL_TIERS: ModelTier[] = ['fast', 'balanced', 'strong']
const BUDGET_PRESETS: BudgetPreset[] = ['saver', 'balanced', 'max']

function schema(props: Record<string, unknown>, required: string[] = []): Record<string, unknown> {
  return { type: 'object', properties: props, required, additionalProperties: false }
}

function str(v: unknown, field: string, required = true): string {
  if (typeof v !== 'string' || (required && !v.trim())) throw new Error(`参数 ${field} 必须是非空字符串`)
  return v
}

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
    name: 'memory_read',
    description:
      '读取个人灵魂、身份、主人画像、长期记忆或人脉/群组关系档案。支持核心档案（SOUL.md / IDENTITY.md / USER.md / MEMORY.md / CUSTOM_PROMPT.md / AGENTS.md / PROACTIVE_PREFERENCES.md）及人脉档案（people/<姓名>.md / groups/<名称>.md）。',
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
      '创建、更新或追加个人灵魂、身份、主人画像、长期记忆或人脉/群组档案（SOUL.md / IDENTITY.md / USER.md / MEMORY.md / AGENTS.md / PROACTIVE_PREFERENCES.md / people/<姓名>.md / groups/<名称>.md）。用于持久化重要用户信息、偏好、决定与人际关系，不记日常命令流水账。',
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
    description: '按关键词在全部个人档案（USER/MEMORY/SOUL 等）与人脉群组图谱（people/、groups/）中快速检索相关记忆片段。',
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
    name: 'workspace_peek',
    description:
      '轻量只读查看工作区目录列表或单个小文本文件（如查看已有产物或读取 system/system_prompt.md，最多 16KB）。简单查看一步直回，无需建任务派 worker；若需写文件、跑脚本或多步调研再使用 task_create + delegate_task。',
    effect: 'read',
    parameters: schema({
      path: {
        type: 'string',
        description: '相对工作区的目录或文件路径，默认 .（工作区根目录）',
      },
    }),
    async run(args, ctx) {
      const relInput = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : '.'
      const target = safePath(ctx.workspace, relInput)
      const info = await stat(target).catch(() => null)
      if (!info) return { text: `工作区内不存在路径：${relInput}` }
      if (info.isDirectory()) {
        const entries = await readdir(target, { withFileTypes: true })
        if (!entries.length) return { text: `（目录 ${relInput} 为空）` }
        const rows = await Promise.all(
          entries.slice(0, 80).map(async (e) => {
            if (e.isDirectory()) return `${e.name}/`
            const st = await stat(resolve(target, e.name)).catch(() => null)
            return `${e.name} (${st ? st.size : 0}B)`
          }),
        )
        return { text: rows.join('\n') }
      }
      const limit = 16 * 1024
      const buf = await readFile(target)
      const text = buf.subarray(0, limit).toString('utf8')
      return { text: buf.length > limit ? `${text}\n…（已截断，文件共 ${buf.length}B）` : text }
    },
  },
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
      '为一个有明确目标的多步工作单元建立任务记录（phase=pending）。仅在需要写文件、跑脚本、开浏览器或调外部资源时使用；闲聊、问答与轻量直读直接回复，不要建任务。',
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
      '列出统一资源池里的全部资源（模型脑力、执行者、浏览器/定时工具、技能、外部 MCP 服务、本机与远程设备），含成本档位与在线状态。',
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
        context: { type: 'string', description: '必要背景、约束、输入路径或要调用的外部 MCP/设备资源 id' },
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
          description: '可选：本次任务额外绑定的资源 id 列表（如浏览器、外部 MCP、远程设备）',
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
        budgetPreset: { type: 'string', enum: BUDGET_PRESETS, description: '可选：该定时任务专用预算档位' },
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
    description: '快速抓取一个公开静态网页并返回纯文本（最多 12KB）。遇到需要 JS 渲染的动态页面请用 browser_open。',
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
  {
    name: 'browser_open',
    description: '用真实无头浏览器打开并渲染网页（支持 JS 动态内容、SPA、比价与资讯页），画面会同步到用户界面的实时浏览器视窗，提取页面标题、正文文本与可交互元素。',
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
      '在当前已打开的实时浏览器页面中点击按钮/链接、输入文字、按键、滚动或重新读取页面（如遇到登录或验证码，也可提示用户在右侧「实时浏览器」点击「接管操作」完成后交还）。',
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
    description: '用真实无头浏览器打开网页并截取 PNG 截图保存到工作区指定路径。需要人工批准。',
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
    description: '查看某个已连接的外部 MCP 服务或远程设备资源上有哪些可调用工具。',
    effect: 'read',
    parameters: schema({ resourceId: { type: 'string', description: '外部 MCP 或远程设备的资源 id（如 mcp-xxxx / dev-xxxx）' } }, ['resourceId']),
    async run(args) {
      const id = str(args.resourceId, 'resourceId')
      const server = getExternalServerById(id)
      if (!server) throw new Error(`未找到外部服务 / 设备：${id}`)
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
    description: '调用已连接的外部 MCP 服务或远程设备资源上的指定工具（先用 mcp_list_tools 查清工具名与参数）。',
    effect: 'write',
    parameters: schema(
      {
        resourceId: { type: 'string', description: '外部 MCP 或远程设备的资源 id' },
        toolName: { type: 'string', description: '工具名称' },
        arguments: { type: 'object', description: '传给该工具的 JSON 参数对象' },
      },
      ['resourceId', 'toolName'],
    ),
    async run(args, ctx) {
      const id = str(args.resourceId, 'resourceId')
      const toolName = str(args.toolName, 'toolName')
      const server = getExternalServerById(id)
      if (!server) throw new Error(`未找到外部服务 / 设备：${id}`)
      if (!server.enabled) throw new Error(`该资源已停用：${server.name}`)
      const toolArgs =
        args.arguments && typeof args.arguments === 'object' && !Array.isArray(args.arguments)
          ? (args.arguments as Record<string, unknown>)
          : {}
      if (server.needsApproval) {
        const ok = await ctx.requestApproval({
          tool: 'mcp_call',
          title: `调用外部资源「${server.name}」的 ${toolName}`,
          detail: `目标：${server.url}\n工具：${toolName}\n参数：${JSON.stringify(toolArgs, null, 2)}`,
        })
        if (!ok) throw new Error('用户拒绝调用外部资源')
      }
      const text = await callExternalTool(server, toolName, toolArgs)
      return { text }
    },
  },
]
