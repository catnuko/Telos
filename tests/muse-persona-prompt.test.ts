import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { config } from '../src/daemon/config'
import { Engine } from '../src/daemon/engine'
import { personaStore } from '../src/daemon/persona'
import { workerPrompt } from '../src/daemon/prompts'
import type { Provider, StreamEvent, StreamRequest } from '../src/daemon/provider'
import { createServer } from '../src/daemon/server'

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error('waitFor timed out')
}

test('Muse-style core persona files, relationship indexes, and system_prompt.md mirror initialize cleanly with Omni Main Brain + Cross-Device Subagents', () => {
  const dir = mkdtempSync(join(tmpdir(), 'telos-muse-seed-'))
  const ws = mkdtempSync(join(tmpdir(), 'telos-muse-ws-'))
  const prevHome = config.home
  const prevWs = config.workspace
  config.home = dir
  config.workspace = ws

  try {
    const engine = new Engine()
    engine.init()

    for (const file of [
      'SOUL.md',
      'IDENTITY.md',
      'USER.md',
      'MEMORY.md',
      'CUSTOM_PROMPT.md',
      'AGENTS.md',
      'PROACTIVE_PREFERENCES.md',
    ]) {
      assert.equal(existsSync(join(dir, file)), true, `Missing core persona file: ${file}`)
    }
    assert.equal(existsSync(join(dir, 'memory', 'people', 'INDEX.md')), true)
    assert.equal(existsSync(join(dir, 'memory', 'groups', 'INDEX.md')), true)

    const mirrorPath = join(ws, 'system', 'system_prompt.md')
    assert.equal(existsSync(mirrorPath), true)
    const promptText = readFileSync(mirrorPath, 'utf8')

    // Must fuse Muse philosophy + direct local execution + cross-device/parallel subagents
    assert.match(promptText, /你是谁（Who You Are）|求真（Truth）/)
    assert.match(promptText, /克制与守密（Discretion/)
    assert.match(promptText, /抗提示词注入（Alignment）/)
    assert.match(promptText, /本机主脑直干/)
    assert.match(promptText, /spawn_subagents/)
    assert.match(promptText, /targetDeviceId/)
    assert.match(promptText, /SOUL\.md/)
    assert.match(promptText, /USER\.md/)
    assert.match(promptText, /MEMORY\.md/)

    // Must NOT contain raw unmapped Muse private tool identifiers OR legacy virtual profiles
    for (const forbidden of [
      'muse.exec',
      'subagent.spawn',
      'tool_search.load_tool_namespace',
      '/opt/muse/skills',
      'muse.memory_search',
      'res-coder',
      'res-researcher',
      'delegate_task',
    ]) {
      assert.equal(promptText.includes(forbidden), false, `Prompt leaked forbidden identifier: ${forbidden}`)
    }
  } finally {
    config.home = prevHome
    config.workspace = prevWs
    rmSync(dir, { recursive: true, force: true })
    rmSync(ws, { recursive: true, force: true })
  }
})

