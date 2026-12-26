import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { ModelEndpointConfig } from '../src/shared/protocol'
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

test('Omni Main Brain directly executes bash with the selected default model and zero virtual agent clutter', async () => {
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

  // Unified resource pool starts clean & empty (zero hardcoded virtual/builtin clutter)
  assert.equal(Object.keys(engine.state.resources).length, 0)

  // Verify unified resource CRUD + Vault-encrypted api_key secret masking
  const apiKeyRes = engine.createResource({
    kind: 'api_key',
    name: 'DeepSeek API Key',
    description: '用于翻译与摘要批处理脚本',
    envName: 'DEEPSEEK_API_KEY',
    secret: 'sk-test-secret-987654',
  })
  assert.equal(apiKeyRes.kind, 'api_key')
  assert.equal(apiKeyRes.envName, 'DEEPSEEK_API_KEY')
  assert.equal(apiKeyRes.hasSecret, true)
  assert.equal(apiKeyRes.secretMask, 'sk-t••••7654')
  assert.equal(JSON.stringify(engine.state.resources[apiKeyRes.id]).includes('987654'), false)
  assert.equal(engine.collectInjectedResourceEnv().DEEPSEEK_API_KEY, 'sk-test-secret-987654')

  const patchedRes = engine.patchResource(apiKeyRes.id, {
    name: 'DeepSeek 批处理密钥',
    content: '脚本直接读取 $DEEPSEEK_API_KEY',
  })
  assert.equal(patchedRes.name, 'DeepSeek 批处理密钥')
  assert.equal(patchedRes.content, '脚本直接读取 $DEEPSEEK_API_KEY')
  engine.deleteResource(apiKeyRes.id)
  assert.equal(engine.state.resources[apiKeyRes.id], undefined)
  assert.equal(engine.collectInjectedResourceEnv().DEEPSEEK_API_KEY, undefined)

  const session = engine.createSession('主脑直连测试')
  engine.postUserMessage(session.id, '帮我直接跑 echo DIRECT_MAIN_OK')

  await waitFor(() => !engine.isBusy(session.id) && turn >= 2)

  assert.equal(capturedMainModels[0], 'claude-3-5-haiku')
  const assistantReplies = Object.values(engine.state.messages).filter(
    (m) => m.sessionId === session.id && m.role === 'assistant',
  )
  assert.equal(assistantReplies.length, 1)
  assert.match(assistantReplies[0]!.text, /DIRECT_MAIN_OK/)
})

test('spawn_subagents runs parallel & cross-device tasks, inherits session digest, and uses the selected default model', async () => {
  saveSettings({
    defaultModelId: 'mdl-strong',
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
  for (const call of subCalls) {
    assert.equal(call.model, 'claude-sonnet-4-20250514')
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

test('dispatcher and subagent continue tools after exceeding former cumulative token limits', async () => {
  saveSettings({
    approval: 'auto',
  })

  let mainTurn = 0
  let workerTurn = 0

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
                args: { tasks: [{ title: '长子任务', objective: '模拟累计 token 消耗' }] },
              },
            ],
            usage: { in: 160_000, out: 19_512 },
          }
          return
        }
        assert.match(req.messages.at(-1)!.content, /子任务正常完成/)
        yield { type: 'text', text: '主任务正常完成。' }
        yield { type: 'done', toolCalls: [], usage: { in: 20, out: 20 } }
        return
      }

      workerTurn += 1
      if (workerTurn === 1) {
        yield {
          type: 'done',
          toolCalls: [{ id: 'heavy-worker-tool', name: 'bash', args: { command: 'echo TOKEN_LIMIT_REMOVED' } }],
          usage: { in: 90_000, out: 20_000 },
        }
        return
      }
      assert.match(req.messages.at(-1)!.content, /TOKEN_LIMIT_REMOVED/)
      yield { type: 'text', text: '子任务正常完成' }
      yield { type: 'done', toolCalls: [], usage: { in: 10, out: 5 } }
    },
  }

  const engine = new Engine(heavySubProvider)
  engine.init()
  const session = engine.createSession('护栏测试')
  engine.postUserMessage(session.id, '跑一个超限子任务')

  await waitFor(() => mainTurn >= 2 && !engine.isBusy(session.id))

  assert.equal(workerTurn, 2)
  const task = Object.values(engine.state.tasks).find((t) => t.sessionId === session.id)
  assert.ok(task)
  assert.equal(task.phase, 'completed')
  assert.equal(task.allocation?.maxTokens, undefined)
  assert.equal(task.usage?.tokenIn, 90_010)
  assert.equal(task.usage?.tokenOut, 20_005)
  const mainRun = Object.values(engine.state.runs).find(r => r.sessionId === session.id && r.agent === 'dispatcher')
  assert.equal(mainRun?.status, 'completed')
  assert.equal(mainRun?.tokenIn, 160_020)
  assert.equal(mainRun?.tokenOut, 19_532)
})

