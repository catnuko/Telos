import { inspectBrowser, type BrowserPrefs } from './ego/settings'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify'
import websocket from '@fastify/websocket'
import fastifyStatic from '@fastify/static'
import type {
  ApprovalBody,
  AuthStatusBody,
  ConnectedClientView,
  CreateResourceBody,
  CreateScheduleBody,
  CreateTaskBody,
  DaemonMeta,
  DiscoveredModelOption,
  HealthBody,
  LiveBrowserActionBody,
  LiveBrowserState,
  ModelDiscoverBody,
  ModelDiscoverResult,
  ModelTestBody,
  PatchResourceBody,
  PatchScheduleBody,
  PatchTaskBody,
  SendMessageBody,
  ServerMsg,
  SpaceActionBody,
  SpaceRollbackBody,
  UpdateSpaceDataBody,
  UpsertSpaceBody,
} from '../shared/protocol'
import {
  buildClearSessionCookie,
  buildSessionCookie,
  extractCookie,
  isAllowedWebSocketOrigin,
  isDirectLocalOwnerRequest,
  isRequestAuthorized,
  isSecureRequest,
  issueDeviceSessionCookie,
  parseGrantCookie,
  revokeSessionGrant,
  SESSION_COOKIE_NAME,
  verifyAccessToken,
} from './auth'
import {
  getAttachmentById,
  readAttachmentBuffer,
  resolveAttachmentsByIds,
  SAFE_INLINE_MIMES,
  saveUploadedAttachment,
} from './attachments'
import {
  getLiveBrowserFrame,
  onBrowserReturn, onBrowserVerification,
  getLiveBrowserState,
  chooseTask, updateBrowserSettings,
  performLiveBrowserAction,
  subscribeBrowserState,
} from './browser'
import {
  attachClientSocket,
  clientKeyFromRequest,
  clearClientRevocation,
  disconnectClient,
  isClientRevoked,
  listConnectedClients,
  touchClient,
} from './clients'
import { APP_ROOT, config } from './config'
import { installNotifications } from './notifications'
import type { Engine } from './engine'
import { discoverMcpModels, probeExternalServer } from './mcp-client'
import { consumePairCode, createPairCode, discoverConnectionRoutes } from './network'
import { discoverGatewayModels, testModelEndpoint } from './provider'
import {
  getExternalServerById,
  getModelEndpointById,
  hasReadyModel,
  listExternalServers,
  listModelEndpoints,
  recordEndpointModels,
  recordExternalProbe,
  saveSettings,
  settingsState,
  type SettingsPatch,
} from './settings'
import { toWireState } from './store'
import { getOrCreateRelayIdentity, relayTunnel } from './tunnel'

export interface ServerHooks {
  onRebindHost?: (nextHost: string) => void
}

