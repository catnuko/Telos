import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const home = mkdtempSync(join(tmpdir(), 'telos-grok-bot-skill-'))
process.env.TELOS_HOME = home

const { Memory } = await import('../src/daemon/memory')
const { Engine } = await import('../src/daemon/engine')
const { dispatcherPrompt } = await import('../src/daemon/prompts')

test.after(() => rmSync(home, { recursive: true, force: true }))

test('首次启动写入内置 Grok Bot 发现技能', () => {
  const memory = new Memory(join(home, 'memory-home'))
  memory.load()

  const skill = memory.getSkill('skl-grok-bot-discovery')
  assert.ok(skill)
  assert.equal(skill.name, 'Grok Bot 发现与选型')
  assert.equal(skill.profile, 'researcher')
  assert.match(skill.body, /awesome-grok-bot/)
  assert.match(skill.body, /不自动 Add/)

  const file = join(home, 'memory-home', 'memory', 'l3_skills', 'grok-bot-discovery.md')
  assert.ok(existsSync(file))
  assert.equal(readFileSync(file, 'utf8'), skill.body)
})

test('用户修改过的内置技能不会被启动覆盖', () => {
  const memoryHome = join(home, 'memory-home')
  const file = join(memoryHome, 'memory', 'l3_skills', 'grok-bot-discovery.md')
  writeFileSync(file, '# 用户自定义的 Grok Bot 技能\n\n保留这段修改。\n', 'utf8')

  const memory = new Memory(memoryHome)
  memory.load()

  assert.equal(memory.getSkill('skl-grok-bot-discovery')?.body, readFileSync(file, 'utf8'))
})

test('寻找现成 bot 的任务会命中发现技能', () => {
  const memory = new Memory(join(home, 'memory-home'))
  memory.load()

  assert.equal(memory.skillFor('帮我找一个现成 bot 做每日新闻摘要')?.id, 'skl-grok-bot-discovery')
})

test('引擎初始化保持统一资源池为空，不预塞内置固定资源', () => {
  const engine = new Engine()
  engine.init()

  assert.equal(Object.keys(engine.state.resources).length, 0)
})

test('主控提示会要求先读取 Grok Bot 发现技能', () => {
  assert.match(dispatcherPrompt(home), /skl-grok-bot-discovery/)
})
