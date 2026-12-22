import assert from 'node:assert/strict'
import test from 'node:test'
import { Engine } from '../src/daemon/engine'
import { createServer } from '../src/daemon/server'
import { EventStore } from '../src/daemon/store'
import type { Provider } from '../src/daemon/provider'

function dummyProvider(): Provider {
  return {
    name: 'mock',
    model: 'mock-model',
    resolve() {
      return {
        endpointId: 'mock',
        name: 'mock',
        protocol: 'openai',
        baseUrl: 'https://mock.invalid/v1',
        apiKey: '',
        model: 'mock-model',
        tier: 'balanced',
      }
    },
    async *stream() {
      yield { type: 'text', delta: 'ok' }
      yield { type: 'done', usage: { input: 1, output: 1 } }
    },
  }
}

test('Spaces lifecycle: upsert, snapshots & rollback, data update, Cron auto-refresh, secret-safe context, and standalone merge', async () => {
  const store = new EventStore()
  const engine = new Engine(store, dummyProvider())
  engine.init()

  const app = await createServer(engine)
  try {
    engine.createResource({
      kind: 'api_key',
      name: 'OpenAI Prod Key',
      description: 'Production secret key',
      envName: 'OPENAI_PROD_KEY',
      secret: 'sk-super-secret-value-9999',
      fields: { token: 'should-not-leak' },
    })
    engine.createResource({
      kind: 'device',
      name: '大阪小机 arthur-vpn-lite',
      description: '东京/大阪轻节点',
      fields: { host: '10.0.0.8', status: '运行中', api_token: 'hidden-token' },
    })

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/spaces',
      payload: {
        id: 'resource-ledger',
        name: '个人资源台账',
        description: '统一追踪服务器、订阅与临近截止日',
        icon: 'server',
        accent: 'blue',
        summary: '共 2 项资源 · 1 项明日截止',
        badge: '每日自动刷新',
        html: '<!doctype html><html><body><h1>V1 Ledger</h1></body></html>',
        data: { total: 2, items: [{ title: '大阪小机', status: '运行中' }] },
        autoRefreshCron: '0 8 * * *',
        autoRefreshPrompt: '检查所有服务器和临近截止日',
      },
    })
    assert.equal(createRes.statusCode, 201)
    const created = createRes.json()
    assert.equal(created.space.id, 'spc-resource-ledger')
    assert.equal(created.space.version, 1)
    assert.ok(created.space.scheduleId)
    assert.ok(engine.state.schedules[created.space.scheduleId])

    const updateRes = await app.inject({
      method: 'PUT',
      url: `/api/spaces/${created.space.id}`,
      payload: {
        name: '个人资源台账',
        html: '<!doctype html><html><body><h1>V2 Broken Layout</h1></body></html>',
        note: '尝试新版布局',
      },
    })
    assert.equal(updateRes.statusCode, 200)
    const updated = updateRes.json()
    assert.equal(updated.space.version, 2)
    assert.equal(updated.snapshots.length, 1)
    assert.equal(updated.snapshots[0].version, 1)

    const patchDataRes = await app.inject({
      method: 'PATCH',
      url: `/api/spaces/${created.space.id}/data`,
      payload: {
        data: { total: 45, lastCheck: '2026-12-22 20:46' },
        mode: 'merge',
        summary: '共 45 项资源',
      },
    })
    assert.equal(patchDataRes.statusCode, 200)
    const patched = patchDataRes.json()
    assert.equal(patched.data.total, 45)
    assert.equal(patched.data.items.length, 1)
    assert.equal(patched.space.summary, '共 45 项资源')

    const rbRes = await app.inject({
      method: 'POST',
      url: `/api/spaces/${created.space.id}/rollback`,
      payload: { version: 1 },
    })
    assert.equal(rbRes.statusCode, 200)
    const rolled = rbRes.json()
    assert.equal(rolled.space.version, 3)
    assert.match(rolled.html, /V1 Ledger/)

    const ctxRes = await app.inject({
      method: 'GET',
      url: '/api/spaces/context?scope=all',
    })
    assert.equal(ctxRes.statusCode, 200)
    const rawCtxText = ctxRes.body
    assert.ok(!rawCtxText.includes('sk-super-secret-value-9999'))
    assert.ok(!rawCtxText.includes('should-not-leak'))
    assert.ok(!rawCtxText.includes('hidden-token'))
    const ctxJson = ctxRes.json()
    assert.equal(ctxJson.spaces.length, 1)
    const devRes = ctxJson.resources.find((r: { name: string }) => r.name.includes('大阪小机'))
    assert.equal(devRes.fields.host, '10.0.0.8')

    const mergeRes = await app.inject({
      method: 'POST',
      url: '/api/mobile/merge-standalone',
      payload: {
        spaces: [
          {
            space: {
              id: 'spc-habit-tracker',
              name: '习惯打卡',
              description: '手机离线创建',
              icon: 'checklist',
              accent: 'green',
              summary: '今日 2/3 已完成',
              version: 1,
              snapshotCount: 0,
              createdAt: Date.now(),
              updatedAt: Date.now(),
              dataUpdatedAt: Date.now(),
            },
            html: '<!doctype html><html><body>Habit</body></html>',
            data: { streak: 5 },
            snapshots: [],
          },
        ],
      },
    })
    assert.equal(mergeRes.statusCode, 200)
    const mergeJson = mergeRes.json()
    assert.equal(mergeJson.mergedSpaces, 1)
    assert.ok(engine.getSpaceBundle('spc-habit-tracker'))

    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/spaces/${created.space.id}`,
    })
    assert.equal(delRes.statusCode, 204)
    assert.equal(engine.getSpaceBundle(created.space.id), null)
    assert.equal(engine.state.schedules[created.space.scheduleId], undefined)
  } finally {
    await app.close()
  }
})
