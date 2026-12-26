import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SpaceControl } from '../src/daemon/ego/control.mjs'
import { Frames } from '../src/daemon/ego/frames.mjs'

test('watching leaves AI control intact, queued AI clicks expire at takeover', async () => {
  const c = new SpaceControl()
  assert.equal(await c.run('viewer', () => 42), 42)
  await assert.rejects(
    c.run('mobile', () => 1),
    /CONTROL_CHANGED/,
  )
  const takeover = c.transfer('agent', 'mobile', () => true)
  const old = c.run('agent', () => assert.fail())
  await takeover
  await assert.rejects(old, /CONTROL_CHANGED/)
  await c.run('mobile', () => 1)
  await assert.rejects(
    c.transfer('mobile', 'agent', () => {
      throw Error('stale')
    }),
    /stale/,
  )
  assert.equal(c.owner, 'mobile')
  assert.equal(await c.transfer('mobile', 'agent', () => 'fresh'), 'fresh')
  await assert.rejects(
    c.run('mobile', () => 1),
    /CONTROL_CHANGED/,
  )
})

test('Mac takeover drops late frames, bars remote input and isolates independent tasks', async () => {
  const a = new SpaceControl(),
    b = new SpaceControl()
  const late = a.run('viewer', async () => {
    a.stop()
    return 1
  })
  await assert.rejects(late, /CONTROL_CHANGED/)
  for (const actor of ['mobile', 'agent', 'viewer'])
    await assert.rejects(
      a.run(actor, () => 1),
      /CONTROL_CHANGED/,
    )
  await b.run('agent', () => true)
  await assert.rejects(
    a.transfer('mobile', 'agent', () => true),
    /CONTROL_CHANGED/,
  )
  a.stop(true)
  await assert.rejects(
    a.transfer('mac', 'agent', () => true),
    /CONTROL_CHANGED/,
  )
})

test('concurrent viewers share work and static images stay cached', async () => {
  const f = new Frames()
  let count = 0,
    stamp = 1
  const read = (time, seq) =>
    f.read(
      () => stamp,
      () => {
        count++
        return Buffer.from([255, 216, stamp, 255, 217])
      },
      seq,
      time,
    )
  const [{ seq }, other] = await Promise.all([read(0), read(0)])
  assert.equal(seq, other.seq)
  assert.equal(count, 1)
  assert.equal((await read(500, seq)).data, null)
  assert.equal(count, 1)
  assert.equal((await read(3000, seq)).data, null)
  assert.equal(count, 2)
  stamp++
  f.interact(3001)
  assert.ok((await read(3001, seq)).data)
  f.clear()
  await assert.rejects(
    f.read(
      () => 0,
      () => {
        f.clear()
        return Buffer.alloc(4)
      },
    ),
    /CONTROL_CHANGED/,
  )
})
