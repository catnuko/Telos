import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { extractTextFromHtml } from '../src/daemon/browser'
import { computeNextRun, cronMatchesDate, SchedulerLoop, validateCron } from '../src/daemon/scheduler'

const home = mkdtempSync(join(tmpdir(), 'telos-phase3-home-'))
const workspace = mkdtempSync(join(tmpdir(), 'telos-phase3-ws-'))
process.env.TELOS_HOME = home
process.env.TELOS_WORKSPACE = workspace
process.env.TELOS_APPROVAL = 'auto'

const { config } = await import('../src/daemon/config')
config.home = home
config.workspace = workspace
const { callExternalTool, probeExternalServer } = await import('../src/daemon/mcp-client')
const { Engine } = await import('../src/daemon/engine')
const { saveSettings, recordExternalProbe } = await import('../src/daemon/settings')

test.after(() => {
  rmSync(home, { recursive: true, force: true })
  rmSync(workspace, { recursive: true, force: true })
})

test('cron parser validates, matches dates, and computes next trigger', () => {
  validateCron('0 8 * * *')
  validateCron('*/15 9-17 * * MON-FRI')
  assert.throws(() => validateCron('invalid cron'))
  assert.throws(() => validateCron('70 8 * * *'))

  // 2026-12-18 is Friday (getDay() === 5)
  const fridayMorning = new Date(2026, 11, 18, 9, 30, 0, 0)
  assert.equal(cronMatchesDate('30 9 * * MON-FRI', fridayMorning), true)
  assert.equal(cronMatchesDate('*/15 9-17 * * MON-FRI', fridayMorning), true)
  assert.equal(cronMatchesDate('0 8 * * *', fridayMorning), false)

  const next = computeNextRun('0 8 * * *', fridayMorning.getTime())
  assert.ok(next !== null)
  const nextDate = new Date(next!)
  assert.equal(nextDate.getFullYear(), 2026)
  assert.equal(nextDate.getMonth(), 11)
  assert.equal(nextDate.getDate(), 19)
  assert.equal(nextDate.getHours(), 8)
  assert.equal(nextDate.getMinutes(), 0)
})

test('SchedulerLoop fires at most once per minute for matching schedules', () => {
  const fired: string[] = []
  const loop = new SchedulerLoop(
    () => [
      { id: 'sch-1', cron: '30 9 * * *', enabled: true },
      { id: 'sch-2', cron: '30 9 * * *', enabled: false },
    ],
    (id) => fired.push(id),
  )
  const t = new Date(2026, 11, 18, 9, 30, 10, 0)
  loop.tick(t)
  loop.tick(new Date(2026, 11, 18, 9, 30, 45, 0))
  assert.deepEqual(fired, ['sch-1'])
})

test('browser HTML extractor strips scripts/styles and extracts title + clean text', () => {
  const html = `<!doctype html><html><head><title>Telos 测试页</title><style>body{color:red}</style></head><body><h1>欢迎</h1><script>alert(1)</script><p>本地优先 &amp; 资源调度</p></body></html>`
  const extracted = extractTextFromHtml(html)
  assert.equal(extracted.title, 'Telos 测试页')
  assert.equal(extracted.text, 'Telos 测试页 欢迎 本地优先 & 资源调度')
})

test('Streamable HTTP MCP client discovers tools, invokes tool, and syncs into unified Resource Pool', async () => {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        id?: string
        method: string
        params?: Record<string, unknown>
      }
      if (body.method === 'initialize') {
        res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'sess-mock-1' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26', capabilities: {} } }))
        return
      }
      if (body.method === 'notifications/initialized') {
        res.writeHead(202)
        res.end()
        return
      }
      if (body.method === 'tools/list') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              tools: [
                { name: 'remote_echo', description: 'Echo text from remote computer', inputSchema: { type: 'object' } },
              ],
            },
          }),
        )
        return
      }
      if (body.method === 'tools/call') {
        const text = String((body.params?.arguments as Record<string, unknown>)?.text ?? '')
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.end(
          `data: ${JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: { content: [{ type: 'text', text: `REMOTE:${text}` }] },
          })}\n\n`,
        )
        return
      }
      res.writeHead(404)
      res.end()
    })
  })

  await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve))
  const { port } = server.address() as AddressInfo
  const url = `http://localhost:${port}/mcp`

  try {
    const probe = await probeExternalServer({ url, bearerToken: '' })
    assert.equal(probe.ok, true)
    assert.equal(probe.tools.length, 1)
    assert.equal(probe.tools[0]?.name, 'remote_echo')

    const out = await callExternalTool({ url, bearerToken: '' }, 'remote_echo', { text: 'hello-home' })
    assert.equal(out, 'REMOTE:hello-home')

    saveSettings({
      externalServers: [
        {
          id: 'dev-remote-test',
          kind: 'device',
          name: '公司电脑测试网关',
          description: '远程执行命令与读取文件',
          url,
          bearerToken: '',
          costTier: 'free',
          needsApproval: false,
          enabled: true,
        },
      ],
    })
    recordExternalProbe('dev-remote-test', probe)

    const engine = new Engine()
    engine.init()
    const res = engine.state.resources['dev-remote-test']
    assert.ok(res)
    assert.equal(res.kind, 'device')
    assert.equal(res.online, true)
    assert.match(res.description, /已发现 1 个工具/)

    // Event-sourced schedule CRUD
    const sc = engine.createSchedule({ name: '每日巡检', prompt: '检查工作区', cron: '0 8 * * *' })
    assert.equal(engine.listSchedules().length, 1)
    assert.equal(sc.enabled, true)
    const paused = engine.patchSchedule(sc.id, { enabled: false })
    assert.equal(paused.enabled, false)
    assert.equal(paused.nextRunAt, null)
    engine.deleteSchedule(sc.id)
    assert.equal(engine.listSchedules().length, 0)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
