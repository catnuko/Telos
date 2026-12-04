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
import { publicSettings, saveSettings, type RuntimeSettings } from './settings'
import { toWireState } from './store'

export async function createServer(engine: Engine): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, bodyLimit: 4 * 1024 * 1024 })
  await app.register(websocket)

  const startedAt = Date.now()
  const meta = (): DaemonMeta => ({
    version: config.version,
    provider: engine.providerName,
    model: engine.model,
    approval: config.approval,
    workspace: config.workspace,
    startedAt,
  })

  app.get('/api/health', async (): Promise<HealthBody> => ({
    ok: true,
    version: config.version,
    uptimeMs: Date.now() - startedAt,
    provider: engine.providerName,
    model: engine.model,
    approval: config.approval,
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

  /* ── 运行时设置：换执行内核 / 填 Key，不必重启 ─────── */

  app.get('/api/settings', async () => publicSettings(engine.providerName, engine.model))

  app.post('/api/settings', async (request, reply) => {
    const body = (request.body ?? {}) as Partial<RuntimeSettings>
    try {
      saveSettings(body)
      engine.reloadProvider()
      return publicSettings(engine.providerName, engine.model)
    } catch (err) {
      return reply.code(400).send({ error: errText(err) })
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