test('resource_create always asks user confirmation even when approval=auto and injects encrypted env into bash', async () => {
  saveSettings({
    approval: 'auto',
    externalServers: [],
  })

  let step = 0
  const conversationalProvider: Provider = {
    name: 'mock',
    model: 'claude-3-5-haiku',
    resolve(req): ModelEndpointConfig | null {
      return resolveModelEndpoint(req)
    },
    async *stream(req: StreamRequest): AsyncGenerator<StreamEvent> {
      step += 1
      if (step === 1) {
        yield {
          type: 'done',
          toolCalls: [
            {
              id: 'rc1',
              name: 'resource_create',
              args: {
                kind: 'api_key',
                name: '翻译服务密钥',
                description: '用于本地脚本调用翻译接口',
                envName: 'TRANSLATE_API_KEY',
                secret: 'sk-live-super-secret-8899',
              },
            },
          ],
          usage: { in: 30, out: 25 },
        }
        return
      }
      if (step === 2) {
        yield {
          type: 'done',
          toolCalls: [
            {
              id: 'b2',
              name: 'bash',
              args: { command: process.platform === 'win32'
                ? 'Write-Output "LEN=$($env:TRANSLATE_API_KEY.Length)"'
                : 'printf "LEN=%s" "${#TRANSLATE_API_KEY}"' },
            },
          ],
          usage: { in: 30, out: 20 },
        }
        return
      }
      const lastOut = req.messages.filter((m) => m.role === 'tool').pop()?.content ?? ''
      yield { type: 'text', text: `资源已沉淀并验证：${lastOut}` }
      yield { type: 'done', toolCalls: [], usage: { in: 30, out: 20 } }
    },
  }

  const engine = new Engine(conversationalProvider)
  engine.init()
  assert.equal(Object.keys(engine.state.resources).length, 0)

  const session = engine.createSession('对话沉淀资源测试')
  engine.postUserMessage(session.id, '帮我把这个翻译 API Key 存成资源并验证环境变量长度')

  // Even under approval='auto', resource_create MUST pause and ask user confirmation
  await waitFor(() =>
    Object.values(engine.state.approvals).some(
      (a) => a.sessionId === session.id && a.tool === 'resource_create' && a.status === 'pending',
    ),
  )

  const pending = Object.values(engine.state.approvals).find(
    (a) => a.sessionId === session.id && a.tool === 'resource_create' && a.status === 'pending',
  )!
  assert.match(pending.title, /API Key/)
  // Secret must be masked in approval card & tool args
  assert.equal(pending.detail.includes('8899') && pending.detail.includes('super-secret'), false)
  const toolRecord = engine.state.tools['rc1']
  assert.equal(JSON.stringify(toolRecord?.args).includes('super-secret'), false)

  assert.equal(engine.resolveApproval(pending.id, 'approved'), true)
  await waitFor(() => step >= 3 && !engine.isBusy(session.id))

  const allRes = Object.values(engine.state.resources)
  assert.equal(allRes.length, 1)
  assert.equal(allRes[0]!.kind, 'api_key')
  assert.equal(allRes[0]!.envName, 'TRANSLATE_API_KEY')
  assert.equal(allRes[0]!.hasSecret, true)

  const reply = Object.values(engine.state.messages).find(
    (m) => m.sessionId === session.id && m.role === 'assistant',
  )
  assert.ok(reply)
  // 'sk-live-super-secret-8899' length is 25
  assert.match(reply!.text, /LEN=25/)
  // Verify Generative UI resource_card payload persisted on ToolCallRecord
  assert.equal(engine.state.tools['rc1']?.ui?.kind, 'resource_card')
  assert.equal(engine.state.tools['rc1']?.ui?.action, 'created')
})

