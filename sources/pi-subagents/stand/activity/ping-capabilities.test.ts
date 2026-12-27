// 20261223-01-run-activity, scenario 4: ping declares the activity and the turns of the
// status in pi-web and in a terminal Pi.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bothModes, rpc } from '../lib/stand.ts'

void test('ping declares statusActivity and statusTurns', async () => {
  await bothModes('ping capabilities', async (s) => {
    const reply = await rpc(s, 'ping')
    assert.equal(reply.success, true)
    assert.deepEqual(reply.data.capabilities.statusActivity, { version: 1 })
    assert.deepEqual(reply.data.capabilities.statusTurns, { version: 1 })
  })
})