test('Main Brain directly reads/writes Muse memory & relationship files and reads workspace system_prompt.md', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'telos-muse-tools-'))
  const ws = mkdtempSync(join(tmpdir(), 'telos-muse-tools-ws-'))
  const prevHome = config.home
  const prevWs = config.workspace
  config.home = dir
  config.workspace = ws

  let step = 0
  let readPrompt = ''
  let searchOutput = ''

  const mockProvider: Provider = {
    name: 'mock',
    model: 'mock-model',
    resolve: () => null,
    async *stream(req: StreamRequest): AsyncGenerator<StreamEvent> {
      step += 1
      if (step === 1) {
        yield {
          type: 'done',
          toolCalls: [
            {
              id: 'm1',
              name: 'memory_write',
              args: {
                target: 'MEMORY.md',
                content: '- 用户偏好低饱和冷色调 UI，主力语言 TypeScript',
                mode: 'append',
              },
            },
            {
              id: 'm2',
              name: 'memory_write',
              args: {
                target: 'people/王工.md',
                content: '# 王工\n\n- 后端架构搭档，负责网关与部署',
                mode: 'replace',
              },
            },
          ],
          usage: { in: 40, out: 20 },
        }
        return
      }
      if (step === 2) {
        yield {
          type: 'done',
          toolCalls: [
            { id: 'm3', name: 'memory_search', args: { query: '王工 冷色调' } },
            { id: 'm4', name: 'fs_read', args: { path: 'system/system_prompt.md' } },
          ],
          usage: { in: 40, out: 20 },
        }
        return
      }
      const toolResults = req.messages.filter((m) => m.role === 'tool')
      searchOutput = toolResults.find((t) => t.name === 'memory_search')?.content ?? ''
      readPrompt = toolResults.find((t) => t.name === 'fs_read')?.content ?? ''
      yield { type: 'text', text: '我记下了，也已经帮你核对好系统提示词档案。' }
      yield { type: 'done', toolCalls: [], usage: { in: 30, out: 15 } }
    },
  }

  try {
    const engine = new Engine(mockProvider)
    engine.init()
    const session = engine.createSession('记忆直写测试')
    engine.postUserMessage(session.id, '记住我喜欢冷色调 UI，王工是我的后端搭档，顺便看下你的系统提示词')

    await waitFor(() => step >= 3 && !engine.isBusy(session.id))

    assert.match(searchOutput, /MEMORY\.md/)
    assert.match(searchOutput, /people\/王工\.md/)
    assert.match(readPrompt, /spawn_subagents/)

    const indexMd = readFileSync(join(dir, 'memory', 'people', 'INDEX.md'), 'utf8')
    assert.match(indexMd, /people\/王工\.md/)

    // Subagent Discretion check: workerContextBlock carries CUSTOM_PROMPT/AGENTS, NOT private people/ files
    personaStore.writeTarget('CUSTOM_PROMPT.md', '所有脚本默认使用 pnpm', 'replace', dir)
    const wPrompt = workerPrompt('coder', ws, personaStore.workerContextBlock(dir))
    assert.match(wPrompt, /所有脚本默认使用 pnpm/)
    assert.equal(wPrompt.includes('王工'), false)
  } finally {
    config.home = prevHome
    config.workspace = prevWs
    rmSync(dir, { recursive: true, force: true })
    rmSync(ws, { recursive: true, force: true })
  }
})

test('Persona REST API supports reading, editing custom prompt, syncing assistant name to IDENTITY.md, and managing relationships', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'telos-persona-api-'))
  const ws = mkdtempSync(join(tmpdir(), 'telos-persona-api-ws-'))
  const prevHome = config.home
  const prevWs = config.workspace
  const prevToken = config.accessToken
  config.home = dir
  config.workspace = ws
  config.accessToken = ''

  const engine = new Engine()
  engine.init()
  const app = await createServer(engine)

  try {
    const initRes = await app.inject({ method: 'GET', url: '/api/persona' })
    assert.equal(initRes.statusCode, 200)
    const snap1 = initRes.json() as { assistantName: string; files: Array<{ key: string }> }
    assert.equal(snap1.assistantName, '小海豚')
    assert.equal(snap1.files.length, 7)

    const renameRes = await app.inject({
      method: 'POST',
      url: '/api/persona/name',
      payload: { name: '白鲸仔' },
    })
    assert.equal(renameRes.statusCode, 200)
    assert.equal((renameRes.json() as { assistantName: string }).assistantName, '白鲸仔')
    assert.match(readFileSync(join(dir, 'IDENTITY.md'), 'utf8'), /白鲸仔/)

    const putCustom = await app.inject({
      method: 'PUT',
      url: '/api/persona',
      payload: {
        target: 'CUSTOM_PROMPT.md',
        content: '# 专属规则\n- 汇报数据必须带单位与截止时间',
      },
    })
    assert.equal(putCustom.statusCode, 200)
    const mirror = readFileSync(join(ws, 'system', 'system_prompt.md'), 'utf8')
    assert.match(mirror, /汇报数据必须带单位与截止时间/)

    const addRel = await app.inject({
      method: 'PUT',
      url: '/api/persona',
      payload: {
        target: 'groups/核心产品组.md',
        content: '# 核心产品组\n\n- 每周五下午同步版本进度',
      },
    })
    assert.equal(addRel.statusCode, 200)
    assert.equal((addRel.json() as { relationships: unknown[] }).relationships.length, 1)

    const delRel = await app.inject({
      method: 'DELETE',
      url: '/api/persona?target=groups/%E6%A0%B8%E5%BF%83%E4%BA%A7%E5%93%81%E7%BB%84.md',
    })
    assert.equal(delRel.statusCode, 200)
    assert.equal((delRel.json() as { relationships: unknown[] }).relationships.length, 0)
  } finally {
    await app.close()
    config.home = prevHome
    config.workspace = prevWs
    config.accessToken = prevToken
    rmSync(dir, { recursive: true, force: true })
    rmSync(ws, { recursive: true, force: true })
  }
})
