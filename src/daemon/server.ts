import { existsSync } from 'node:fs'
import { join } from 'node:path'
import Fastify, { type FastifyInstance } from 'fastify'
import websocket from '@fastify/websocket'
import fastifyStatic from '@fastify/static'
import type {
  ApprovalBody,
  CreateResourceBody,
  CreateTaskBody,
  DaemonMeta,
  HealthBody,
  PatchResourceBody,
  PatchTaskBody,
  SendMessageBody,
  ServerMsg,
} from '../shared/protocol'
import { config } from './config'
import type { Engine } from './engine'
import { mcpToken, mcpToolSpecs } from './mcp'
import { engineStatus, installOpencode, shutdownOpencode } from './opencode'
import { saveSettings, settingsState, type SettingsPatch } from './settings'
import { toWireState } from './store'

export async function createServer(engine: Engine): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, bodyLimit: 4 * 1024 * 1024 })
  await app.register(websocket)

  const startedAt = Date.now()
  /**
   * 就绪判定随模式走：
   *   single —— 只要执行内核在（主控也跑在它上面，不需要第二套 Key）
   *   split  —— 内核 + planner 的 Key 都得有
   */
  const ready = (): boolean =>
    engineStatus().installed && (config.engineMode === 'single' || Boolean(config.apiKey))

  const meta = (): DaemonMeta => ({
    version: config.version,
    provider: engine.providerName,
    model: engine.model,
    approval: config.approval,
    workspace: config.workspace,
    startedAt,
    ready: ready(),
  })

  app.get('/api/health', async (): Promise<HealthBody> => ({
    ok: true,
    version: config.version,
    uptimeMs: Date.now() - startedAt,
    provider: engine.providerName,
    model: engine.model,
    approval: config.approval,
    ready: ready(),
    sessions: Object.keys(engine.state.sessions).length,
    tasks: Object.keys(engine.state.tasks).length,
    resources: Object.keys(engine.state.resources).length,
  }))

  app.get('/api/bootstrap', async () => toWireState(engine.state))
  app.get('/api/sessions', async () => engine.listSessions())

  /* ── 记忆：技能树 / 习惯 / 归档 ───────────────────────── */

  app.get('/api/memory', async () => engine.memorySnapshot())

  app.post('/api/sessions', async (request, reply) => {
    const body = (request.body ?? {}) as { title?: string }
    return reply.code(201).send(engine.createSession(body.title?.trim() || '新会话'))
  })

  app.delete('/api/sessions/:id', async (request, reply) => {
    const { id } = request.params as { id: string }
    try {
      engine.deleteSession(id)
      return reply.code(204).send()
    } catch (err) {
      return reply.code(409).send({ error: errText(err) })
    }
  })

  app.get('/api/sessions/:id/messages', async (request, reply) => {
    const { id } = request.params as { id: string }
    if (!engine.state.sessions[id]) return reply.code(404).send({ error: '会话不存在' })
    return toWireState(engine.state).messages.filter((m) => m.sessionId === id)
  })

  app.post('/api/sessions/:id/messages', async (request, reply) => {
    const { id } = request.params as { id: string }
    const body = (request.body ?? {}) as SendMessageBody
    if (!body.text?.trim()) return reply.code(400).send({ error: 'text 不能为空' })
    try {
      return reply.code(202).send(engine.postUserMessage(id, body.text))
    } catch (err) {
      return reply.code(409).send({ error: errText(err) })
    }
  })

  app.post('/api/runs/:id/cancel', async (request, reply) => {
    const { id } = request.params as { id: string }
    const ok = engine.cancel(id)
    return reply.code(ok ? 202 : 404).send({ ok })
  })

  app.post('/api/tasks', async (request, reply) => {
    const body = (request.body ?? {}) as CreateTaskBody
    if (!body.title?.trim() || !body.objective?.trim()) {
      return reply.code(400).send({ error: 'title / objective 必填' })
    }
    const sessionId = body.sessionId ?? engine.listSessions()[0]?.id
    if (!sessionId) return reply.code(400).send({ error: '请先创建会话' })
    try {
      return reply
        .code(201)
        .send(
          engine.createTask(sessionId, {
            title: body.title,
            objective: body.objective,
            parentId: body.parentId ?? null,
            resourceId: body.resourceId ?? null,
          }),
        )
    } catch (err) {
      return reply.code(400).send({ error: errText(err) })
    }
  })

  app.patch('/api/tasks/:id', async (request, reply) => {
    const { id } = request.params as { id: string }
    try {
      return engine.patchTask(id, (request.body ?? {}) as PatchTaskBody)
    } catch (err) {
      return reply.code(400).send({ error: errText(err) })
    }
  })

  app.post('/api/resources', async (request, reply) => {
    const body = (request.body ?? {}) as CreateResourceBody
    if (!body.kind || !body.name?.trim() || !body.description?.trim()) {
      return reply.code(400).send({ error: 'kind / name / description 必填' })
    }
    try {
      return reply.code(201).send(engine.createResource(body))
    } catch (err) {
      return reply.code(400).send({ error: errText(err) })
    }
  })

  app.patch('/api/resources/:id', async (request, reply) => {
    const { id } = request.params as { id: string }
    try {
      return engine.patchResource(id, (request.body ?? {}) as PatchResourceBody)
    } catch (err) {
      return reply.code(400).send({ error: errText(err) })
    }
  })

  app.delete('/api/resources/:id', async (request, reply) => {
    const { id } = request.params as { id: string }
    try {
      engine.deleteResource(id)
      return reply.code(204).send()
    } catch (err) {
      return reply.code(400).send({ error: errText(err) })
    }
  })

  app.post('/api/approvals/:id', async (request, reply) => {
    const { id } = request.params as { id: string }
    const body = (request.body ?? {}) as ApprovalBody
    if (body.decision !== 'approved' && body.decision !== 'denied') {
      return reply.code(400).send({ error: 'decision 必须是 approved / denied' })
    }
    engine.resolveApproval(id, body.decision)
    return reply.code(202).send({ ok: true })
  })

  /* ── 设置：模型服务 / 执行内核 / 工作区与审批 ─────────── */

  app.get('/api/settings', async () => settingsState())

  app.post('/api/settings', async (request, reply) => {
    const body = (request.body ?? {}) as SettingsPatch
    try {
      const beforePermission = config.enginePermission
      const beforeMode = config.engineMode
      saveSettings(body)
      engine.reloadProvider()
      // 权限策略是 runtime 构造时的快照；模式变了要重挂 MCP。两者都得重建连接
      if (beforePermission !== config.enginePermission || beforeMode !== config.engineMode) {
        await shutdownOpencode()
      }
      return settingsState()
    } catch (err) {
      return reply.code(400).send({ error: errText(err) })
    }
  })

  /** 探测执行内核：设置页的「检测」按钮 */
  app.post('/api/settings/engine/probe', async () => engineStatus(true))

  /** 安装执行内核：把 opencode 装进项目依赖 */
  app.post('/api/settings/engine/install', async (_request, reply) => {
    const result = installOpencode()
    const status = engineStatus(true)
    if (!result.ok && !status.installed) {
      return reply.code(500).send({ ok: false, output: result.output, engine: status })
    }
    return { ok: true, output: result.output.slice(-1500), engine: status }
  })

  /** 试跑一次 planner：只发一个最短的请求，验证 baseUrl / Key / 模型是否真的通 */
  app.post('/api/settings/test', async (_request, reply) => {
    if (!config.apiKey) return reply.code(400).send({ ok: false, error: '还没有填写 API Key' })
    try {
      const res = await fetch(`${config.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${config.apiKey}` },
        body: JSON.stringify({
          model: config.model,
          messages: [{ role: 'user', content: 'ping' }],
          max_tokens: 1,
        }),
        signal: AbortSignal.timeout(15_000),
      })
      if (!res.ok) {
        return reply.code(400).send({ ok: false, error: `HTTP ${res.status} ${(await res.text()).slice(0, 200)}` })
      }
      return { ok: true, model: config.model }
    } catch (err) {
      return reply.code(400).send({ ok: false, error: errText(err) })
    }
  })

  /* ── 内部接口：只给 Telos 自己的 MCP 子进程用 ─────────── */

  /**
   * 这两个路由不走用户会话，而是 opencode 里的 MCP 子进程回连。
   * 靠启动时生成的随机 token 认门（只监听 127.0.0.1），
   * 没有 token 的一律 401 —— 否则本机任何进程都能替用户建任务、派 worker。
   */
  const internalAuth = (request: { headers: Record<string, unknown> }): boolean =>
    request.headers['x-telos-token'] === mcpToken()

  app.get('/internal/mcp/tools', async (request, reply) => {
    if (!internalAuth(request as unknown as { headers: Record<string, unknown> })) {
      return reply.code(401).send({ error: 'unauthorized' })
    }
    return { tools: mcpToolSpecs() }
  })

  app.post('/internal/mcp/call', async (request, reply) => {
    if (!internalAuth(request as unknown as { headers: Record<string, unknown> })) {
      return reply.code(401).send({ error: 'unauthorized' })
    }
    const body = (request.body ?? {}) as { sessionKey?: string; name?: string; arguments?: unknown }
    if (!body.name) return reply.code(400).send({ text: '缺少 name', isError: true })
    const args =
      body.arguments && typeof body.arguments === 'object' && !Array.isArray(body.arguments)
        ? (body.arguments as Record<string, unknown>)
        : {}
    try {
      const result = await engine.runMcpTool({
        sessionKey: body.sessionKey ?? '',
        name: body.name,
        args,
      })
      return { text: result.text, isError: !result.ok }
    } catch (err) {
      return reply.code(200).send({ text: errText(err), isError: true })
    }
  })

  /* ── SSE：给 CLI / 脚本 / 其它终端用，与 WS 等价 ─────── */

  app.get('/api/stream', async (request, reply) => {
    reply.hijack()
    const raw = reply.raw
    raw.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    const push = (msg: ServerMsg) => raw.write(`data: ${JSON.stringify(msg)}\n\n`)
    push({ t: 'ready', state: toWireState(engine.state), meta: meta() })

    const off = engine.subscribe((event) => push({ t: 'event', event }))
    const ping = setInterval(() => raw.write(': ping\n\n'), 20_000)
    request.raw.on('close', () => {
      clearInterval(ping)
      off()
      raw.end()
    })
  })

  /* ── WebSocket：web 终端的主通道 ─────────────────────── */

  app.get('/ws', { websocket: true }, (socket) => {
    const send = (msg: ServerMsg) => {
      if (socket.readyState === 1) socket.send(JSON.stringify(msg))
    }
    send({ t: 'ready', state: toWireState(engine.state), meta: meta() })

    const off = engine.subscribe((event) => send({ t: 'event', event }))
    socket.on('message', (raw: Buffer) => {
      try {
        const msg = JSON.parse(raw.toString()) as { t?: string }
        if (msg.t === 'ping') send({ t: 'pong', ts: Date.now() })
      } catch {
        // 忽略非法帧
      }
    })
    socket.on('close', off)
    socket.on('error', off)
  })

  /* ── 生产环境静态资源 ─────────────────────────────────── */

  const webDir = join(process.cwd(), 'dist', 'web')
  if (existsSync(webDir)) {
    await app.register(fastifyStatic, { root: webDir })
    app.setNotFoundHandler((request, reply) => {
      if (request.raw.url?.startsWith('/api') || request.raw.url?.startsWith('/ws')) {
        return reply.code(404).send({ error: 'not found' })
      }
      return reply.sendFile('index.html')
    })
  }

  return app
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
