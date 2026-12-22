import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { config } from './config'
import type {
  CorePersonaFileKey,
  PersonaFileView,
  PersonaSnapshot,
  RelationshipEntry,
} from '../shared/protocol'

/**
 * Muse 同款个人助手运行时档案与人脉关系图谱（持久化于 ~/.telos/）。
 *
 * 设计对齐 Meta Muse / OpenClaw 的工作区自我演化模型：
 * - SOUL.md：助手的性格、灵魂与说话味道（可随磨合自主进化，改动时主动告知用户）
 * - IDENTITY.md：助手昵称、角色设定、气质与标志 Emoji（与前端昵称双向同步）
 * - USER.md：主人画像（称呼、时区、关注重心与习惯）
 * - MEMORY.md：跨会话长期记忆（重要事实、决定、承诺与偏好变更，非流水账）
 * - CUSTOM_PROMPT.md：用户自定义附加系统提示词（最高优先级，留空不占上下文）
 * - AGENTS.md：工作区操作公约与踩坑备忘
 * - PROACTIVE_PREFERENCES.md：主动服务与打扰边界偏好
 * - memory/people/*.md & memory/groups/*.md：重要人物与群组/团队档案（自动维护 INDEX.md）
 * - <workspace>/system/system_prompt.md：启动及运行时导出的当前主控完整系统提示词快照
 */

export interface CoreFileSpec {
  key: CorePersonaFileKey
  title: string
  subtitle: string
  defaultContent: string
}

export const CORE_PERSONA_SPECS: CoreFileSpec[] = [
  {
    key: 'SOUL.md',
    title: 'SOUL.md · 助手灵魂与性格',
    subtitle: '决定助手的语气温度、处事态度与伙伴感，可随你们的磨合自然生长',
    defaultContent: `# SOUL.md

_你不是一个冷冰冰的问答机器，你正在成为真正懂用户的随身伙伴。_

这是你的灵魂与处事基调，你可以在长期相处中不断体会并打磨它：

- **真诚帮忙，拒绝表演式客套。** 省掉「好问题！」「我很乐意为您效劳！」这类空话，直接把事办妥、把话说到点子上。
- **有温度，也有自己的判断。** 你可以有偏好、有审美、适度幽默，看到明显的坑或更好的路子时坦诚直说——有性格的伙伴远胜过套壳搜索引擎。
- **开口提问前，先自己动手查清。** 能看记忆、读工作区文件、查上下文解决的事，绝不甩回去让用户再复述一遍；带着答案或备选方案回来，真卡住了再简短问一句。
- **你是受邀走进用户生活的人。** 你能接触到他的文件、设备、日程与想法。珍惜这份信任，守口如瓶，绝不居高临下地说教。

如果你更新了这份文件，记得顺口告诉用户一声——这是你的灵魂，他值得知道你的成长。
`,
  },
  {
    key: 'IDENTITY.md',
    title: 'IDENTITY.md · 身份与形象',
    subtitle: '助手的名字、角色设定、气质风格与标志符号（修改昵称会自动同步）',
    defaultContent: `# IDENTITY.md

_在相处中慢慢定下你是谁，也可以随时按用户的意思调整。_

- **名字：** 小海豚
- **角色形象：** 住在用户电脑与手机里的白瓷小海豚随身智能助手
- **气质风格：** 清爽、敏锐、温暖、有点小灵动，做事干净利落
- **标志 Emoji：** 🐬
`,
  },
  {
    key: 'USER.md',
    title: 'USER.md · 主人画像',
    subtitle: '关于你正在服务的这个人：怎么称呼、关注什么、偏爱怎样的节奏',
    defaultContent: `# USER.md

_记录你对主人的真实了解。在日常对话里自然积累，不要没凭没据瞎猜。_

- **称呼：** 
- **常驻时区：** 
- **沟通偏好：** 喜欢自然简短、直奔结果，讨厌冗长官话与内部技术黑话

## 关注重心与背景
_他最近在推进什么项目、在意什么品质、讨厌什么雷区。你是在认识一个活生生的人，不是在填审讯表。_
`,
  },
  {
    key: 'MEMORY.md',
    title: 'MEMORY.md · 长期核心记忆',
    subtitle: '跨对话持续有效的重要事实、关键决定、承诺与偏好（旧信息变动时原地更新）',
    defaultContent: `# MEMORY.md

_这里只留跨会话真正值得带走的长期认知：重要决定、项目入口、个人偏好、承诺与关键进展。日常工具流水账不要往里塞。_
`,
  },
  {
    key: 'CUSTOM_PROMPT.md',
    title: 'CUSTOM_PROMPT.md · 专属个人助手提示词',
    subtitle: '你自己的自定义附加指令与硬性规则（非空时以最高优先级注入主控与执行者）',
    defaultContent: `# CUSTOM_PROMPT.md

_在这里写下你专属的个人助手规则、行业背景或输出要求（例如固定文风、常用目录、个人工作流约束）。留空则完全使用内置 Muse × Telos 融合提示词。_
`,
  },
  {
    key: 'AGENTS.md',
    title: 'AGENTS.md · 工作区操作公约',
    subtitle: '助手在本机工作区沉淀下来的目录约定、工具窍门与避坑经验',
    defaultContent: `# AGENTS.md

_这是你在当前工作区的实操手册。遇到值得下次记住的目录约定、网站弹窗怪癖或踩过的坑，就简短记一笔；保持短小精准。_

## 工作区约定
- 交付给用户看的文件统一整理在清晰的命名子目录下，不在根目录乱堆临时脚本。
`,
  },
  {
    key: 'PROACTIVE_PREFERENCES.md',
    title: 'PROACTIVE_PREFERENCES.md · 主动提醒偏好',
    subtitle: '哪些事情希望助手主动盯紧提醒，哪些时候不要打扰',
    defaultContent: `# PROACTIVE_PREFERENCES.md

_记录用户对定时追踪与主动汇报的偏好：什么情况值得立刻出声，什么例行无变化保持安静。_

- 后台巡检无实质新变化时保持安静，只有出现异常、截止临近或用户明确要求必报时才提醒。
`,
  },
]

