import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { ModelEndpointConfig } from '../src/shared/protocol'
import type { Provider, StreamEvent, StreamRequest } from '../src/daemon/provider'

const home = mkdtempSync(join(tmpdir(), 'telos-interject-home-'))
const workspace = mkdtempSync(join(tmpdir(), 'telos-interject-ws-'))
process.env.TELOS_HOME = home
process.env.TELOS_WORKSPACE = workspace
process.env.TELOS_APPROVAL = 'auto'

const { config } = await import('../src/daemon/config')
config.home = home
config.workspace = workspace
const { Engine } = await import('../src/daemon/engine')
const { saveSettings, resolveModelEndpoint } = await import('../src/daemon/settings')
const { createServer } = await import('../src/daemon/server')
const { mainTools } = await import('../src/daemon/tools')

test.after(() => {
  rmSync(home, { recursive: true, force: true })
  rmSync(workspace, { recursive: true, force: true })
})

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error('waitFor timed out')
}

test('resolveModelEndpoint respects defaultModelId across matching and fallback tiers', () => {
  saveSettings({
    models: [
      {
        id: 'mdl-a',
        name: 'Gateway A',
        protocol: 'openai',
        baseUrl: 'http://127.0.0.1:11434/v1',
        apiKey: 'sk-a',
        model: 'model-alpha',
        tier: 'balanced',
        enabled: true,
      },
      {
        id: 'mdl-b',
        name: 'Gateway B',
        protocol: 'openai',
        baseUrl: 'http://127.0.0.1:11434/v1',
        apiKey: 'sk-b',
        model: 'model-beta',
        tier: 'balanced',
        enabled: true,
      },
    ],
    defaultModelId: 'mdl-b',
    approval: 'auto',
  })

  assert.equal(resolveModelEndpoint()?.id, 'mdl-b')
  assert.equal(resolveModelEndpoint({ tier: 'balanced' })?.id, 'mdl-b')
  assert.equal(resolveModelEndpoint({ tier: 'strong' })?.id, 'mdl-b')
  assert.equal(resolveModelEndpoint({ tier: 'fast' })?.id, 'mdl-b')
})

test('Mid-run user interjection preempts a stale stream without running its planned tools', async () => {
  let stepCount = 0
  let releaseFirstStep: (() => void) | null = null
  const secondRoundUserTexts: string[] = []

  const mockProvider: Provider = {
    name: 'mock',
    model: 'model-beta',
    resolve(req): ModelEndpointConfig | null {
      return resolveModelEndpoint(req)
    },
    async *stream(req: StreamRequest): AsyncGenerator<StreamEvent> {
      stepCount += 1
      if (stepCount === 1) {
        yield { type: 'text', text: '我先执行第一步命令看看情况…' }
        await new Promise<void>((resolve) => {
          releaseFirstStep = resolve
        })
        yield {
          type: 'done',
          toolCalls: [{ id: 'tc-1', name: 'bash', args: { command: 'echo STEP_ONE_DONE' } }],
          usage: { in: 40, out: 15 },
        }
        return
      }
      const userContents = req.messages.filter((m) => m.role === 'user').map((m) => m.content)
      secondRoundUserTexts.push(...userContents)
      yield { type: 'text', text: '收到你的插话，已按新要求调整完成！' }
      yield { type: 'done', toolCalls: [], usage: { in: 60, out: 20 } }
    },
  }

  const engine = new Engine(mockProvider)
  engine.init()
  const app = await createServer(engine)

  try {
    const session = engine.createSession('插话与静默中间步骤测试')
    const firstResp = await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/messages`,
      payload: { text: '先帮我检查一下当前目录' },
    })
    assert.equal(firstResp.statusCode, 202)

    await waitFor(() => releaseFirstStep !== null && engine.isBusy(session.id))

    const interjectResp = await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/messages`,
      payload: { text: '顺便把结果改成简短一句话总结' },
    })
    assert.equal(interjectResp.statusCode, 202)

    await waitFor(() => stepCount >= 2 && !engine.isBusy(session.id))
    releaseFirstStep!()
    assert.ok(Object.values(engine.state.runs).some(r => r.sessionId === session.id && r.status === 'cancelled'))
    assert.ok(!Object.values(engine.state.tools).some(t => t.callId === 'tc-1'))

    assert.ok(secondRoundUserTexts.includes('顺便把结果改成简短一句话总结'))

    const sessionMsgs = Object.values(engine.state.messages)
      .filter((m) => m.sessionId === session.id && m.role === 'assistant')
      .sort((a, b) => a.seq - b.seq)

    assert.equal(sessionMsgs.filter(m => !m.intermediate).at(-1)?.text, '收到你的插话，已按新要求调整完成！')
  } finally {
    await app.close()
  }
})

