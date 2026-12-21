import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { ModelEndpointConfig, ModelTier } from '../src/shared/protocol'
import type { Provider, StreamEvent, StreamRequest } from '../src/daemon/provider'

const home = mkdtempSync(join(tmpdir(), 'telos-resource-sched-'))
const workspace = mkdtempSync(join(tmpdir(), 'telos-resource-ws-'))
process.env.TELOS_HOME = home
process.env.TELOS_WORKSPACE = workspace
process.env.TELOS_APPROVAL = 'auto'

const { config } = await import('../src/daemon/config')
config.home = home
config.workspace = workspace
const { Engine } = await import('../src/daemon/engine')
const { saveSettings, resolveModelEndpoint } = await import('../src/daemon/settings')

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

test('Omni Main Brain directly executes bash with deterministic runtime tier routing and zero virtual agent clutter', async () => {
  saveSettings({
    models: [
      {
        id: 'mdl-fast',
        name: 'Fast OpenAI',
        protocol: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-fast',
        model: 'gpt-4o-mini',
        tier: 'fast',
        enabled: true,
      },
      {
        id: 'mdl-balanced',
        name: 'Balanced Claude Haiku',
        protocol: 'anthropic',
        baseUrl: 'https://api.anthropic.com',
        apiKey: 'sk-bal',
        model: 'claude-3-5-haiku',
        tier: 'balanced',
        enabled: true,
      },
      {
        id: 'mdl-strong',
        name: 'Strong Anthropic',
        protocol: 'anthropic',
        baseUrl: 'https://api.anthropic.com',
        apiKey: 'sk-ant-strong',
        model: 'claude-sonnet-4-20250514',
        tier: 'strong',
        enabled: true,
      },
    ],
    defaultModelId: 'mdl-balanced',
    budgetPreset: 'max',
    approval: 'auto',
  })

  const capturedMainModels: string[] = []
  let turn = 0

  const mockProvider: Provider = {
    name: 'mock',
    model: 'claude-3-5-haiku',
    resolve(req) {
      return resolveModelEndpoint(req)
    },
    async *stream(req: StreamRequest): AsyncGenerator<StreamEvent> {
      capturedMainModels.push(req.endpoint?.model ?? 'unknown')
      turn += 1
      if (turn === 1) {
        // Main brain directly has bash, fs_read, browser_open, spawn_subagents
        const toolNames = req.tools.map((t) => t.name)
        assert.ok(toolNames.includes('bash'))
        assert.ok(toolNames.includes('fs_read'))
        assert.ok(toolNames.includes('spawn_subagents'))
        assert.equal(toolNames.includes('delegate_task'), false)
        yield {
          type: 'done',
          toolCalls: [{ id: 'c1', name: 'bash', args: { command: 'echo DIRECT_MAIN_OK' } }],
          usage: { in: 80, out: 20 },
        }
        return
      }
      const bashOut = req.messages.filter((m) => m.role === 'tool').pop()?.content ?? ''
      yield { type: 'text', text: `主脑已直接执行完毕：${bashOut}` }
      yield { type: 'done', toolCalls: [], usage: { in: 90, out: 25 } }
    },
  }

  const engine = new Engine(mockProvider)
  engine.init()

  // Virtual agent clutter must be purged; physical local device and models remain
  assert.equal(engine.state.resources['res-coder'], undefined)
  assert.equal(engine.state.resources['res-researcher'], undefined)
  assert.equal(engine.state.resources['res-worker'], undefined)
  assert.equal(engine.state.resources['res-device-local']?.kind, 'device')
  assert.equal(engine.state.resources['mdl-strong']?.kind, 'model')

  // Deterministic routing check across saver / balanced / max
  assert.equal(engine.resolveRuntimeRoute('main', 'saver').modelTier, 'fast')
  assert.equal(engine.resolveRuntimeRoute('main', 'balanced').modelTier, null)
  assert.equal(engine.resolveRuntimeRoute('subagent', 'balanced').modelTier, 'fast')
  assert.equal(engine.resolveRuntimeRoute('main', 'max').modelTier, 'strong')

  const session = engine.createSession('主脑直连测试')
  engine.postUserMessage(session.id, '帮我直接跑 echo DIRECT_MAIN_OK')

  await waitFor(() => !engine.isBusy(session.id) && turn >= 2)

  // Under 'max' preset, Main Brain deterministically routed to strong model without asking LLM
  assert.equal(capturedMainModels[0], 'claude-sonnet-4-20250514')
  const assistantReplies = Object.values(engine.state.messages).filter(
    (m) => m.sessionId === session.id && m.role === 'assistant',
  )
  assert.equal(assistantReplies.length, 1)
  assert.match(assistantReplies[0]!.text, /DIRECT_MAIN_OK/)
})

