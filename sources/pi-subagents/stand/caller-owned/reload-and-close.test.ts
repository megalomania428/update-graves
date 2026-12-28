// 20261222-01-caller-owned-runs, scenario 4: /reload and close of the parent in the middle
// of the work of a caller-owned child, in pi-web and in a terminal Pi.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bothModes, observe, rpc, sessionStatus, waitFor } from '../lib/stand.ts'
import {
  awaitEvent, childrenOf, completeEvents, parentAnswers, parentCalls, parentIdle, reloadParent,
  release, runIdOf, stopRuntime, visibleRecords, waitForHold
} from '../lib/runs.ts'
import { DUPLICATE_WINDOW_MS } from './helpers.ts'

void test('a caller-owned run that ends after a reload or a close gives one event', async () => {
  await bothModes('reload and close', async (s) => {
    const spawned = await rpc(s, 'spawn', { agent: 'web-open', task: 'HOLD#w1 work over the reload', callerOwned: true })
    assert.equal(spawned.success, true)
    const runId = runIdOf(spawned)
    assert.ok(runId, 'the spawn reply carries a run id')
    await waitForHold(s, 'w1')
    await reloadParent(s)
    release(s, 'w1')
    await awaitEvent(s, runId)
    await observe(DUPLICATE_WINDOW_MS)
    assert.equal(completeEvents(s, runId).length, 1, 'one event')
    assert.equal(parentCalls(s), 0, 'no model call of the parent')
    await waitFor('the visible record', async () => (await visibleRecords(s)).length >= 1, 30_000)
    if (s.mode === 'web') {
      const known = new Set((await childrenOf(s)).map((child) => String(child.id)))
      const spawned2 = await rpc(s, 'spawn', { agent: 'web-open', task: 'HOLD#w2 work over the close', callerOwned: true })
      const run2 = runIdOf(spawned2)
      assert.ok(run2, 'the second spawn reply carries a run id')
      await waitForHold(s, 'w2')
      const second = String((await waitFor('the second child', async () =>
        (await childrenOf(s)).find((child) => !known.has(String(child.id))))).id)
      await stopRuntime(s)
      release(s, 'w2')
      await waitFor('the second child to end its run while the parent is closed', async () =>
        (await sessionStatus(s, second)).isStreaming === false)
      await s.send('STORE# reopen')
      await awaitEvent(s, run2)
      // The event comes from the watcher and may be ahead of the turn of the prompt.
      await waitFor('the STORE# turn', () => parentAnswers(s, 'STORED').length >= 1)
      await parentIdle(s)
      await observe(DUPLICATE_WINDOW_MS)
      assert.equal(completeEvents(s, run2).length, 1, 'exactly one event after the reopening')
      assert.equal(parentCalls(s), 1, 'only the STORE# prompt reached the parent model')
    }
  })
})