test('Stop and status requests respond without model calls and terminate a running shell', async () => {
  let turns = 0
  const provider: Provider = {
    name: 'mock', model: 'model-beta', resolve: req => resolveModelEndpoint(req),
    async *stream() {
      turns++
      yield { type: 'done', toolCalls: [{ id: 'priority-shell', name: 'bash',
        args: { command: 'sleep 30', timeoutMs: 60_000 } }], usage: { in: 1, out: 1 } }
    },
  }
  const engine = new Engine(provider)
  engine.init()
  const session = engine.createSession('stop-control-test')
  engine.postUserMessage(session.id, '执行检查')
  await waitFor(() => Object.values(engine.state.tools).some(t => t.sessionId === session.id && t.callId === 'priority-shell' && t.status === 'running'))
  engine.postUserMessage(session.id, '停下吧，怎么这么慢？汇报一下为什么')
  const replies = () => Object.values(engine.state.messages).filter(m => m.sessionId === session.id && m.role === 'assistant')
  assert.ok(replies().some(m => /已请求停止/.test(m.text)))
  await waitFor(() => !engine.isBusy(session.id), 2000)
  engine.postUserMessage(session.id, '为什么这么慢')
  assert.equal(turns, 1)
  assert.ok(replies().some(m => /不会自行继续旧任务/.test(m.text)))
  engine.deleteSession(session.id)
})

test('resumeAfterBrowserHandback wakes main session automatically without forging fake user chat bubbles', async () => {
  let resumedPrompt = ''
  let turn = 0

  const mockProvider: Provider = {
    name: 'mock',
    model: 'model-beta',
    resolve(req): ModelEndpointConfig | null {
      return resolveModelEndpoint(req)
    },
    async *stream(req: StreamRequest): AsyncGenerator<StreamEvent> {
      turn += 1
      if (turn === 1) {
        yield { type: 'text', text: '遇到登录页，请点开实时浏览器登录后交还给我。' }
        yield { type: 'done', toolCalls: [], usage: { in: 20, out: 15 } }
        return
      }
      resumedPrompt = req.messages.filter((m) => m.role === 'user').pop()?.content ?? ''
      yield { type: 'text', text: '看到你已登录成功，我已经接着帮你查完仓库状态啦！' }
      yield { type: 'done', toolCalls: [], usage: { in: 45, out: 20 } }
    },
  }

  const engine = new Engine(mockProvider)
  engine.init()
  const main = engine.ensureMainSession()
  engine.postUserMessage(main.id, '帮我登录查看私有仓库 Issues')
  await waitFor(() => turn === 1 && !engine.isBusy(main.id))

  const beforeUserCount = Object.values(engine.state.messages).filter(
    (m) => m.sessionId === main.id && m.role === 'user',
  ).length

  const res = await engine.resumeAfterBrowserHandback('标题：Dashboard\n地址：http://localhost/dashboard\n[@e1] link "Issues"')
  assert.equal(res.resumed, true)
  await waitFor(() => turn === 2 && !engine.isBusy(main.id))

  assert.match(resumedPrompt, /交还给助手/)
  assert.match(resumedPrompt, /@e1/)

  const afterUserCount = Object.values(engine.state.messages).filter(
    (m) => m.sessionId === main.id && m.role === 'user',
  ).length
  assert.equal(afterUserCount, beforeUserCount)

  const assistantBubbles = Object.values(engine.state.messages)
    .filter((m) => m.sessionId === main.id && m.role === 'assistant' && !m.intermediate)
    .sort((a, b) => a.seq - b.seq)
  assert.match(assistantBubbles[assistantBubbles.length - 1]!.text, /接着帮你查完仓库状态/)

  const toolNames = mainTools.map((t) => t.name)
  assert.ok(toolNames.includes('browser_close'))
  assert.ok(toolNames.includes('side_chat_create'))
  assert.ok(toolNames.includes('side_chat_list'))
  const actTool = mainTools.find((t) => t.name === 'browser_act')
  assert.ok(actTool)
  const props = (actTool!.parameters as { properties?: Record<string, unknown> }).properties ?? {}
  assert.ok('ref' in props)
})

