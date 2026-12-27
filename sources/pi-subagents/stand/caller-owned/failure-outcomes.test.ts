// 20261222-01-caller-owned-runs, scenario 2: a child error, the refusal of a launch and a
// run timeout after the task was taken, in pi-web and in a terminal Pi.
// cspell:ignore FAILTURN
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bothModes, eventsOf, observe, rpc, waitFor } from '../lib/stand.ts'
import {
  awaitEvent, parentCalls, release, runIdOf, visibleRecords, waitForHold
} from '../lib/runs.ts'
import { cut } from './helpers.ts'

// The run timeout of the third launch.
const RUN_TIMEOUT_MS = 2000
// The event of the run timeout may wait for the hard finish of the request.
const TIMEOUT_EVENT_LIMIT_MS = 120_000
// A late event of the released run or a wake of the parent would follow within two looks
// of the watcher (1 s); the window of the original scenario is kept.
const RELEASED_RUN_WINDOW_MS = 2000

void test('failing caller-owned runs give events and a refused launch gives none', async () => {
  await bothModes('failure outcomes', async (s) => {
    const failed = await rpc(s, 'spawn', { agent: 'web-open', task: 'FAILTURN please', callerOwned: true })
    assert.equal(failed.success, true)
    const failRun = runIdOf(failed)
    assert.ok(failRun, 'the spawn reply carries a run id')
    const failEvent = await awaitEvent(s, failRun)
    console.log('failure event:', cut(failEvent, 500))
    assert.equal(failEvent.success, false)
    assert.ok(['failed', 'paused'].includes(failEvent.state), `state ${String(failEvent.state)}`)
    assert.equal(failEvent.callerOwned, true)
    const eventsBefore = eventsOf(s, 'subagent:async-complete').length
    const refused = await rpc(s, 'spawn', { agent: 'no-such-agent-in-profile', task: 'x', callerOwned: true })
    console.log('refused reply:', cut(refused))
    assert.equal(refused.success, false)
    const timedOut = await rpc(s, 'spawn', {
      agent: 'web-open', task: 'HOLD#t2 slow task', callerOwned: true, timeoutMs: RUN_TIMEOUT_MS
    })
    assert.equal(timedOut.success, true)
    const timeoutRun = runIdOf(timedOut)
    assert.ok(timeoutRun, 'the spawn reply carries a run id')
    await waitForHold(s, 't2')
    const timeoutEvent = await awaitEvent(s, timeoutRun, TIMEOUT_EVENT_LIMIT_MS)
    console.log('timeout event:', cut(timeoutEvent, 500))
    assert.equal(timeoutEvent.success, false)
    assert.ok(['failed', 'paused'].includes(timeoutEvent.state), `state ${String(timeoutEvent.state)}`)
    release(s, 't2')
    await waitFor('the records without a turn', async () => (await visibleRecords(s)).length >= 2, 30_000)
    await observe(RELEASED_RUN_WINDOW_MS)
    assert.equal(eventsOf(s, 'subagent:async-complete').length, eventsBefore + 1, 'the refused launch gave no event')
    assert.equal(parentCalls(s), 0, 'no model call of the parent')
    assert.ok((await visibleRecords(s)).length >= 2, 'records without a turn')
  })
})
