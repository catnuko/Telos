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

test('model pool syncs into unified resource registry and supports dynamic bash worker allocation', async () => {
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
    defaultModelId: 'mdl-fast',
    budgetPreset: 'max',
    approval: 'auto',
  })

  const capturedRequests: Array<{ kind: string; tier?: ModelTier | null; tools: string[]; model?: string }> = []
  let dispatcherTurn = 0
  let workerTurn = 0
  let createdTaskId = ''

  const mockProvider: Provider = {
    name: 'mock',
    model: 'gpt-4o-mini',
    resolve(req) {
      return resolveModelEndpoint(req)
    },
    async *stream(req: StreamRequest): AsyncGenerator<StreamEvent> {
      capturedRequests.push({
        kind: req.kind,
        tier: req.tier,
        tools: req.tools.map((t) => t.name),
        model: req.endpoint?.model,
      })

      if (req.kind === 'dispatcher') {
        dispatcherTurn += 1
        if (dispatcherTurn === 1) {
          yield {
            type: 'done',
            toolCalls: [
              {
                id: 'c1',
                name: 'task_create',
                args: { title: '检查工作区', objective: '用 bash 打印一行确认标记' },
              },
            ],
            usage: { in: 50, out: 20 },
          }
          return
        }
        if (dispatcherTurn === 2) {
          const toolMsg = req.messages.filter((m) => m.role === 'tool').pop()?.content ?? ''
          const match = toolMsg.match(/task-[a-z0-9]+/i)
          createdTaskId = match?.[0] ?? ''
          yield {
            type: 'done',
            toolCalls: [
              {
                id: 'c2',
                name: 'delegate_task',
                args: {
                  taskId: createdTaskId,
                  resourceId: 'res-bash',
                  objective: '运行 echo TELOS_BASH_OK',
                  modelTier: 'strong',
                  maxSteps: 4,
                  rationale: '测试高档位脑力 + 单一 bash 工具调度',
                },
              },
            ],
            usage: { in: 60, out: 30 },
          }
          return
        }
        yield { type: 'text', text: '任务已完成，结果已确认。' }
        yield { type: 'done', toolCalls: [], usage: { in: 40, out: 15 } }
        return
      }

      // Worker turn: minimalist bash worker must ONLY receive the single 'bash' tool
      workerTurn += 1
      if (workerTurn === 1) {
        yield {
          type: 'done',
          toolCalls: [{ id: 'w1', name: 'bash', args: { command: 'echo TELOS_BASH_OK' } }],
          usage: { in: 100, out: 40 },
        }
        return
      }
      const bashOut = req.messages.filter((m) => m.role === 'tool').pop()?.content ?? ''
      yield { type: 'text', text: `执行成功：${bashOut}` }
      yield { type: 'done', toolCalls: [], usage: { in: 120, out: 30 } }
    },
  }

  const engine = new Engine(mockProvider)
  engine.init()

  // Unified resource pool must include models, minimalist bash agent, and local device
  assert.equal(engine.state.resources['mdl-fast']?.kind, 'model')
  assert.equal(engine.state.resources['mdl-strong']?.kind, 'model')
  assert.equal(engine.state.resources['res-bash']?.profile, 'bash')
  assert.equal(engine.state.resources['res-device-local']?.kind, 'device')

  const session = engine.createSession('资源调度测试')
  engine.postUserMessage(session.id, '帮我用 bash 测试下工作区')

  await waitFor(() => Boolean(createdTaskId && engine.state.tasks[createdTaskId]?.phase === 'completed'))

  const task = engine.state.tasks[createdTaskId]!
  assert.equal(task.allocation?.modelTier, 'strong')
  assert.equal(task.allocation?.modelId, 'mdl-strong')
  assert.equal(task.allocation?.maxSteps, 4)
  assert.equal(task.usage?.steps, 2)
  assert.equal((task.usage?.tokenIn ?? 0) + (task.usage?.tokenOut ?? 0), 290)

  const workerCall = capturedRequests.find((r) => r.kind === 'worker')
  assert.ok(workerCall)
  assert.deepEqual(workerCall.tools, ['bash'])
  assert.equal(workerCall.model, 'claude-sonnet-4-20250514')
})

test('worker exceeding allocated token budget blocks task with budget_exhausted', async () => {
  saveSettings({
    budgetPreset: 'max',
    approval: 'auto',
  })

  let dispatcherTurn = 0
  let taskId = ''

  const heavyWorkerProvider: Provider = {
    name: 'mock',
    model: 'gpt-4o-mini',
    resolve(req): ModelEndpointConfig | null {
      return resolveModelEndpoint(req)
    },
    async *stream(req: StreamRequest): AsyncGenerator<StreamEvent> {
      if (req.kind === 'dispatcher') {
        dispatcherTurn += 1
        if (dispatcherTurn === 1) {
          yield {
            type: 'done',
            toolCalls: [{ id: 'b1', name: 'task_create', args: { title: '超预算测试', objective: '测试 token 上限' } }],
            usage: { in: 10, out: 10 },
          }
          return
        }
        if (dispatcherTurn === 2) {
          const toolMsg = req.messages.filter((m) => m.role === 'tool').pop()?.content ?? ''
          taskId = toolMsg.match(/task-[a-z0-9]+/i)?.[0] ?? ''
          yield {
            type: 'done',
            toolCalls: [
              {
                id: 'b2',
                name: 'delegate_task',
                args: {
                  taskId,
                  resourceId: 'res-bash',
                  objective: '消耗超过 500 tokens',
                  modelTier: 'fast',
                  maxSteps: 3,
                  maxTokens: 500,
                },
              },
            ],
            usage: { in: 10, out: 10 },
          }
          return
        }
        yield { type: 'text', text: '任务因预算耗尽已暂停。' }
        yield { type: 'done', toolCalls: [], usage: { in: 10, out: 10 } }
        return
      }

      yield { type: 'text', text: '正在处理…' }
      yield { type: 'done', toolCalls: [], usage: { in: 400, out: 300 } }
    },
  }

  const engine = new Engine(heavyWorkerProvider)
  engine.init()
  const session = engine.createSession('预算护栏测试')
  engine.postUserMessage(session.id, '跑一个超预算任务')

  await waitFor(() => Boolean(taskId && engine.state.tasks[taskId]?.phase === 'blocked'))

  const task = engine.state.tasks[taskId]!
  assert.equal(task.phase, 'blocked')
  assert.equal(task.blockerCode, 'budget_exhausted')
  assert.match(task.blockerNote ?? '', /token 预算/)
})
