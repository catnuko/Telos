import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { Provider, StreamEvent } from '../src/daemon/provider'
import type { ToolContext } from '../src/daemon/tools'

const home = mkdtempSync(join(tmpdir(), 'telos-image-home-'))
const workspace = mkdtempSync(join(tmpdir(), 'telos-image-files-'))
process.env.TELOS_HOME = home
process.env.TELOS_WORKSPACE = workspace
process.env.TELOS_ACCESS_TOKEN = 'test-images'
const { Engine } = await import('../src/daemon/engine')
const { createServer } = await import('../src/daemon/server')
const { mainTools } = await import('../src/daemon/tools')
const { readAttachmentBuffer, saveUploadedAttachment } = await import('../src/daemon/attachments')
const send = mainTools.find(t => t.name === 'send_image')!
const ctx = { workspace } as ToolContext
const dataBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const png = Buffer.from(dataBase64, 'base64')
writeFileSync(join(workspace, 'photo.png'), png)
test.after(() => {
  rmSync(home, { recursive: true, force: true })
  rmSync(workspace, { recursive: true, force: true })
})

async function waitFor(done: () => boolean) {
  for (let i = 0; i < 250; i++) {
    if (done()) return
    await new Promise(r => setTimeout(r, 20))
  }
  assert.fail('没有收到助手回复')
}

test('图片随最终回复存储，历史可回读、支持多图、复用附件、无文字和定时汇报', async () => {
  const existing = saveUploadedAttachment({ name: 'old.png', dataBase64 })
  let step = 0
  const provider: Provider = {
    name: 'mock', model: 'mock', resolve: () => null,
    async *stream(req): AsyncGenerator<StreamEvent> {
      const usage = { in: 20, out: 10 }
      step++
      if (step % 2) {
        assert.ok(req.tools?.some(t => t.name === 'send_image'))
        const sources = step === 1 ? ['photo.png', existing.id, existing.id] : [existing.id]
        yield { type: 'text', text: '准备图片' }
        yield { type: 'done', usage, toolCalls: sources.map((source, i) => ({
          id: 'pic-' + step + '-' + i, name: 'send_image', args: { source },
        })) }
      } else {
        if (step === 2) yield { type: 'text', text: '两张图' }
        yield { type: 'done', usage, toolCalls: [] }
      }
    },
  }
  const engine = new Engine(provider)
  engine.init()
  const session = engine.createSession('发图')
  const replies = () => Object.values(engine.state.messages).filter(m => m.role === 'assistant' && !m.intermediate)
  engine.postUserMessage(session.id, '发两张图')
  await waitFor(() => step >= 2 && !engine.isBusy(session.id))
  const first = replies()[0]!
  assert.equal(first.text, '两张图')
  assert.equal(first.attachments?.length, 2)
  assert.equal(first.attachments?.[1]?.id, existing.id)
  assert.ok(Object.values(engine.state.messages).every(m => !m.intermediate || !m.attachments))
  rmSync(join(workspace, 'photo.png'))
  const app = await createServer(engine)
  try {
    const auth = { authorization: 'Bearer test-images' }
    const bootstrap = await app.inject({ url: '/api/bootstrap', headers: auth })
    assert.equal(bootstrap.statusCode, 200)
    const img = bootstrap.json().messages.find((m: { id: string }) => m.id === first.id).attachments[0]
    const response = await app.inject({ url: img.url, headers: auth })
    assert.equal(response.statusCode, 200)
    assert.equal(response.headers['content-type'], 'image/png')
    assert.deepEqual(response.rawPayload, png)
  } finally {
    await app.close()
  }
  engine.postUserMessage(session.id, '发图片')
  await waitFor(() => step >= 4 && !engine.isBusy(session.id))
  assert.deepEqual(replies()[1]?.attachments, [existing])
  assert.ok(replies()[1]?.text)
  const schedule = engine.createSchedule({ name: '图报', prompt: '附图', cron: '0 8 * * *', enabled: false })
  await engine.triggerSchedule(schedule.id)
  await waitFor(() => engine.state.schedules[schedule.id]?.lastStatus === 'ok')
  assert.deepEqual(replies().find(m => m.scheduleId === schedule.id)?.attachments, [existing])
})

test('网络图片直接转为本机附件，不依赖原网址或扩展名', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(png))
  const result = await send.run({ source: 'https://1.1.1.1/photo.txt?signature=test' }, ctx)
  const image = result.attachments![0]!
  assert.equal(image.mimeType, 'image/png')
  assert.match(image.url, /^\/api\/attachments\/att_/)
  assert.deepEqual(readAttachmentBuffer(image), png)
  assert.ok(!JSON.stringify(result).includes('signature'))
})

test('不发送伪装图片、越界文件、超大数据或重定向到本机的图片', async t => {
  writeFileSync(join(workspace, 'invalid.png'), '<html>invalid</html>')
  writeFileSync(join(home, 'private.png'), png)
  symlinkSync(join(home, 'private.png'), join(workspace, 'outside.png'))
  await assert.rejects(send.run({ source: 'invalid.png' }, ctx), /图片格式/)
  await assert.rejects(send.run({ source: 'outside.png' }, ctx), /越界/)
  await assert.rejects(send.run({ source: '../photo.png' }, ctx), /越界/)
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.redirect('http://127.0.0.1/image.png'))
  await assert.rejects(send.run({ source: 'https://1.1.1.1/image' }, ctx), /安全拦截/)
  assert.equal(mock.mock.callCount(), 1)
  mock.mock.mockImplementation(async () => new Response(new Uint8Array(10 * 1024 * 1024 + 1)))
  await assert.rejects(send.run({ source: 'https://1.1.1.1/image' }, ctx), /10 MB/)
})
