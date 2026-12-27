// 20261222-01-caller-owned-runs, scenario 6: the supervisor request of a caller-owned
// child and the RPC reply, in pi-web and in a terminal Pi.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bothModes, eventsOf, observe, rpc, waitFor } from '../lib/stand.ts'
import { anyRecords, awaitEvent, parentCalls, runIdOf } from '../lib/runs.ts'
import { cut } from './helpers.ts'

// A wake of the parent by the request or the end of the run would follow within moments;
// the window of the original scenario is kept.
const WAKE_WINDOW_MS = 1500

void test('the supervisor request of a caller-owned child goes to the code', async () => {
  await bothModes('supervisor request', async (s) => {
    const spawned = await rpc(s, 'spawn', { agent: 'web-open', task: 'CONTACT# decide something', callerOwned: true })
    assert.equal(spawned.success, true)
    const runId = runIdOf(spawned)
    assert.ok(runId, 'the spawn reply carries a run id')
    const request = await waitFor('the supervisor request event', () =>
      eventsOf(s, 'subagent:supervisor-request')[0])
    console.log('supervisor request:', cut(request))
    assert.ok(request.replyTo, 'the request carries replyTo')
    await waitFor('a visible record of the request in the chat', async () => (await anyRecords(s)).length >= 1, 30_000)
    console.log('records:', cut((await anyRecords(s)).map((record) => record.customType ?? record.type), 300))
    assert.equal(parentCalls(s), 0, 'no model call of the parent for the request')
    const reply = await rpc(s, 'reply', { runId: request.runId ?? runId, replyTo: request.replyTo, message: 'go the first way' })
    console.log('reply result:', cut(reply))
    assert.equal(reply.success, true)
    const event = await awaitEvent(s, runId)
    assert.equal(event.callerOwned, true)
    await observe(WAKE_WINDOW_MS)
    assert.equal(parentCalls(s), 0, 'no model call of the parent')
  })
})
