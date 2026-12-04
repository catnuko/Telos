import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { config } from './config'
import { BUILTIN_SKILLS, type BuiltinSkill } from './builtin-skills'
import type { BlockerCode, WorkerProfile } from '../shared/protocol'

/**
 * 分层记忆：L0 元规则（写在 prompt 里）／L1 索引／L2 事实／L3 技能／L4 归档。
 *
 * 这里刻意不做 embedding、不做向量库。原因很直接：
 * 一次任务的经验，浓缩后就是「什么活儿 → 派给谁 → 按什么步骤 → 哪里有坑」，
 * 关键词命中的准确率已经够用，而向量检索会把这条链路变成不可解释的黑箱。
 *
 * 进化是确定性的：同类任务成功两次以上才固化技能，固化结果是人可读的 Markdown，
 * 出问题能直接改，也能整条回滚。
 */

export interface Episode {
  id: string
  at: number
  sessionId: string
  taskId: string
  title: string
  objective: string
  kind: string
  kindLabel: string
  resourceId: string
  resourceName: string
  profile: WorkerProfile
  outcome: 'completed' | 'blocked'
  blockerCode: BlockerCode | null
  steps: number
  durationMs: number
  tools: string[]
  tokens: { in: number; out: number }
}

export interface Skill {
  id: string
  slug: string
  name: string
  kind: string
  trigger: string[]
  profile: WorkerProfile
  body: string
  episodes: string[]
  success: number
  attempts: number
  hits: number
  builtin?: boolean
  createdAt: number
  updatedAt: number
}

export interface HabitFact {
  key: string
  label: string
  value: string
  hits: number
  updatedAt: number
}

interface Snapshot {
  skills: Skill[]
  facts: HabitFact[]
  episodes: Episode[]
}

const KINDS: Array<{ key: string; label: string; profile: WorkerProfile; words: string[] }> = [
  { key: 'discovery', label: '能力发现', profile: 'researcher', words: ['现成 bot', '专用 bot', 'grok bot', '能力目录', '机器人', '自动化工作流'] },
  { key: 'data', label: '数据处理', profile: 'coder', words: ['表格', 'excel', 'csv', '数据', '清洗', '汇总', '统计', '对账', '报表'] },
  { key: 'code', label: '代码改动', profile: 'coder', words: ['代码', '重构', 'bug', '修复', '函数', '脚本', '接口', '测试', 'typescript', '编译'] },
  { key: 'research', label: '调研检索', profile: 'researcher', words: ['调研', '搜索', '检索', '资料', '网页', '对比', '报告', '研究', '竞品'] },
  { key: 'doc', label: '文档写作', profile: 'general', words: ['文档', '方案', '说明', 'readme', '文案', '纪要', '总结', '周报'] },
  { key: 'ops', label: '环境运维', profile: 'general', words: ['部署', '安装', '配置', '启动', '服务', 'docker', '依赖', '端口', '日志'] },
  { key: 'file', label: '文件处理', profile: 'general', words: ['文件', '目录', '复制', '移动', '整理', '重命名', '备份'] },
]

const STOP = new Set(['的', '了', '把', '给', '我', '你', '帮', '一下', '一个', '这个', '那个', '然后', '并', '和', '与', '在', '是'])

function classify(text: string): { key: string; label: string; profile: WorkerProfile; trigger: string[] } {
  const lower = text.toLowerCase()
  for (const kind of KINDS) {
    const hit = kind.words.filter((w) => lower.includes(w))
    if (hit.length) return { key: kind.key, label: kind.label, profile: kind.profile, trigger: hit.slice(0, 4) }
  }
  return { key: 'general', label: '通用任务', profile: 'general', trigger: keywords(text).slice(0, 3) }
}