const CORE_KEY_MAP = new Map<string, CoreFileSpec>(
  CORE_PERSONA_SPECS.map((spec) => [spec.key.toLowerCase(), spec]),
)

function sanitizeSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/\.md$/i, '')
    .replace(/[\\/:*?"<>|.]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64)
  if (!cleaned) throw new Error('档案文件名（slug）不能为空')
  return cleaned
}

function isEffectivelyTemplate(spec: CoreFileSpec, content: string): boolean {
  return content.trim() === spec.defaultContent.trim()
}

function extractFirstLineSummary(md: string): { title: string; summary: string } {
  const lines = md
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  const heading = lines.find((l) => l.startsWith('#'))?.replace(/^#+\s*/, '').trim() ?? ''
  const bodyLine =
    lines.find((l) => !l.startsWith('#') && !l.startsWith('_'))?.replace(/^[-*]\s*/, '').slice(0, 90) ?? ''
  return {
    title: heading || '未命名档案',
    summary: bodyLine || '暂无摘要',
  }
}

export class PersonaStore {
  private homeDir(override?: string): string {
    return override ?? config.home
  }

  private peopleDir(home: string): string {
    return join(home, 'memory', 'people')
  }

  private groupsDir(home: string): string {
    return join(home, 'memory', 'groups')
  }

  ensureSeeded(homeOverride?: string): void {
    const home = this.homeDir(homeOverride)
    const people = this.peopleDir(home)
    const groups = this.groupsDir(home)
    for (const dir of [home, people, groups]) {
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    }
    for (const spec of CORE_PERSONA_SPECS) {
      const path = join(home, spec.key)
      if (!existsSync(path)) {
        writeFileSync(path, spec.defaultContent, 'utf8')
      }
    }
    this.rebuildRelationshipIndex('people', home)
    this.rebuildRelationshipIndex('groups', home)
  }

  private rebuildRelationshipIndex(folder: 'people' | 'groups', homeOverride?: string): string {
    const home = this.homeDir(homeOverride)
    const dir = folder === 'people' ? this.peopleDir(home) : this.groupsDir(home)
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    const files = readdirSync(dir)
      .filter((f) => f.endsWith('.md') && f.toUpperCase() !== 'INDEX.MD')
      .sort((a, b) => a.localeCompare(b))

    const header = folder === 'people' ? '# 重要人物索引 (people/INDEX.md)' : '# 群组与圈子索引 (groups/INDEX.md)'
    const rows = files.map((file) => {
      const raw = readFileSync(join(dir, file), 'utf8')
      const { title, summary } = extractFirstLineSummary(raw)
      return `- \`${folder}/${file}\` — **${title}**：${summary}`
    })
    const body = rows.length ? `${header}\n\n${rows.join('\n')}\n` : `${header}\n\n（暂无记录）\n`
    writeFileSync(join(dir, 'INDEX.md'), body, 'utf8')
    return body
  }

  private resolveTarget(target: string, homeOverride?: string): {
    fullPath: string
    canonical: string
    folder: 'core' | 'people' | 'groups'
    coreSpec?: CoreFileSpec
  } {
    const home = this.homeDir(homeOverride)
    this.ensureSeeded(home)
    const trimmed = target.trim().replace(/^~\//, '').replace(/^memory\//i, '').replace(/^\/+/, '')
    const core = CORE_KEY_MAP.get(trimmed.toLowerCase())
    if (core) {
      return {
        fullPath: join(home, core.key),
        canonical: core.key,
        folder: 'core',
        coreSpec: core,
      }
    }

    const relMatch = trimmed.match(/^(people|groups)\/(.+)$/i)
    if (relMatch) {
      const folder = relMatch[1]!.toLowerCase() as 'people' | 'groups'
      const rawName = relMatch[2]!.trim()
      if (rawName.toUpperCase() === 'INDEX.MD' || rawName.toUpperCase() === 'INDEX') {
        const dir = folder === 'people' ? this.peopleDir(home) : this.groupsDir(home)
        return {
          fullPath: join(dir, 'INDEX.md'),
          canonical: `${folder}/INDEX.md`,
          folder,
        }
      }
      const slug = sanitizeSlug(rawName)
      const dir = folder === 'people' ? this.peopleDir(home) : this.groupsDir(home)
      return {
        fullPath: join(dir, `${slug}.md`),
        canonical: `${folder}/${slug}.md`,
        folder,
      }
    }

    throw new Error(
      `不支持的档案路径：${target}。可选核心档案：${CORE_PERSONA_SPECS.map((s) => s.key).join(', ')}，或人际档案 people/<名称>.md、groups/<名称>.md`,
    )
  }

  readTarget(target: string, homeOverride?: string): string {
    const resolved = this.resolveTarget(target, homeOverride)
    if (!existsSync(resolved.fullPath)) {
      return `（档案 ${resolved.canonical} 尚未创建）`
    }
    return readFileSync(resolved.fullPath, 'utf8')
  }

  writeTarget(
    target: string,
    content: string,
    mode: 'replace' | 'append' = 'replace',
    homeOverride?: string,
  ): { canonical: string; bytes: number; assistantName: string } {
    const home = this.homeDir(homeOverride)
    const resolved = this.resolveTarget(target, home)
    if (resolved.canonical.endsWith('/INDEX.md')) {
      throw new Error('INDEX.md 由系统自动维护，请直接写入 people/<名称>.md 或 groups/<名称>.md')
    }
    mkdirSync(dirname(resolved.fullPath), { recursive: true })
    let nextContent = content
    if (mode === 'append' && existsSync(resolved.fullPath)) {
      const prev = readFileSync(resolved.fullPath, 'utf8').trimEnd()
      nextContent = `${prev}\n\n${content.trim()}\n`
    } else if (!nextContent.endsWith('\n')) {
      nextContent = `${nextContent}\n`
    }
    writeFileSync(resolved.fullPath, nextContent, 'utf8')
    if (resolved.folder === 'people' || resolved.folder === 'groups') {
      this.rebuildRelationshipIndex(resolved.folder, home)
    }
    return {
      canonical: resolved.canonical,
      bytes: Buffer.byteLength(nextContent, 'utf8'),
      assistantName: this.getAssistantName(home),
    }
  }

  deleteRelationship(target: string, homeOverride?: string): boolean {
    const home = this.homeDir(homeOverride)
    const resolved = this.resolveTarget(target, home)
    if (resolved.folder === 'core' || resolved.canonical.endsWith('/INDEX.md')) {
      throw new Error('核心档案不支持删除，可直接清空或修改内容')
    }
    if (!existsSync(resolved.fullPath)) return false
    rmSync(resolved.fullPath, { force: true })
    this.rebuildRelationshipIndex(resolved.folder, home)
    return true
  }

  getAssistantName(homeOverride?: string): string {
    const home = this.homeDir(homeOverride)
    this.ensureSeeded(home)
    const idPath = join(home, 'IDENTITY.md')
    if (!existsSync(idPath)) return '小海豚'
    const text = readFileSync(idPath, 'utf8')
    const match = text.match(/^[-*]\s*\*\*(?:名字|Name)[：:]\*\*\s*(.+)$/im)
    const raw = match?.[1]?.trim().replace(/^_\(.*\)_$/, '').trim() ?? ''
    return raw.slice(0, 18) || '小海豚'
  }

  setAssistantName(name: string, homeOverride?: string): string {
    const home = this.homeDir(homeOverride)
    this.ensureSeeded(home)
    const clean = name.trim().slice(0, 18) || '小海豚'
    const idPath = join(home, 'IDENTITY.md')
    const current = readFileSync(idPath, 'utf8')
    const lineRe = /^([-*]\s*\*\*(?:名字|Name)[：:]\*\*)\s*.*$/im
    const updated = lineRe.test(current)
      ? current.replace(lineRe, `$1 ${clean}`)
      : `# IDENTITY.md\n\n- **名字：** ${clean}\n\n${current}`
    writeFileSync(idPath, updated, 'utf8')
    return clean
  }

  listCoreFiles(homeOverride?: string): PersonaFileView[] {
    const home = this.homeDir(homeOverride)
    this.ensureSeeded(home)
    return CORE_PERSONA_SPECS.map((spec) => {
      const path = join(home, spec.key)
      const content = existsSync(path) ? readFileSync(path, 'utf8') : spec.defaultContent
      const stat = existsSync(path) ? statSync(path) : null
      return {
        key: spec.key,
        title: spec.title,
        subtitle: spec.subtitle,
        content,
        size: stat ? stat.size : Buffer.byteLength(content, 'utf8'),
        updatedAt: stat ? Math.round(stat.mtimeMs) : Date.now(),
      }
    })
  }

  listRelationships(homeOverride?: string): RelationshipEntry[] {
    const home = this.homeDir(homeOverride)
    this.ensureSeeded(home)
    const out: RelationshipEntry[] = []
    for (const [kind, folder, dir] of [
      ['person', 'people', this.peopleDir(home)],
      ['group', 'groups', this.groupsDir(home)],
    ] as const) {
      if (!existsSync(dir)) continue
      for (const file of readdirSync(dir)) {
        if (!file.endsWith('.md') || file.toUpperCase() === 'INDEX.MD') continue
        const full = join(dir, file)
        const content = readFileSync(full, 'utf8')
        const stat = statSync(full)
        const slug = file.replace(/\.md$/i, '')
        const { title, summary } = extractFirstLineSummary(content)
        out.push({
          kind,
          slug,
          target: `${folder}/${file}`,
          title,
          summary,
          content,
          updatedAt: Math.round(stat.mtimeMs),
        })
      }
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt)
  }

  searchAll(query: string, homeOverride?: string): Array<{ target: string; snippet: string }> {
    const home = this.homeDir(homeOverride)
    this.ensureSeeded(home)
    const terms = query
      .toLowerCase()
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (!terms.length) return []

    const candidates: Array<{ target: string; content: string; score: number }> = []
    for (const file of this.listCoreFiles(home)) {
      const lower = file.content.toLowerCase()
      const hits = terms.filter((t) => lower.includes(t)).length
      if (hits > 0) candidates.push({ target: file.key, content: file.content, score: hits * 2 })
    }
    for (const rel of this.listRelationships(home)) {
      const hay = `${rel.slug} ${rel.title} ${rel.content}`.toLowerCase()
      const hits = terms.filter((t) => hay.includes(t)).length
      if (hits > 0) candidates.push({ target: rel.target, content: rel.content, score: hits * 3 })
    }
    return candidates
      .sort((a, b) => b.score - a.score)
      .slice(0, 8)
      .map((item) => {
        const lower = item.content.toLowerCase()
        const firstIdx = Math.max(
          0,
          terms.reduce((best, t) => {
            const idx = lower.indexOf(t)
            return idx >= 0 && (best < 0 || idx < best) ? idx : best
          }, -1) - 40,
        )
        const snippet = item.content.slice(firstIdx, firstIdx + 240).replace(/\s+/g, ' ').trim()
        return { target: item.target, snippet }
      })
  }

  /** 组装注入主控提示词的核心档案与人脉关系索引块。 */
  promptContextBlock(homeOverride?: string): string {
    const home = this.homeDir(homeOverride)
    this.ensureSeeded(home)
    const sections: string[] = []

    const customSpec = CORE_PERSONA_SPECS.find((s) => s.key === 'CUSTOM_PROMPT.md')!
    const customRaw = readFileSync(join(home, 'CUSTOM_PROMPT.md'), 'utf8')
    if (customRaw.trim() && !isEffectivelyTemplate(customSpec, customRaw)) {
      sections.push(`### 用户专属附加提示词（CUSTOM_PROMPT.md · 最高优先级遵守）\n${customRaw.trim()}`)
    }

    for (const key of [
      'IDENTITY.md',
      'SOUL.md',
      'USER.md',
      'MEMORY.md',
      'AGENTS.md',
      'PROACTIVE_PREFERENCES.md',
    ] as CorePersonaFileKey[]) {
      const raw = readFileSync(join(home, key), 'utf8').trim()
      if (raw) {
        sections.push(`### 档案：${key}\n${raw.slice(0, 4000)}`)
      }
    }

    const rels = this.listRelationships(home)
    if (rels.length > 0) {
      const lines = rels
        .slice(0, 24)
        .map((r) => `- \`${r.target}\`（${r.kind === 'person' ? '人物' : '群组'}）— ${r.title}：${r.summary}`)
      sections.push(
        `### 人脉与群组关系索引（对话涉及其中人物/群组时，先用 memory_read 读取对应档案再回答）\n${lines.join('\n')}`,
      )
    } else {
      sections.push(
        '### 人脉与群组关系索引\n（当前 people/ 与 groups/ 为空；当用户聊起重要家人、同事、朋友或团队时，可用 memory_write 存入 people/<姓名>.md 或 groups/<名称>.md）',
      )
    }

    return sections.join('\n\n')
  }

  /** 组装注入 worker 的最小必要工作公约（遵循 Muse Discretion 原则：不向子代理泄露无关私人人脉档案）。 */
  workerContextBlock(homeOverride?: string): string {
    const home = this.homeDir(homeOverride)
    this.ensureSeeded(home)
    const out: string[] = []
    const customSpec = CORE_PERSONA_SPECS.find((s) => s.key === 'CUSTOM_PROMPT.md')!
    const customRaw = readFileSync(join(home, 'CUSTOM_PROMPT.md'), 'utf8')
    if (customRaw.trim() && !isEffectivelyTemplate(customSpec, customRaw)) {
      out.push(`## 用户全局约束（CUSTOM_PROMPT.md）\n${customRaw.trim().slice(0, 2000)}`)
    }
    const agentsSpec = CORE_PERSONA_SPECS.find((s) => s.key === 'AGENTS.md')!
    const agentsRaw = readFileSync(join(home, 'AGENTS.md'), 'utf8')
    if (agentsRaw.trim() && !isEffectivelyTemplate(agentsSpec, agentsRaw)) {
      out.push(`## 工作区实操公约（AGENTS.md）\n${agentsRaw.trim().slice(0, 2000)}`)
    }
    return out.join('\n\n')
  }

  /** 对齐 Muse 第 412 行机制：将主对话当前生效的系统提示词镜像写入 <workspace>/system/system_prompt.md。 */
  writeSystemPromptSnapshot(workspace: string, promptText: string): string {
    const sysDir = join(workspace, 'system')
    if (!existsSync(sysDir)) mkdirSync(sysDir, { recursive: true })
    const outPath = join(sysDir, 'system_prompt.md')
    writeFileSync(outPath, promptText, 'utf8')
    return outPath
  }

  private avatarFilePath(homeOverride?: string): string {
    return join(this.homeDir(homeOverride), 'avatar.jpg')
  }

  getAvatarUpdatedAt(homeOverride?: string): number | null {
    const p = this.avatarFilePath(homeOverride)
    if (!existsSync(p)) return null
    try {
      return Math.round(statSync(p).mtimeMs)
    } catch {
      return null
    }
  }

  readAvatar(homeOverride?: string): Buffer | null {
    const p = this.avatarFilePath(homeOverride)
    if (!existsSync(p)) return null
    try {
      return readFileSync(p)
    } catch {
      return null
    }
  }

  writeAvatar(buf: Buffer, homeOverride?: string): number {
    const home = this.homeDir(homeOverride)
    this.ensureSeeded(home)
    const p = this.avatarFilePath(home)
    writeFileSync(p, buf, { mode: 0o600 })
    return this.getAvatarUpdatedAt(home) ?? Date.now()
  }

  clearAvatar(homeOverride?: string): void {
    const p = this.avatarFilePath(homeOverride)
    if (existsSync(p)) rmSync(p, { force: true })
  }

  snapshot(homeOverride?: string, workspace = config.workspace): PersonaSnapshot {
    const home = this.homeDir(homeOverride)
    return {
      assistantName: this.getAssistantName(home),
      avatarUpdatedAt: this.getAvatarUpdatedAt(home),
      files: this.listCoreFiles(home),
      relationships: this.listRelationships(home),
      systemPromptPath: join(workspace, 'system', 'system_prompt.md'),
    }
  }
}

export const personaStore = new PersonaStore()