test('Space creation emits exactly one anchored space_card, while button actions (triggerSpaceAction / space_update_data) emit zero chat space_cards', async () => {
  let callIndex = 0
  const mockProvider: Provider = {
    name: 'mock',
    model: 'model-beta',
    resolve(req): ModelEndpointConfig | null {
      return resolveModelEndpoint(req)
    },
    async *stream(req: StreamRequest): AsyncGenerator<StreamEvent> {
      callIndex += 1
      if (req.kind === 'dispatcher') {
        if (callIndex === 1) {
          yield {
            type: 'done',
            toolCalls: [
              {
                id: 'tc-space-create',
                name: 'space_upsert',
                args: {
                  id: 'habit-board',
                  name: '习惯打卡看板',
                  html: '<!doctype html><html><body>Habit</body></html>',
                  data: { count: 1 },
                },
              },
            ],
            usage: { in: 30, out: 30 },
          }
          return
        }
        // Even if model ends with empty text after creating a UI card, engine anchors it cleanly!
        yield { type: 'done', toolCalls: [], usage: { in: 20, out: 5 } }
        return
      }
      // Background worker triggered by button click inside the space
      const hasToolResult = req.messages.some((m) => m.role === 'tool')
      if (!hasToolResult) {
        yield {
          type: 'done',
          toolCalls: [
            {
              id: `tc-bg-update-${callIndex}`,
              name: 'space_update_data',
              args: { id: 'habit-board', data: { count: callIndex }, summary: `已打卡 ${callIndex} 次` },
            },
          ],
          usage: { in: 25, out: 15 },
        }
        return
      }
      yield { type: 'done', toolCalls: [], usage: { in: 10, out: 5 } }
    },
  }

  const engine = new Engine(mockProvider)
  engine.init()
  const main = engine.ensureMainSession()
  engine.postUserMessage(main.id, '帮我创建一个习惯打卡空间')
  await waitFor(() => !engine.isBusy(main.id) && Boolean(engine.getSpaceBundle('habit-board')))

  // Trigger 3 interactive button actions inside the Space
  for (let i = 0; i < 3; i += 1) {
    const actionRes = await engine.triggerSpaceAction('habit-board', 'increment', { step: i + 1 })
    assert.equal(actionRes.ok, true)
    await waitFor(() => engine.state.runs[actionRes.runId]?.status === 'completed')
  }

  // Verify data.json was updated by background space actions
  const updatedBundle = engine.getSpaceBundle('habit-board')
  assert.ok(updatedBundle)
  assert.match(updatedBundle!.space.summary ?? '', /已打卡/)

  // Verify ONLY the initial foreground space_upsert has a space_card UI payload (zero cards from background actions!)
  const spaceCardTools = Object.values(engine.state.tools).filter(
    (t) => t.sessionId === main.id && t.ui?.kind === 'space_card',
  )
  assert.equal(spaceCardTools.length, 1)
  assert.equal(spaceCardTools[0]?.name, 'space_upsert')

  // Verify the foreground run received a non-intermediate assistant anchor message so the card never floats at bottom
  const createRunId = spaceCardTools[0]!.runId
  const anchoredAssistantMsgs = Object.values(engine.state.messages).filter(
    (m) => m.sessionId === main.id && m.runId === createRunId && m.role === 'assistant' && !m.intermediate,
  )
  assert.equal(anchoredAssistantMsgs.length, 1)
})

test('side_chat_create autonomously creates a parallel side chat without overwriting mainSession and emits side_chat_card', async () => {
  let step = 0
  const mockProvider: Provider = {
    name: 'mock',
    model: 'model-beta',
    resolve(req): ModelEndpointConfig | null {
      return resolveModelEndpoint(req)
    },
    async *stream(_req: StreamRequest): AsyncGenerator<StreamEvent> {
      step += 1
      if (step === 1) {
        yield {
          type: 'done',
          toolCalls: [
            {
              id: 'tc-side-create',
              name: 'side_chat_create',
              args: {
                title: '关西旅行路线规划',
                initialMessage: '这里专门用来讨论关西 7 天自由行的机酒与每日路线。',
              },
            },
          ],
          usage: { in: 30, out: 20 },
        }
        return
      }
      yield { type: 'text', text: '已经帮你建好「关西旅行路线规划」旁聊啦，点下面卡片就能直接进去聊！' }
      yield { type: 'done', toolCalls: [], usage: { in: 25, out: 15 } }
    },
  }

  const engine = new Engine(mockProvider)
  engine.init()
  const main = engine.ensureMainSession()
  engine.postUserMessage(main.id, '帮我创建一个旁聊讨论关西旅行')
  await waitFor(() => step >= 2 && !engine.isBusy(main.id))

  // Main session remains the oldest main chat; side chat appears in listSideChats()
  assert.equal(engine.ensureMainSession().id, main.id)
  const sideChats = engine.listSideChats()
  assert.equal(sideChats.length, 1)
  assert.equal(sideChats[0]?.title, '关西旅行路线规划')
  assert.match(sideChats[0]?.lastPreview ?? '', /关西 7 天自由行/)

  const sideCardTools = Object.values(engine.state.tools).filter(
    (t) => t.sessionId === main.id && t.ui?.kind === 'side_chat_card',
  )
  assert.equal(sideCardTools.length, 1)
  assert.equal(sideCardTools[0]?.ui?.sideChat?.id, sideChats[0]?.id)
})