test('Open dynamic resource types (custom kind/categoryLabel/fields) and Generative UI cards (task_card + custom_card) work end-to-end', async () => {
  saveSettings({
    approval: 'auto',
    externalServers: [],
  })

  let step = 0
  const genUiProvider: Provider = {
    name: 'mock',
    model: 'claude-3-5-haiku',
    resolve(req): ModelEndpointConfig | null {
      return resolveModelEndpoint(req)
    },
    async *stream(): AsyncGenerator<StreamEvent> {
      step += 1
      if (step === 1) {
        yield {
          type: 'done',
          toolCalls: [
            {
              id: 'dyn1',
              name: 'resource_create',
              args: {
                kind: 'database',
                categoryLabel: '数据库连接',
                icon: 'database',
                fields: { 主机: 'pg.home.local:5432', 库名: 'telos_analytics' },
                name: '家庭分析库',
                description: '用于存储本地账单与统计指标的 PostgreSQL 库',
                envName: 'PG_HOME_PASS',
                secret: 'pg-pass-2026-xyz',
              },
            },
            {
              id: 'tsk1',
              name: 'task_create',
              args: {
                title: '迁移月度账单到家庭分析库',
                objective: '导入 CSV 并生成汇总视图',
              },
            },
            {
              id: 'ui1',
              name: 'render_ui_card',
              args: {
                title: '数据库就绪概览',
                badge: 'Generative UI',
                accent: 'cyan',
                metrics: [{ label: '待导入月份', value: '12 个月' }],
                actions: [{ label: '立即开始导入', prompt: '现在开始导入全部账单', style: 'primary' }],
              },
            },
          ],
          usage: { in: 40, out: 35 },
        }
        return
      }
      yield { type: 'text', text: '动态数据库资源、事务与交互面板均已就绪。' }
      yield { type: 'done', toolCalls: [], usage: { in: 25, out: 15 } }
    },
  }

  const engine = new Engine(genUiProvider)
  engine.init()
  const session = engine.createSession('动态类型与生成式卡片测试')
  engine.postUserMessage(session.id, '帮我登记家庭 PostgreSQL 数据库并建立账单迁移事务')

  await waitFor(() =>
    Object.values(engine.state.approvals).some(
      (a) => a.sessionId === session.id && a.tool === 'resource_create' && a.status === 'pending',
    ),
  )

  const pending = Object.values(engine.state.approvals).find(
    (a) => a.sessionId === session.id && a.tool === 'resource_create' && a.status === 'pending',
  )!
  assert.equal(pending.ui?.kind, 'resource_card')
  assert.equal(pending.ui?.resource?.kind, 'database')
  assert.equal(pending.ui?.resource?.categoryLabel, '数据库连接')
  assert.equal(pending.ui?.resource?.fields?.['库名'], 'telos_analytics')

  assert.equal(engine.resolveApproval(pending.id, 'approved'), true)
  await waitFor(() => step >= 2 && !engine.isBusy(session.id))

  const dbRes = Object.values(engine.state.resources).find((r) => r.kind === 'database')
  assert.ok(dbRes)
  assert.equal(dbRes!.categoryLabel, '数据库连接')
  assert.equal(dbRes!.fields?.['主机'], 'pg.home.local:5432')
  assert.equal(engine.collectInjectedResourceEnv().PG_HOME_PASS, 'pg-pass-2026-xyz')

  assert.equal(engine.state.tools['dyn1']?.ui?.kind, 'resource_card')
  assert.equal(engine.state.tools['tsk1']?.ui?.kind, 'task_card')
  assert.equal(engine.state.tools['ui1']?.ui?.kind, 'custom_card')
  assert.equal(engine.state.tools['ui1']?.ui?.actions?.[0]?.label, '立即开始导入')

  // Verify exportResourceSecrets & mergeStandaloneDelta preserve bidirectional mobile-desktop continuity
  const exportedSecrets = engine.exportResourceSecrets()
  assert.equal(exportedSecrets[dbRes!.id], 'pg-pass-2026-xyz')

  const mergeSummary = engine.mergeStandaloneDelta({
    sessions: [{ id: 'ses-mobile-offline', title: '离线手机会话', createdAt: 1000, updatedAt: 2000 }],
    messages: [
      {
        id: 'msg-mobile-1',
        seq: 1,
        sessionId: 'ses-mobile-offline',
        runId: null,
        role: 'user',
        agent: null,
        text: '在手机离线时记一条想法',
        createdAt: 1500,
      },
    ],
    tasks: [
      {
        id: 'tsk-mobile-1',
        sessionId: 'ses-mobile-offline',
        parentId: null,
        title: '手机离线登记事务',
        objective: '重连后同步到电脑',
        phase: 'pending',
        resourceId: null,
        runId: null,
        blockerCode: null,
        blockerNote: null,
        createdAt: 1600,
        updatedAt: 1600,
        revision: 1,
      },
    ],
    resources: [
      {
        id: 'res-mobile-hook',
        kind: 'webhook',
        categoryLabel: '通知与机器人',
        name: '手机添加的飞书群通知',
        description: '离线沉淀并在重连时合并',
        secret: 'hook-sec-1234',
      },
    ],
  })
  assert.equal(mergeSummary.mergedSessions, 1)
  assert.equal(mergeSummary.mergedMessages, 1)
  assert.equal(mergeSummary.mergedTasks, 1)
  assert.equal(mergeSummary.mergedResources, 1)
  assert.equal(engine.state.messages['msg-mobile-1']?.text, '在手机离线时记一条想法')
  assert.equal(engine.exportResourceSecrets()['res-mobile-hook'], 'hook-sec-1234')
})