export async function createServer(engine: Engine, hooks?: ServerHooks): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, bodyLimit: 16 * 1024 * 1024, forceCloseConnections: true })
  await app.register(websocket)

  const startedAt = Date.now()
  const ready = (): boolean => hasReadyModel()

  // 登录与配对口令防暴力猜解限流（按源 IP 60 秒窗口最多允许 10 次失败）
  const authFailures = new Map<string, { count: number; resetAt: number }>()
  const clientSourceKey = (req: FastifyRequest): string =>
    String(req.headers['x-forwarded-for'] ?? req.ip ?? 'local').split(',')[0]?.trim() || 'local'
  const isRateLimited = (req: FastifyRequest): boolean => {
    const entry = authFailures.get(clientSourceKey(req))
    if (!entry) return false
    if (Date.now() > entry.resetAt) {
      authFailures.delete(clientSourceKey(req))
      return false
    }
    return entry.count >= 10
  }
  const recordAuthFailure = (req: FastifyRequest): void => {
    const key = clientSourceKey(req)
    const now = Date.now()
    const cur = authFailures.get(key)
    if (!cur || now > cur.resetAt) {
      authFailures.set(key, { count: 1, resetAt: now + 60_000 })
    } else {
      cur.count += 1
    }
  }
  const clearAuthFailure = (req: FastifyRequest): void => {
    authFailures.delete(clientSourceKey(req))
  }

  app.addHook('onSend', async (_request, reply, payload) => {
    if (!reply.hasHeader('X-Content-Type-Options')) {
      reply.header('X-Content-Type-Options', 'nosniff')
    }
    if (!reply.hasHeader('X-Frame-Options')) {
      reply.header('X-Frame-Options', 'SAMEORIGIN')
    }
    if (!reply.hasHeader('Referrer-Policy')) {
      reply.header('Referrer-Policy', 'no-referrer')
    }
    return payload
  })

  const PUBLIC_API_PATHS = new Set([
    '/api/health',
    '/api/auth/status',
    '/api/auth/login',
    '/api/auth/logout',
    '/api/auth/pair-exchange',
  ])
  app.addHook('onRequest', async (request, reply) => {
    const urlPath = (request.raw.url ?? '/').split('?')[0] ?? '/'
    if (urlPath === '/ws' && !isAllowedWebSocketOrigin(request)) {
      return reply.code(403).send({ error: '禁止跨站 WebSocket 连接', code: 'origin_not_allowed' })
    }
    const isApiOrWs = urlPath.startsWith('/api') || urlPath === '/ws'
    const isLocalOwner = isDirectLocalOwnerRequest(request)
    if (!isLocalOwner && isApiOrWs && !PUBLIC_API_PATHS.has(urlPath) && isClientRevoked(request)) {
      reply.header('Set-Cookie', buildClearSessionCookie())
      return reply.code(401).send({ error: '该设备会话已被主控端断开，请重新配对或验证口令', code: 'device_revoked' })
    }

    const token = config.accessToken.trim()
    if ((urlPath.startsWith('/api/live/browser') || urlPath.startsWith('/api/settings/browser')) &&
        !isLocalOwner && !token && (getLiveBrowserState().active || urlPath.startsWith('/api/settings/browser'))) {
      return reply.code(403).send({error:'远程浏览器需先在主机配置 Telos 访问口令'})
    }
    if (token && isApiOrWs && !PUBLIC_API_PATHS.has(urlPath)) {
      if (!isRequestAuthorized(request, token)) {
        return reply.code(401).send({ error: '需要访问口令验证', code: 'auth_required' })
      }
    }

    if (isApiOrWs && !PUBLIC_API_PATHS.has(urlPath)) {
      touchClient(request)
    }
  })

  const notifications = installNotifications(app, engine, () => getOrCreateRelayIdentity().nodeId)
  const meta = (): DaemonMeta => ({
    version: config.version,
    provider: engine.providerName,
    model: engine.model,
    approval: config.approval,
    workspace: config.workspace,
    startedAt,
    assistantName: engine.assistantName,
    ready: ready(),
  })

  app.get('/api/health', async (): Promise<HealthBody> => ({
    ok: true,
    nodeId: getOrCreateRelayIdentity().nodeId,
    version: config.version,
    uptimeMs: Date.now() - startedAt,
    provider: engine.providerName,
    model: engine.model,
    approval: config.approval,
    ready: ready(),
    authRequired: config.accessToken.trim().length > 0,
    sessions: Object.keys(engine.state.sessions).length,
    tasks: Object.keys(engine.state.tasks).length,
    resources: Object.keys(engine.state.resources).length,
    schedules: Object.keys(engine.state.schedules).length,
    spaces: Object.keys(engine.state.spaces).length,
  }))

  app.get('/api/auth/status', async (request): Promise<AuthStatusBody> => {
    if (isDirectLocalOwnerRequest(request)) {
      return { required: false, authenticated: true }
    }
    const required = config.accessToken.trim().length > 0
    const revoked = isClientRevoked(request)
    return {
      required: required || revoked,
      authenticated: !revoked && (!required || isRequestAuthorized(request, config.accessToken)),
    }
  })

  app.post('/api/auth/login', async (request, reply) => {
    if (isRateLimited(request)) {
      return reply.code(429).send({ error: '尝试次数过多，请 1 分钟后再试' })
    }
    const required = config.accessToken.trim()
    if (!required) {
      clearAuthFailure(request)
      clearClientRevocation(request)
      return { ok: true }
    }
    const body = (request.body ?? {}) as { token?: string }
    if (!verifyAccessToken(String(body.token ?? ''), required)) {
      recordAuthFailure(request)
      return reply.code(401).send({ error: '访问口令不正确' })
    }
    clearAuthFailure(request)
    const { cookieHeader } = issueDeviceSessionCookie({
      token: required,
      secure: isSecureRequest(request),
      ip: String(request.headers['x-forwarded-for'] ?? request.ip ?? ''),
      ua: String(request.headers['user-agent'] ?? ''),
    })
    request.headers.cookie = cookieHeader.split(';')[0]
    clearClientRevocation(request)
    reply.header('Set-Cookie', cookieHeader)
    return { ok: true }
  })

  app.post('/api/auth/logout', async (request, reply) => {
    notifications.revokeClient(clientKeyFromRequest(request).id)
    const cookieVal = extractCookie(request.headers.cookie, SESSION_COOKIE_NAME)
    const parsed = parseGrantCookie(cookieVal)
    if (parsed) {
      revokeSessionGrant(parsed.grantId)
    }
    reply.header('Set-Cookie', buildClearSessionCookie())
    return { ok: true }
  })

  /** 生成 5 分钟内单次有效的手机扫码配对码（内嵌多通道自动优选路由表） */
  app.post('/api/auth/pair-code', async () => createPairCode(config.port))

  /** 返回当前主机的有序连接路由表（LAN -> Tailscale -> Public -> Relay），供已配对手机动态同步最新通道 */
  app.get('/api/network/routes', async () => ({
    nodeId: getOrCreateRelayIdentity().nodeId,
    routes: discoverConnectionRoutes(config.port),
  }))

  /** 原生客户端扫码一次性配对交换：直接签发跨通道通用 SessionGrant 与完整有序路由表，零外部浏览器跳转 */
  app.post('/api/auth/pair-exchange', async (request, reply) => {
    if (isRateLimited(request)) {
      return reply.code(429).send({ error: '尝试次数过多，请 1 分钟后再试' })
    }
    const body = (request.body ?? {}) as { code?: string }
    const code = String(body.code ?? '').trim()
    if (!code || !consumePairCode(code)) {
      recordAuthFailure(request)
      return reply.code(400).send({ error: '配对二维码已过期或已被使用' })
    }
    clearAuthFailure(request)
    const token = config.accessToken.trim()
    const { cookieHeader, cookieValue } = issueDeviceSessionCookie({
      token,
      secure: isSecureRequest(request),
      ip: String(request.headers['x-forwarded-for'] ?? request.ip ?? ''),
      ua: String(request.headers['user-agent'] ?? ''),
    })
    request.headers.cookie = cookieHeader.split(';')[0]
    clearClientRevocation(request)
    reply.header('Set-Cookie', cookieHeader)
    touchClient(request)
    return {
      ok: true,
      nodeId: getOrCreateRelayIdentity().nodeId,
      sessionCookieName: 'telos_session',
      sessionCookieValue: cookieValue,
      routes: discoverConnectionRoutes(config.port),
    }
  })

  /** 手机扫码入口：消费一次性配对码 -> 签发 30 天设备绑定 HttpOnly 会话 Cookie -> 重定向到主页 */
  app.get('/pair', async (request, reply) => {
    const query = (request.query ?? {}) as { code?: string }
    const code = String(query.code ?? '').trim()
    if (!code || !consumePairCode(code)) {
      return reply
        .code(400)
        .type('text/html; charset=utf-8')
        .send(
          '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">' +
            '<body style="background:#0f151e;color:#e6eef8;font-family:system-ui;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px;text-align:center">' +
            '<div><h2>配对二维码已过期或已被使用</h2><p style="color:#93a6be">请在电脑端「设置 → 移动端」重新生成二维码，或直接返回输入访问口令。</p>' +
            '<a href="/" style="display:inline-block;margin-top:12px;padding:10px 18px;border-radius:10px;background:#4a8fd0;color:#ffffff;text-decoration:none;font-weight:600">前往 Telos</a></div></body>',
        )
    }
    const token = config.accessToken.trim()
    const { cookieHeader } = issueDeviceSessionCookie({
      token,
      secure: isSecureRequest(request),
      ip: String(request.headers['x-forwarded-for'] ?? request.ip ?? ''),
      ua: String(request.headers['user-agent'] ?? ''),
    })
    request.headers.cookie = cookieHeader.split(';')[0]
    clearClientRevocation(request)
    reply.header('Set-Cookie', cookieHeader)
    return reply.redirect('/')
  })

  /* ── 已连接设备管理（手机端 / 桌面端 / 浏览器实时连接列表与断开） ── */

  app.get('/api/devices', async (request): Promise<{ devices: ConnectedClientView[] }> => ({
    devices: listConnectedClients(request),
  }))

  app.delete('/api/devices/:id', async (request, reply) => {
    const { id } = request.params as { id: string }
    const ok = disconnectClient(id)
    if (ok) notifications.revokeClient(id)
    if (!ok) return reply.code(404).send({ error: '设备不存在或已断开' })
    return { ok: true }
  })

  /* ── 本机实时浏览器视窗（Muse 式观察、点击/输入与接管/交还） ──── */

  app.get('/api/live/browser', async (): Promise<LiveBrowserState> => getLiveBrowserState())

  onBrowserVerification(id=>engine.browserVerificationNeeded(id))
  onBrowserReturn((summary,id)=>{void engine.resumeAfterBrowserHandback(summary,id).catch(()=>undefined)})
  app.get('/api/settings/browser',()=>inspectBrowser())
  app.post('/api/settings/browser/test',async (request,reply)=>{
    try {
      return await inspectBrowser(true, request.body as BrowserPrefs | undefined)
    } catch(err) {return reply.code(400).send({error:errText(err)})}
  })
  app.post('/api/settings/browser',async (request,reply)=>{
    try {
      updateBrowserSettings(request.body as BrowserPrefs)
      return await inspectBrowser()
    } catch(err) {return reply.code(400).send({error:errText(err)})}
  })
  app.post('/api/live/browser/select',async(request,reply)=>{
    try {return chooseTask((request.body as {id:string}).id)}
    catch(err) {return reply.code(409).send({error:errText(err)})}
  })
  app.get('/api/live/browser/frame', async (request, reply) => {
    const q=request.query as {taskId?:string;clientSeq?:string;quality?:string}
    reply.header('Cache-Control','no-store')
    try {
      const frame=await getLiveBrowserFrame(q.taskId,Number(q.clientSeq),Number(q.quality))
      if(!frame?.data) return reply.code(204).send()
      reply.header('Content-Type','image/jpeg')
      reply.header('X-Telos-Frame-Seq',String(frame.seq))
      return reply.send(frame.data)
    } catch {return reply.code(204).send()}
  })
  app.post('/api/live/browser/action',async(request,reply)=>{
    if (!config.accessToken.trim() && !isDirectLocalOwnerRequest(request) &&
        !['takeover','handback','close'].includes((request.body as LiveBrowserActionBody)?.action))
      return reply.code(403).send({error:'请先在主机配置 Telos 访问口令'})
    try {return await performLiveBrowserAction(request.body as LiveBrowserActionBody,clientKeyFromRequest(request).id)}
    catch(err) {return reply.code(400).send({error:errText(err),state:getLiveBrowserState()})}
  })

  /* ── 多模态附件上传与访问 ───────────────────────────────── */

  app.post('/api/attachments', async (request, reply) => {
    const body = (request.body ?? {}) as { name?: string; mimeType?: string; dataBase64?: string }
    if (!body.name?.trim() || !body.dataBase64?.trim()) {
      return reply.code(400).send({ error: '缺少文件名或文件内容（name / dataBase64）' })
    }
    try {
      return reply.code(201).send(
        saveUploadedAttachment({
          name: body.name,
          mimeType: body.mimeType,
          dataBase64: body.dataBase64,
        }),
      )
    } catch (err) {
      return reply.code(400).send({ error: errText(err) })
    }
  })

  app.get('/api/attachments/:id', async (request, reply) => {
    const { id } = request.params as { id: string }
    const att = getAttachmentById(id)
    if (!att) return reply.code(404).send({ error: '附件不存在' })
    const buf = readAttachmentBuffer(att)
    if (!buf) return reply.code(404).send({ error: '附件文件已丢失' })
    const isSafeInline = SAFE_INLINE_MIMES.has(att.mimeType)
    const disposition = isSafeInline ? 'inline' : 'attachment'
    reply.header('Content-Type', isSafeInline ? att.mimeType : 'application/octet-stream')
    reply.header('Cache-Control', 'private, max-age=3600')
    reply.header('Content-Security-Policy', "default-src 'none'; sandbox")
    reply.header('X-Content-Type-Options', 'nosniff')
    reply.header('Content-Disposition', `${disposition}; filename="${encodeURIComponent(att.name)}"`)
    return reply.send(buf)
  })

  app.get('/api/bootstrap', async () => toWireState(engine.state))
  app.get('/api/sessions', async () => engine.listSessions())
  app.get('/api/memory', async () => engine.memorySnapshot())

  /* ── Muse 风格个人灵魂、主人画像、长期记忆与人脉档案 ────── */

  app.get('/api/persona', async () => engine.personaSnapshot())

  app.put('/api/persona', async (request, reply) => {
    const body = (request.body ?? {}) as { target?: string; content?: string; mode?: 'replace' | 'append' }
    if (!body.target?.trim() || typeof body.content !== 'string') {
      return reply.code(400).send({ error: 'target 与 content 必填' })
    }
    try {
      engine.updatePersona(body.target, body.content, body.mode === 'append' ? 'append' : 'replace')
      return engine.personaSnapshot()
    } catch (err) {
      return reply.code(400).send({ error: errText(err) })
    }
  })

  app.post('/api/persona/name', async (request, reply) => {
    const body = (request.body ?? {}) as { name?: string }
    if (typeof body.name !== 'string') {
      return reply.code(400).send({ error: 'name 必填' })
    }
    try {
      const assistantName = engine.setAssistantName(body.name)
      return { ok: true, assistantName }
    } catch (err) {
      return reply.code(400).send({ error: errText(err) })
    }
  })

  app.get('/api/persona/avatar', async (_request, reply) => {
    const buf = engine.getAssistantAvatar()
    if (!buf) return reply.code(404).send({ error: '尚未设置自定义形象' })
    reply.header('Content-Type', 'image/jpeg')
    reply.header('Cache-Control', 'private, no-cache')
    reply.header('Content-Security-Policy', "default-src 'none'; sandbox")
    reply.header('X-Content-Type-Options', 'nosniff')
    return reply.send(buf)
  })

  app.post('/api/persona/avatar', async (request, reply) => {
    const body = (request.body ?? {}) as { dataBase64?: string }
    if (typeof body.dataBase64 !== 'string' || !body.dataBase64.trim()) {
      return reply.code(400).send({ error: 'dataBase64 必填' })
    }
    const cleaned = body.dataBase64.replace(/^data:[^;]+;base64,/i, '').trim()
    const buf = Buffer.from(cleaned, 'base64')
    if (buf.length === 0 || buf.length > 5 * 1024 * 1024) {
      return reply.code(400).send({ error: '头像图片无效或超过 5MB 上限' })
    }
    const avatarUpdatedAt = engine.setAssistantAvatar(buf)
    return { ok: true, avatarUpdatedAt }
  })

  app.delete('/api/persona/avatar', async () => {
    engine.clearAssistantAvatar()
    return { ok: true, avatarUpdatedAt: null }
  })

  app.delete('/api/persona', async (request, reply) => {
    const query = (request.query ?? {}) as { target?: string }
    const body = (request.body ?? {}) as { target?: string }
    const target = (query.target ?? body.target ?? '').trim()
    if (!target) return reply.code(400).send({ error: '缺少 target 参数' })
    try {
      const ok = engine.deleteRelationship(target)
      if (!ok) return reply.code(404).send({ error: '档案不存在' })
      return engine.personaSnapshot()
    } catch (err) {
      return reply.code(400).send({ error: errText(err) })
    }
  })

  app.post('/api/sessions', async (request, reply) => {
    const body = (request.body ?? {}) as { title?: string; sourceID?: string }
    if (body.sourceID != null && (typeof body.sourceID !== 'string' || !Object.hasOwn(engine.state.sessions, body.sourceID))) {
      return reply.code(404).send({ error: '来源会话不存在' })
    }
    return reply.code(201).send(engine.createSession(body.title?.trim() || '新会话', body.sourceID))
  })

  app.delete('/api/sessions/:id', async (request, reply) => {
    const { id } = request.params as { id: string }
    if (!engine.state.sessions[id]) return reply.code(404).send({ error: `会话不存在：${id}` })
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
    const attachments = resolveAttachmentsByIds(body.attachmentIds)
    if (!body.text?.trim() && attachments.length === 0) {
      return reply.code(400).send({ error: 'text 或附件不能同时为空' })
    }
    if (!engine.state.sessions[id]) return reply.code(404).send({ error: `会话不存在：${id}` })
    try {
      return reply.code(202).send(engine.postUserMessage(id, body.text ?? '', { attachments }))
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
      return reply.code(201).send(
        engine.createTask(sessionId, {
          title: body.title,
          objective: body.objective,
          parentId: body.parentId ?? null,
          resourceId: body.resourceId ?? null,
          allocation: body.allocation ?? null,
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

  app.delete('/api/tasks/:id', async (request, reply) => {
    const { id } = request.params as { id: string }
    const ok = engine.deleteTask(id)
    return reply.code(ok ? 200 : 404).send({ ok })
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

  /* ── 后台定时 / 持续追踪任务 ───────────────────────────── */

  app.get('/api/schedules', async () => engine.listSchedules())

  app.post('/api/schedules/mobile', async (request, reply) => {
    const body = request.body as CreateScheduleBody & { id: string; node: string }
    if (!body || !/^sch-ios-[a-f0-9-]{36}$/.test(body.id) || body.node !== getOrCreateRelayIdentity().nodeId) {
      return reply.code(400).send({ error: '请核对手机任务与配对主机' })
    }
    try {
      return engine.createSchedule(body, body.id)
    } catch (err) { return reply.code(400).send({ error: errText(err) }) }
  })

  app.post('/api/schedules', async (request, reply) => {
    const body = (request.body ?? {}) as CreateScheduleBody
    if (!body.name?.trim() || !body.prompt?.trim() || !body.cron?.trim()) {
      return reply.code(400).send({ error: 'name / prompt / cron 必填' })
    }
    try {
      return reply.code(201).send(engine.createSchedule(body))
    } catch (err) {
      return reply.code(400).send({ error: errText(err) })
    }
  })

  app.patch('/api/schedules/:id', async (request, reply) => {
    const { id } = request.params as { id: string }
    try {
      return engine.patchSchedule(id, (request.body ?? {}) as PatchScheduleBody)
    } catch (err) {
      return reply.code(400).send({ error: errText(err) })
    }
  })

  app.delete('/api/schedules/:id', async (request, reply) => {
    const { id } = request.params as { id: string }
    if (!engine.state.schedules[id]) return reply.code(404).send({ error: '任务已删除' })
    try {
      engine.deleteSchedule(id)
      return reply.code(204).send()
    } catch (err) {
      return reply.code(400).send({ error: errText(err) })
    }
  })

  app.post('/api/schedules/:id/run', async (request, reply) => {
    const { id } = request.params as { id: string }
    try {
      return reply.code(202).send(await engine.triggerSchedule(id))
    } catch (err) {
      return reply.code(409).send({ error: errText(err) })
    }
  })

  /* ── AI 生成的交互式个人空间（Spaces Mini-Apps） ───────────── */

  app.get('/api/spaces', async () => engine.listSpaces())

  app.get('/api/spaces/bundles', async () => engine.exportAllSpaceBundles())

  app.get('/api/spaces/context', async (request) => {
    const query = (request.query ?? {}) as { scope?: string }
    return engine.buildSpaceContext(query.scope)
  })

  app.get('/api/spaces/:id', async (request, reply) => {
    const { id } = request.params as { id: string }
    const bundle = engine.getSpaceBundle(id)
    if (!bundle) return reply.code(404).send({ error: '空间不存在' })
    return bundle
  })

  app.post('/api/spaces', async (request, reply) => {
    const body = (request.body ?? {}) as UpsertSpaceBody
    if (!body.name?.trim()) {
      return reply.code(400).send({ error: 'name 必填' })
    }
    try {
      return reply.code(201).send(engine.upsertSpace(body))
    } catch (err) {
      return reply.code(400).send({ error: errText(err) })
    }
  })

  app.put('/api/spaces/:id', async (request, reply) => {
    const { id } = request.params as { id: string }
    const body = (request.body ?? {}) as UpsertSpaceBody
    try {
      return engine.upsertSpace({ ...body, id })
    } catch (err) {
      return reply.code(400).send({ error: errText(err) })
    }
  })

  app.patch('/api/spaces/:id/data', async (request, reply) => {
    const { id } = request.params as { id: string }
    const body = (request.body ?? {}) as UpdateSpaceDataBody
    if (!body.data || typeof body.data !== 'object' || Array.isArray(body.data)) {
      return reply.code(400).send({ error: 'data 必须是 JSON 对象' })
    }
    try {
      return engine.updateSpaceData(id, body)
    } catch (err) {
      return reply.code(400).send({ error: errText(err) })
    }
  })

  app.post('/api/spaces/:id/action', async (request, reply) => {
    const { id } = request.params as { id: string }
    const body = (request.body ?? {}) as SpaceActionBody
    const action = String(body.action ?? 'refresh').trim() || 'refresh'
    try {
      return reply.code(202).send(await engine.triggerSpaceAction(id, action, body.payload))
    } catch (err) {
      return reply.code(409).send({ error: errText(err) })
    }
  })

  app.post('/api/spaces/:id/rollback', async (request, reply) => {
    const { id } = request.params as { id: string }
    const body = (request.body ?? {}) as SpaceRollbackBody
    try {
      return engine.rollbackSpace(id, body.version)
    } catch (err) {
      return reply.code(400).send({ error: errText(err) })
    }
  })

  app.delete('/api/spaces/:id', async (request, reply) => {
    const { id } = request.params as { id: string }
    const ok = engine.deleteSpace(id)
    if (!ok) return reply.code(404).send({ error: '空间不存在' })
    return reply.code(204).send()
  })

  app.post('/api/approvals/:id', async (request, reply) => {
    const { id } = request.params as { id: string }
    const body = (request.body ?? {}) as ApprovalBody
    if (body.decision !== 'approved' && body.decision !== 'denied') {
      return reply.code(400).send({ error: 'decision 必须是 approved / denied' })
    }
    const ok = engine.resolveApproval(id, body.decision)
    if (!ok) return reply.code(404).send({ error: '审批请求不存在或已处理' })
    return reply.code(202).send({ ok: true })
  })

  /* ── 设置：模型资源池 / 外部 MCP 与设备 / 操作审批 ────── */

  app.get('/api/settings/follow-ups', async () => engine.followUps.status())
  app.post('/api/settings/follow-ups', async (request, reply) => {
    try {
      return engine.followUps.configure(request.body as { mode?: string; zone?: string; dismiss?: string })
    } catch (e) {
      return reply.code(400).send({ error: e instanceof Error ? e.message : '设置保存失败' })
    }
  })

  app.get('/api/settings', async () => settingsState())

  /** 已配对认证的手机客户端拉取便携同步凭据（共享模型网关接口、连接器与资源密钥，使断开电脑后手机本机无缝延续） */
  app.get('/api/mobile/portable-credentials', async () => ({
    models: listModelEndpoints(),
    defaultModelId: config.defaultModelId,
    externalServers: listExternalServers(),
    resourceSecrets: engine.exportResourceSecrets(),
    approval: config.approval,
  }))

  /** 手机在纯本机模式下新增的对话、事务、动态资源与记忆档案在重连电脑时自动幂等合并 */
  app.post('/api/mobile/merge-standalone', async (request, reply) => {
    try {
      const summary = engine.mergeStandaloneDelta((request.body ?? {}) as Parameters<typeof engine.mergeStandaloneDelta>[0])
      return { ok: true, ...summary, state: toWireState(engine.state) }
    } catch (err) {
      return reply.code(400).send({ error: errText(err) })
    }
  })

  app.post('/api/settings', async (request, reply) => {
    const body = (request.body ?? {}) as SettingsPatch
    const prevHost = config.host
    try {
      saveSettings(body)
      engine.reloadProvider()
      if (
        body.relayEnabled !== undefined ||
        body.relayServerUrl !== undefined ||
        body.relayAuthToken !== undefined
      ) {
        relayTunnel.syncFromConfig()
      }
      if (body.accessToken !== undefined) {
        const nextToken = config.accessToken.trim()
        reply.header(
          'Set-Cookie',
          nextToken ? buildSessionCookie(nextToken, isSecureRequest(request)) : buildClearSessionCookie(),
        )
      }
      const nextState = settingsState()
      if (config.host !== prevHost && hooks?.onRebindHost) {
        const targetHost = config.host
        setTimeout(() => hooks.onRebindHost?.(targetHost), 150)
      }
      return nextState
    } catch (err) {
      return reply.code(400).send({ error: errText(err) })
    }
  })

  app.post('/api/settings/models/test', async (request, reply) => {
    const body = (request.body ?? {}) as ModelTestBody
    if ((body.protocol !== 'openai' && body.protocol !== 'anthropic') || !body.baseUrl?.trim() || !body.model?.trim()) {
      return reply.code(400).send({ ok: false, latencyMs: 0, error: 'protocol / baseUrl / model 必填' })
    }
    const apiKey =
      body.apiKey !== undefined && body.apiKey.trim().length > 0
        ? body.apiKey.trim()
        : body.endpointId
          ? (getModelEndpointById(body.endpointId)?.apiKey ?? '')
          : ''
    return testModelEndpoint({
      protocol: body.protocol,
      baseUrl: body.baseUrl,
      apiKey,
      model: body.model,
    })
  })

  /** 并行从当前模型网关（/v1/models 等）与已启用的外部 MCP 服务拉取可用模型列表 */
  app.post('/api/settings/models/discover', async (request, reply): Promise<ModelDiscoverResult> => {
    const startedAt = Date.now()
    const body = (request.body ?? {}) as ModelDiscoverBody
    if (body.protocol !== 'openai' && body.protocol !== 'anthropic') {
      return reply.code(400).send({
        ok: false,
        latencyMs: 0,
        models: [],
        gatewayCount: 0,
        mcpCount: 0,
        error: 'protocol 必须是 openai 或 anthropic',
      })
    }

    const existing = body.endpointId ? getModelEndpointById(body.endpointId) : null
    const baseUrl = (body.baseUrl ?? existing?.baseUrl ?? '').trim()
    const apiKey =
      body.apiKey !== undefined && body.apiKey.trim().length > 0
        ? body.apiKey.trim()
        : (existing?.apiKey ?? '')

    const [gwRes, mcpRes] = await Promise.all([
      baseUrl
        ? discoverGatewayModels({ protocol: body.protocol, baseUrl, apiKey })
        : Promise.resolve({ models: [] as DiscoveredModelOption[], error: undefined }),
      discoverMcpModels(listExternalServers()),
    ])

    const seen = new Set<string>()
    const merged: DiscoveredModelOption[] = []
    for (const item of [...gwRes.models, ...mcpRes.models]) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      merged.push(item)
    }

    const warnings = [...mcpRes.warnings]
    if (gwRes.error && merged.length > 0) {
      warnings.unshift(gwRes.error)
    }

    if (merged.length === 0) {
      return {
        ok: false,
        latencyMs: Date.now() - startedAt,
        models: [],
        gatewayCount: 0,
        mcpCount: 0,
        ...(warnings.length > 0 ? { warnings } : {}),
        error: gwRes.error || warnings[0] || '未获取到可用模型，请检查网关地址、API Key 或已启用的 MCP 服务',
      }
    }

    if (existing) {
      recordEndpointModels(existing.id, merged)
    }

    return {
      ok: true,
      latencyMs: Date.now() - startedAt,
      models: merged,
      gatewayCount: gwRes.models.length,
      mcpCount: mcpRes.models.length,
      ...(warnings.length > 0 ? { warnings } : {}),
    }
  })

  /** 探测外部 MCP 服务或远程设备并同步工具清单到统一资源池 */
  app.post('/api/settings/external/probe', async (request, reply) => {
    const body = (request.body ?? {}) as { serverId?: string; url?: string; bearerToken?: string }
    const existing = body.serverId ? getExternalServerById(body.serverId) : null
    const url = body.url?.trim() || existing?.url
    if (!url) {
      return reply.code(400).send({ ok: false, latencyMs: 0, tools: [], error: '缺少服务地址 url' })
    }
    const bearerToken =
      body.bearerToken !== undefined && body.bearerToken.trim().length > 0
        ? body.bearerToken.trim()
        : (existing?.bearerToken ?? '')

    const result = await probeExternalServer({ url, bearerToken })
    if (existing) {
      recordExternalProbe(existing.id, result)
      engine.reloadProvider()
    }
    return result
  })

  /* ── SSE & WebSocket ──────────────────────────────────── */

  app.get('/api/stream', async (request, reply) => {
    reply.hijack()
    const raw = reply.raw
    raw.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    const safeWrite = (chunk: string) => {
      if (!raw.writableEnded && !raw.destroyed) raw.write(chunk)
    }
    const push = (msg: ServerMsg) => safeWrite(`data: ${JSON.stringify(msg)}\n\n`)
    push({ t: 'ready', state: toWireState(engine.state), meta: meta() })
    const browserVisible=()=>isDirectLocalOwnerRequest(request) || (!!config.accessToken.trim() && isRequestAuthorized(request,config.accessToken))
    if(browserVisible()) push({ t: 'browser', state: getLiveBrowserState() })

    const off = engine.subscribe((event) => push({ t: 'event', event }))
    const offBrowser = subscribeBrowserState((state) => {if(browserVisible()) push({ t: 'browser', state })})
    const ping = setInterval(() => safeWrite(': ping\n\n'), 20_000)
    const cleanup = () => {
      clearInterval(ping)
      off()
      offBrowser()
      if (!raw.writableEnded) raw.end()
    }
    request.raw.on('close', cleanup)
    raw.on('error', cleanup)
  })

  app.get('/ws', { websocket: true }, (socket, request) => {
    const detachClient = attachClientSocket(request, socket)
    const send = (msg: ServerMsg) => {
      if (socket.readyState === 1) socket.send(JSON.stringify(msg))
    }
    send({ t: 'ready', state: toWireState(engine.state), meta: meta() })
    const browserVisible=()=>isDirectLocalOwnerRequest(request) || (!!config.accessToken.trim() && isRequestAuthorized(request,config.accessToken))
    if(browserVisible()) send({ t: 'browser', state: getLiveBrowserState() })

    const off = engine.subscribe((event) => send({ t: 'event', event }))
    const offBrowser = subscribeBrowserState((state) => {if(browserVisible()) send({ t: 'browser', state })})
    socket.on('message', (raw: Buffer) => {
      touchClient(request)
      try {
        const msg = JSON.parse(raw.toString()) as { t?: string }
        if (msg.t === 'ping') send({ t: 'pong', ts: Date.now() })
      } catch {
        // 忽略非法帧
      }
    })
    const cleanup = () => {
      detachClient()
      off()
      offBrowser()
    }
    socket.on('close', cleanup)
    socket.on('error', cleanup)
  })

  const webDir = join(APP_ROOT, 'dist', 'web')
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
