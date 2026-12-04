import type { WorkerProfile } from '../shared/protocol'

export interface BuiltinSkill {
  slug: string
  name: string
  kind: string
  trigger: string[]
  profile: WorkerProfile
  body: string
}

export const BUILTIN_SKILLS: BuiltinSkill[] = [
  {
    slug: 'grok-bot-discovery',
    name: 'Grok Bot 发现与选型',
    kind: 'discovery',
    trigger: ['现成 bot', '专用 bot', 'Grok Bot', '能力目录', '机器人', '自动化工作流'],
    profile: 'researcher',
    body: `# Grok Bot 发现与选型

本技能用于在用户需要现成 bot、专用机器人或外部自动化能力时，先查询候选能力，再决定是否交给 Telos 的 worker 执行。

## 数据源

- 上游目录：https://github.com/RongleCat/awesome-grok-bot
- 目录性质：精选可 Add 的官方 x.ai/bot 分享链接，不是提示词堆，也不是可直接运行的本地程序。
- 主控不直接抓取网页；需要读取上游时，派给 researcher 或 general worker 完成。

## 触发场景

- 用户问“有没有现成的 bot 能做……”
- 任务比较专用，现有 worker 不是自然执行者。
- 需要判断应手动 Add bot、继续用 Telos worker，还是缺少可用资源。

## 工作流

1. 明确任务目标、输入、预期产物、可接受的权限，以及是否要求程序化执行。
2. 读取上游目录；若后续有本地索引，优先读取本地索引，并记录其同步时间。
3. 按用途、所需集成、权限和官方分享链接筛选候选。优先官方链接和已审查条目。
4. 只返回 1–3 个最匹配的候选；没有合适候选时明确说没有，不要硬荐。
5. 若候选只是分享链接，输出手动 Add 步骤和所需权限；若已有可执行适配器，再按适配器能力派发。

## 输出格式

- 结论：推荐 / 无匹配 / 需要用户补充条件
- 候选：名称｜用途｜匹配理由｜所需权限｜官方分享链接｜是否可程序化执行
- 下一步：手动 Add、配置集成，或继续使用现有 worker

## 安全边界

- 不自动 Add bot，不自动授权 GitHub、Slack、文件系统等外部权限。
- 不把分享链接当成 API，也不假装目录中的 bot 已经被 Telos 接入。
- 社区或未审查链接只能作为候选，不能直接视为可信执行者。
- 上游内容可能变化；无法确认能力、权限或链接状态时，明确标记“待核实”。
`,
  },
]
