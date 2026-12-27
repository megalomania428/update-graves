// 20261222-01-caller-owned-runs, scenario 7: resume of a caller-owned child without the
// option is refused by the tool of the model and by the RPC, in pi-web and in a terminal
// Pi.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bothModes, rpc, waitFor } from '../lib/stand.ts'
import {
  answersOf, awaitEvent, childrenOf, launch, parentCalls, release, runIdOf, waitForHold
} from '../lib/runs.ts'
import { cut } from './helpers.ts'

void test('a resume of a caller-owned child without the option is refused', async () => {
  await bothModes('resume without the option', async (s) => {
    const spawned = await rpc(s, 'spawn', { agent: 'web-open', task: 'first task', callerOwned: true })
    const runId = runIdOf(spawned)
    assert.ok(runId, 'the spawn reply carries a run id')
    await awaitEvent(s, runId)
    const childId = s.mode === 'web' ? String((await childrenOf(s))[0].id) : runId
    const refusal = await rpc(s, 'resume', { id: childId, message: 'without the option' })
    console.log('rpc refusal:', cut(refusal))
    assert.equal(refusal.success, false)
    assert.match(JSON.stringify(refusal), /is owned by the calling code; resume it with callerOwned: true/)
    const callsBefore = parentCalls(s)
    await s.send(launch({ action: 'resume', id: childId, message: 'by the model' }))
    const done = await waitFor("the model's tool refusal", () => answersOf(s, 'parent').slice(callsBefore)
      .find((line) => JSON.stringify(line.content).includes('PARENT_DONE')), 90_000)
    console.log('tool refusal:', cut(done.content))
    assert.match(JSON.stringify(done.content), /owned by the calling code/)
    assert.ok(!answersOf(s, 'worker').some((line) => String(line.lastUser).includes('without the option') ||
      String(line.lastUser).includes('by the model')), 'the child was not touched')
    // A caller-owned run that is still running is refused as owned, not as running.
    const known = new Set(s.mode === 'web' ? (await childrenOf(s)).map((child) => String(child.id)) : [])
    const spawned2 = await rpc(s, 'spawn', { agent: 'web-open', task: 'HOLD#r7 running owned child', callerOwned: true })
    assert.equal(spawned2.success, true)
    const run2 = runIdOf(spawned2)
    assert.ok(run2, 'the spawn reply carries a run id')
    await waitForHold(s, 'r7')
    const childId2 = s.mode === 'web'
      ? String((await waitFor('the second child', async () =>
        (await childrenOf(s)).find((child) => !known.has(String(child.id))), 60_000)).id)
      : run2
    const runningRefusal = await rpc(s, 'resume', { id: childId2, message: 'while running without the option' })
    console.log('running rpc refusal:', cut(runningRefusal))
    assert.equal(runningRefusal.success, false)
    assert.equal(runningRefusal.error?.message, `run ${childId2} is owned by the calling code; resume it with callerOwned: true`)
    assert.doesNotMatch(JSON.stringify(runningRefusal), /still running/)
    release(s, 'r7')
    const eventRunning = await awaitEvent(s, run2)
    assert.equal(eventRunning.callerOwned, true)
    assert.ok(!answersOf(s, 'worker').some((line) => String(line.lastUser).includes('while running without the option')),
      'the running child was not touched')
  })
})
