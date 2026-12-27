// 20261222-01-caller-owned-runs, scenario 1: spawn with callerOwned, the child ends;
// resume with callerOwned gives a new run; no model call of the parent; in pi-web and in
// a terminal Pi.
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { test } from 'node:test'
import { bothModes, observe, rpc, waitFor } from '../lib/stand.ts'
import {
  answersOf, awaitEvent, childrenOf, completeEvents, parentCalls, runIdOf, visibleRecords
} from '../lib/runs.ts'
import { cut } from './helpers.ts'

// A duplicate event of the second run or a wake of the parent would follow within one
// look of the watcher (1 s); the window of the original scenario is kept.
const SECOND_RUN_WINDOW_MS = 1500

void test('spawn and resume with callerOwned give events and records without a parent turn', async () => {
  await bothModes('spawn and resume with callerOwned', async (s) => {
    if (s.mode === 'web') assert.ok(!fs.existsSync(s.parentFile), 'the parent has no session file before its first child')
    const spawned = await rpc(s, 'spawn', { agent: 'web-open', task: 'first task', callerOwned: true })
    console.log('spawn reply:', cut(spawned))
    assert.equal(spawned.success, true)
    const runId = runIdOf(spawned)
    assert.ok(runId, 'the spawn reply carries a run id')
    if (s.mode === 'web') {
      assert.ok(fs.existsSync(s.parentFile), 'the parent session file is written before its first child is accepted')
    }
    const event = await awaitEvent(s, runId)
    console.log('event:', cut(event, 500))
    assert.equal(event.callerOwned, true)
    assert.equal(event.triggerTurn, false)
    assert.equal(event.runId, runId)
    await waitFor('the visible record in the chat of the parent', async () =>
      (await visibleRecords(s)).length >= 1, 30_000)
    assert.equal(parentCalls(s), 0, 'no model call of the parent')
    const childId = s.mode === 'web' ? String((await childrenOf(s))[0]?.id ?? '') : runId
    assert.ok(childId, 'child id')
    const resumed = await rpc(s, 'resume', { id: childId, message: 'second task', callerOwned: true })
    console.log('resume reply:', cut(resumed))
    assert.equal(resumed.success, true)
    const run2 = runIdOf(resumed)
    assert.ok(run2 !== undefined && run2 !== '' && run2 !== runId, `a new run id: ${String(run2)}`)
    const event2 = await awaitEvent(s, run2)
    assert.equal(event2.callerOwned, true)
    assert.equal(event2.triggerTurn, false)
    await waitFor('two visible records', async () => (await visibleRecords(s)).length >= 2, 30_000)
    await observe(SECOND_RUN_WINDOW_MS)
    assert.equal(parentCalls(s), 0, 'no model call of the parent')
    assert.equal(completeEvents(s, run2).length, 1, 'one event for the second run')
    assert.ok(answersOf(s, 'worker').some((line) => String(line.lastUser).includes('second task')))
    if (s.mode === 'web') assert.equal((await childrenOf(s)).length, 1, 'the resume continued the same child session')
  })
})