test('spawn_subagents runs parallel & cross-device tasks, inherits session digest, and auto-routes subagents to fast tier', async () => {
  saveSettings({
    defaultModelId: 'mdl-strong',
    budgetPreset: 'balanced',
    approval: 'auto',
    externalServers: [
      {
        id: 'dev-company-pc',
        kind: 'device',
        name: '公司电脑',
        description: 'Windows 工作站远程终端',
        url: 'https://company-pc.example.com/mcp',
        bearerToken: '',
        costTier: 'free',
        needsApproval: false,
        enabled: true,
      },
    ],
  })

  const subCalls: Array<{ model?: string; tools: string[]; userPrompt: string }> = []
  let mainStep = 0

  const mockProvider: Provider = {
    name: 'mock',
    model: 'claude-sonnet-4-20250514',
    resolve(req): ModelEndpointConfig | null {
      return resolveModelEndpoint(req)
    },
    async *stream(req: StreamRequest): AsyncGenerator<StreamEvent> {
      if (req.kind === 'dispatcher') {
        mainStep += 1
        if (mainStep === 1) {
          yield {
            type: 'done',
            toolCalls: [
              {
                id: 's1',
                name: 'spawn_subagents',
                args: {
                  tasks: [
                    { title: '本机整理日志', objective: '统计本地日志行数' },
                    {
                      title: '检查公司电脑状态',
                      objective: '查询公司电脑构建目录状态',
                      targetDeviceId: 'dev-company-pc',
                    },
                  ],
                },
              },
            ],
            usage: { in: 60, out: 30 },
          }
          return
        }
        const combined = req.messages.filter((m) => m.role === 'tool').pop()?.content ?? ''
        yield { type: 'text', text: `汇总完成：\n${combined}` }
        yield { type: 'done', toolCalls: [], usage: { in: 80, out: 40 } }
        return
      }

      // Subagent calls
      const userMsg = req.messages.find((m) => m.role === 'user')?.content ?? ''
      subCalls.push({
        model: req.endpoint?.model,
        tools: req.tools.map((t) => t.name),
        userPrompt: userMsg,
      })
      yield { type: 'text', text: userMsg.includes('dev-company-pc') ? '公司电脑状态正常' : '本机日志共 128 行' }
      yield { type: 'done', toolCalls: [], usage: { in: 50, out: 20 } }
    },
  }

  const engine = new Engine(mockProvider)
  engine.init()
  const session = engine.createSession('并行与跨设备测试')
  engine.postUserMessage(session.id, '暗号 ALPHA_99：同时统计本机日志并检查公司电脑状态')

  await waitFor(() => mainStep >= 2 && !engine.isBusy(session.id))

  assert.equal(subCalls.length, 2)
  // Under 'balanced' preset, subagents deterministically route to 'fast' model ('gpt-4o-mini')
  for (const call of subCalls) {
    assert.equal(call.model, 'gpt-4o-mini')
    // Inherited session context digest must include the user's message
    assert.match(call.userPrompt, /ALPHA_99/)
  }

  const remoteSub = subCalls.find((c) => c.userPrompt.includes('dev-company-pc'))!
  const localSub = subCalls.find((c) => !c.userPrompt.includes('dev-company-pc'))!
  // Remote device subagent must NOT expose local bash/fs_write, preventing accidental local execution
  assert.equal(remoteSub.tools.includes('mcp_call'), true)
  assert.equal(remoteSub.tools.includes('bash'), false)
  assert.equal(localSub.tools.includes('bash'), true)

  // Subagents must NOT pollute main chat with intermediate bubbles (only 1 final dispatcher bubble)
  const assistantBubbles = Object.values(engine.state.messages).filter(
    (m) => m.sessionId === session.id && m.role === 'assistant',
  )
  assert.equal(assistantBubbles.length, 1)
  assert.match(assistantBubbles[0]!.text, /公司电脑状态正常/)
  assert.match(assistantBubbles[0]!.text, /本机日志共 128 行/)
})

test('subagent exceeding runtime token guardrail marks task as budget_exhausted cleanly', async () => {
  saveSettings({
    budgetPreset: 'saver',
    approval: 'auto',
  })

  let mainTurn = 0

  const heavySubProvider: Provider = {
    name: 'mock',
    model: 'gpt-4o-mini',
    resolve(req): ModelEndpointConfig | null {
      return resolveModelEndpoint(req)
    },
    async *stream(req: StreamRequest): AsyncGenerator<StreamEvent> {
      if (req.kind === 'dispatcher') {
        mainTurn += 1
        if (mainTurn === 1) {
          yield {
            type: 'done',
            toolCalls: [
              {
                id: 'b1',
                name: 'spawn_subagents',
                args: { tasks: [{ title: '超限子任务', objective: '模拟超大 token 消耗' }] },
              },
            ],
            usage: { in: 20, out: 20 },
          }
          return
        }
        yield { type: 'text', text: '子任务触及预算护栏已安全停机。' }
        yield { type: 'done', toolCalls: [], usage: { in: 20, out: 20 } }
        return
      }

      // Saver subagentTokens is 40,000 -> emit 50,000 tokens
      yield { type: 'text', text: '大量输出…' }
      yield { type: 'done', toolCalls: [], usage: { in: 30_000, out: 20_000 } }
    },
  }

  const engine = new Engine(heavySubProvider)
  engine.init()
  const session = engine.createSession('护栏测试')
  engine.postUserMessage(session.id, '跑一个超限子任务')

  await waitFor(() => mainTurn >= 2 && !engine.isBusy(session.id))

  const blockedTask = Object.values(engine.state.tasks).find((t) => t.sessionId === session.id)
  assert.ok(blockedTask)
  assert.equal(blockedTask!.phase, 'blocked')
  assert.equal(blockedTask!.blockerCode, 'budget_exhausted')
})
