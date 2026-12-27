// cspell:ignore Subsessions
// 20261222-01-caller-owned-runs, scenario 5 (pi-web): Stop of the parent aborts the turn
// of the quiet child; a browser turn of the child ends without waking the parent.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guard, observe, rpc, sessionStatus, waitFor, webBoot } from '../lib/stand.ts'
import {
  answersOf, awaitEvent, childrenOf, parentCalls, release, runIdOf, visibleRecords, waitForHold
} from '../lib/runs.ts'
import { cut } from './helpers.ts'

// A wake of the parent would follow the record of the browser turn within moments; the
// window of the original scenario is kept.
const BROWSER_TURN_WINDOW_MS = 2000

void test('Stop of the parent aborts the turn of its quiet child', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    const spawned = await rpc(s, 'spawn', { agent: 'web-open', task: 'HOLD#k1 abort me', callerOwned: true })
    assert.equal(spawned.success, true)
    const runId = runIdOf(spawned)
    assert.ok(runId, 'the spawn reply carries a run id')
    await waitForHold(s, 'k1')
    const childId = String((await childrenOf(s))[0].id)
    assert.equal((await sessionStatus(s, childId)).isStreaming, true)
    const idleParent = await sessionStatus(s, s.parentId)
    console.log('parent status while the child runs:', cut({
      isStreaming: idleParent.isStreaming, quietSubsessionsRunning: idleParent.quietSubsessionsRunning
    }))
    assert.equal(idleParent.isStreaming, false, 'the parent is idle')
    assert.equal(idleParent.quietSubsessionsRunning, true,
      'the status of the idle parent offers Stop while its quiet child runs')
    assert.equal((await s.web('POST', `/api/sessions/${s.parentId}/abort`, { cwd: s.work })).status, 200)
    await waitFor('the turn of the child to be aborted', async () =>
      (await sessionStatus(s, childId)).isStreaming === false, 60_000)
    await waitFor('the status of the parent to lose quietSubsessionsRunning', async () =>
      (await sessionStatus(s, s.parentId)).quietSubsessionsRunning === undefined, 30_000)
    const event = await awaitEvent(s, runId)
    console.log('event after Stop:', cut(event, 400))
    release(s, 'k1')
    // The record of the aborted turn is in the chat before the records are counted.
    await waitFor('the record of the aborted turn', async () => (await visibleRecords(s)).length >= 1, 30_000)
    const recordsBefore = (await visibleRecords(s)).length
    assert.equal((await s.prompt(childId, 'a turn of a person from the browser')).status, 200)
    await waitFor('the browser turn to end', () => answersOf(s, 'worker').some((line) =>
      String(line.lastUser).includes('a turn of a person')), 60_000)
    await waitFor('a record without a turn for it', async () =>
      (await visibleRecords(s)).length > recordsBefore, 30_000)
    await observe(BROWSER_TURN_WINDOW_MS)
    assert.equal(parentCalls(s), 0, 'no model call of the parent')
  })
})