function keywords(text: string): string[] {
  const raw = text
    .replace(/[，。！？；：、,.!?;:（）()【】\[\]"'“”‘’]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
  const out: string[] = []
  for (const token of raw) {
    if (token.length < 2 || STOP.has(token)) continue
    // 中文长句没有空格：按 2-4 字滑窗补充候选词，保证索引有东西可命中
    if (/^[\u4e00-\u9fa5]{4,}$/.test(token)) {
      for (let i = 0; i + 4 <= token.length && out.length < 6; i += 2) out.push(token.slice(i, i + 4))
    } else if (/^[\u4e00-\u9fa5]{2,3}$/.test(token) || /^[a-zA-Z][\w.+-]{1,}$/.test(token)) {
      out.push(token)
    }
  }
  return [...new Set(out)]
}

export class Memory {
  private readonly dir: string
  private readonly skillDir: string
  private readonly archiveFile: string
  private readonly factsFile: string
  private readonly indexFile: string

  private skills: Skill[] = []
  private facts: HabitFact[] = []
  private episodes: Episode[] = []

  constructor(home = config.home) {
    this.dir = join(home, 'memory')
    this.skillDir = join(this.dir, 'l3_skills')
    this.archiveFile = join(this.dir, 'l4_archive.ndjson')
    this.factsFile = join(this.dir, 'l2_facts.json')
    this.indexFile = join(this.skillDir, 'index.json')
  }

  load(): void {
    for (const dir of [this.dir, this.skillDir]) if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    this.seedBuiltinFiles()

    if (existsSync(this.archiveFile)) {
      this.episodes = readFileSync(this.archiveFile, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          try {
            return JSON.parse(line) as Episode
          } catch {
            return null
          }
        })
        .filter((e): e is Episode => Boolean(e))
    }

    if (existsSync(this.factsFile)) {
      try {
        this.facts = JSON.parse(readFileSync(this.factsFile, 'utf8')) as HabitFact[]
      } catch {
        this.facts = []
      }
    }

    let indexLoaded = false
    if (existsSync(this.indexFile)) {
      try {
        const index = JSON.parse(readFileSync(this.indexFile, 'utf8')) as Skill[]
        this.skills = index.map((s) => {
          const file = join(this.skillDir, `${s.slug}.md`)
          const body = existsSync(file) ? readFileSync(file, 'utf8') : s.body
          return { ...s, body }
        })
        indexLoaded = true
      } catch {
        this.skills = []
      }
    }

    if (!indexLoaded) {
      // 索引丢失或损坏但 markdown 还在：按文件名重建，避免技能凭空消失。
      for (const file of readdirSync(this.skillDir).filter((f) => f.endsWith('.md'))) {
        const body = readFileSync(join(this.skillDir, file), 'utf8')
        const slug = file.replace(/\.md$/, '')
        this.skills.push({
          id: `skl-${slug}`,
          slug,
          name: body.match(/^#\s+(.+)$/m)?.[1] ?? slug,
          kind: 'general',
          trigger: [],
          profile: 'general',
          body,
          episodes: [],
          success: 0,
          attempts: 0,
          hits: 0,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        })
      }
    }

    const addedBuiltin = this.mergeBuiltinSkills()
    if (!indexLoaded || addedBuiltin) this.persist()
  }

  private seedBuiltinFiles(): void {
    for (const skill of BUILTIN_SKILLS) {
      const file = join(this.skillDir, `${skill.slug}.md`)
      if (!existsSync(file)) writeFileSync(file, skill.body, 'utf8')
    }
  }

  private mergeBuiltinSkills(): boolean {
    let added = false
    for (const builtin of BUILTIN_SKILLS) {
      const file = join(this.skillDir, `${builtin.slug}.md`)
      const body = existsSync(file) ? readFileSync(file, 'utf8') : builtin.body
      const existing = this.skills.find((s) => s.id === `skl-${builtin.slug}` || s.slug === builtin.slug)
      if (existing) {
        existing.name = builtin.name
        existing.kind = builtin.kind
        existing.trigger = builtin.trigger
        existing.profile = builtin.profile
        existing.body = body
        existing.builtin = true
        continue
      }
      this.skills.push(this.builtinSkill(builtin, body))
      added = true
    }
    return added
  }

  private builtinSkill(builtin: BuiltinSkill, body: string): Skill {
    const now = Date.now()
    return {
      id: `skl-${builtin.slug}`,
      slug: builtin.slug,
      name: builtin.name,
      kind: builtin.kind,
      trigger: builtin.trigger,
      profile: builtin.profile,
      body,
      episodes: [],
      success: 0,
      attempts: 0,
      hits: 0,
      builtin: true,
      createdAt: now,
      updatedAt: now,
    }
  }

  listSkills(): Skill[] {
    return [...this.skills].sort((a, b) => b.updatedAt - a.updatedAt)
  }

  getSkill(id: string): Skill | undefined {
    return this.skills.find((s) => s.id === id || `skl-${s.slug}` === id)
  }

  /** 按任务文本找可用技能：技能是覆盖层，不绑定具体执行者。 */
  skillFor(text: string): Skill | undefined {
    const info = classify(text)
    return this.skills.find((s) => s.kind === info.key)
  }

  listFacts(): HabitFact[] {
    return [...this.facts].sort((a, b) => b.hits - a.hits)
  }

  recentEpisodes(limit = 20): Episode[] {
    return this.episodes.slice(-limit).reverse()
  }

  /** 记一条经验。写入即落盘，进程被 kill 也不丢。 */
  record(input: Omit<Episode, 'id' | 'at' | 'kind' | 'kindLabel'>): Episode {
    const info = classify(`${input.title} ${input.objective}`)
    const episode: Episode = {
      ...input,
      id: `ep-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      at: Date.now(),
      kind: info.key,
      kindLabel: info.label,
    }
    this.episodes.push(episode)
    appendFileSync(this.archiveFile, `${JSON.stringify(episode)}\n`, 'utf8')
    this.updateFacts(episode, info.trigger)
    return episode
  }

  /**
   * 固化：同一类任务成功两次以上，且还没有对应技能 → 写一份 SOP。
   * 返回新技能，没有可固化的返回 null。
   */
  crystallize(): Skill | null {
    const groups = new Map<string, Episode[]>()
    for (const ep of this.episodes) {
      const key = `${ep.kind}:${ep.profile}`
      const list = groups.get(key) ?? []
      list.push(ep)
      groups.set(key, list)
    }

    for (const [, list] of groups) {
      const wins = list.filter((e) => e.outcome === 'completed')
      if (wins.length < 2) continue

      const kind = wins[0].kind
      const profile = wins[0].profile
      const existing = this.skills.find((s) => s.kind === kind && s.profile === profile)
      if (existing) {
        // 技能已在：只更新统计与更新时间，让成功率反映真实情况
        existing.attempts = list.length
        existing.success = wins.length
        existing.updatedAt = Date.now()
        this.persist()
        continue
      }

      const info = KINDS.find((k) => k.key === kind)
      const slug = `${kind}-${profile}`
      const name = `${info?.label ?? '通用任务'} SOP`
      const tools = [...new Set(wins.flatMap((e) => e.tools))]
      const avgMs = Math.round(wins.reduce((sum, e) => sum + e.durationMs, 0) / wins.length)
      const failures = list.filter((e) => e.outcome === 'blocked')
      const trigger = info?.words.slice(0, 4) ?? []

      const body = [
        `# ${name}`,
        '',
        `- 触发词：${trigger.join(' / ') || '（未提取到）'}`,
        `- 适用执行者画像：${profile}`,
        `- 沉淀时依据：${wins.length} 次成功 / ${list.length} 次尝试，平均 ${(avgMs / 1000).toFixed(1)}s`,
        `- 更新：${new Date().toISOString().slice(0, 10)}`,
        '',
        '## 步骤',
        ...wins
          .slice(-3)
          .map((e, i) => `${i + 1}. ${e.objective.slice(0, 120)}${e.objective.length > 120 ? '…' : ''}（${e.resourceName}，${(e.durationMs / 1000).toFixed(1)}s）`),
        '',
        '## 常用工具序列',
        tools.length ? tools.map((t) => `- ${t}`).join('\n') : '- （未记录）',
        '',
        '## 已知坑',
        failures.length
          ? failures.map((f) => `- ${f.blockerCode ?? 'error'}：${f.title}`).join('\n')
          : '- 暂无。首次执行时仍应确认工作目录与产物路径。',
        '',
        '## 复用约束',
        '- 目标必须先自包含：执行者看不到主控与用户的对话。',
        '- 产物路径写死在任务目标里，不要在执行时临时决定。',
        '',
      ].join('\n')

      const skill: Skill = {
        id: `skl-${slug}`,
        slug,
        name,
        kind,
        trigger,
        profile,
        body,
        episodes: wins.slice(-5).map((e) => e.id),
        success: wins.length,
        attempts: list.length,
        hits: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }
      this.skills.push(skill)
      writeFileSync(join(this.skillDir, `${slug}.md`), body, 'utf8')
      this.persist()
      return skill
    }
    return null
  }

  /** 技能被派发一次，记一次命中：命中数决定它在索引里的排序与置信度。 */
  touchSkill(id: string): Skill | undefined {
    const skill = this.getSkill(id)
    if (!skill) return undefined
    skill.hits += 1
    skill.updatedAt = Date.now()
    this.persist()
    return skill
  }

  /** 喂给主控的索引块：只放「能用来做路由判断」的极小信息，正文按需读。 */
  promptBlock(): string {
    if (!this.skills.length && !this.facts.length) {
      return '## 记忆\n（还没有沉淀。同类任务成功两次后会自动固化技能。）'
    }
    const lines: string[] = ['## 记忆（自动积累，可用 skill_read 看详情）']
    if (this.skills.length) {
      lines.push('### 技能索引')
      for (const s of this.listSkills().slice(0, 8)) {
        const rate = s.attempts ? `${s.success}/${s.attempts}` : '—'
        lines.push(`- ${s.id} | ${s.name} | 触发：${s.trigger.join('、') || s.kind} | 成功率 ${rate} | 命中 ${s.hits}`)
      }
      lines.push('同类任务优先派给对应技能资源，技能正文会自动注入执行者上下文。')
    }
    if (this.facts.length) {
      lines.push('### 习惯')
      for (const f of this.listFacts().slice(0, 6)) lines.push(`- ${f.label}：${f.value}（${f.hits} 次）`)
    }
    return lines.join('\n')
  }

  private updateFacts(ep: Episode, trigger: string[]): void {
    this.bump({
      key: `route:${ep.kind}`,
      label: `「${ep.kindLabel}」类任务`,
      value: `最近一次派给 ${ep.resourceName}（${ep.outcome === 'completed' ? '完成' : '失败'}）`,
    })
    if (ep.outcome === 'completed') {
      this.bump({
        key: `tool:${ep.profile}`,
        label: `${ep.profile} 画像的有效工具`,
        value: ep.tools.length ? ep.tools.join(' → ') : '（无工具调用）',
      })
    }
    if (trigger.length) {
      this.bump({ key: `kw:${ep.kind}`, label: `「${ep.kindLabel}」关键词`, value: trigger.join('、') })
    }
    this.facts = this.facts
      .map((f) => (f.updatedAt && Date.now() - f.updatedAt > 1000 * 60 * 60 * 24 * 30 && f.hits < 2 ? null : f))
      .filter((f): f is HabitFact => Boolean(f))
    writeFileSync(this.factsFile, JSON.stringify(this.facts, null, 2), 'utf8')
  }

  private bump(input: { key: string; label: string; value: string }): void {
    const existing = this.facts.find((f) => f.key === input.key)
    if (existing) {
      existing.value = input.value
      existing.hits += 1
      existing.updatedAt = Date.now()
      return
    }
    this.facts.push({ ...input, hits: 1, updatedAt: Date.now() })
  }

  private persist(): void {
    writeFileSync(this.indexFile, JSON.stringify(this.skills, null, 2), 'utf8')
  }

  snapshot(): Snapshot {
    return { skills: this.listSkills(), facts: this.listFacts(), episodes: this.recentEpisodes(20) }
  }
}