test('main chat runs past the old 40-step ceiling and can still be cancelled', async () => {
  for (const cancel of [false, true]) {
    let turn = 0
    const provider: Provider = {
      name: 'mock',
      model: 'mock',
      resolve: (req) => resolveModelEndpoint(req),
      async *stream(req) {
        turn++
        if (turn === 45 && cancel) {
          await new Promise<void>((resolve) => {
            req.signal.addEventListener('abort', () => resolve(), { once: true })
          })
          return
        }
        if (turn < 45) {
          yield {
            type: 'done', toolCalls: [{ id: 'list-' + turn, name: 'task_list', args: {} }],
            usage: { in: 5, out: 1 },
          }
          return
        }
        yield { type: 'text', text: 'done' }
        yield { type: 'done', toolCalls: [], usage: { in: 3, out: 1 } }
      },
    }
    const engine = new Engine(provider)
    engine.init()
    const session = engine.createSession('long run')
    engine.postUserMessage(session.id, 'long run')
    await waitFor(() => turn === 45)
    if (cancel) assert.equal(engine.cancel(engine.activeRun(session.id)!.id), true)
    await waitFor(() => !engine.isBusy(session.id))
    const run = Object.values(engine.state.runs).find((r) => r.sessionId === session.id)!
    assert.equal(run.status, cancel ? 'cancelled' : 'completed')
    assert.equal(run.stepCount, 45)
    assert.equal(Object.values(engine.state.tools).filter((t) => t.runId === run.id && t.status === 'ok').length, 44)
  }
})
