// 20261222-01-caller-owned-runs, scenario 3 (pi-web): runs of one child with the parent
// closed, a busy ordinary child, resume and reload at once.
// cspell:ignore ACCEPTREPORT FAILTURN
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guard, jsonLines, observe, rpc, sessionStatus, waitFor, webBoot } from '../lib/stand.ts'
import {
  awaitEvent, childrenOf, completeEvents, doneLines, launch, notices, parentAnswers, parentCalls,
  parentIdle, reloadParent, release, runIdOf, stopRuntime, waitForHold
} from '../lib/runs.ts'
import {
  CLOSED_PARENT_WINDOW_MS, DUPLICATE_WINDOW_MS, SETTLE_WINDOW_MS, cut, eventsWhileClosed,
  hasCallerRuns, rpcMark
} from './helpers.ts'

void test('caller-owned events stay one per run with the parent closed, busy or reloaded', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    const childIdle = async (id: string): Promise<void> => {
      await waitFor(`the child ${id} to end its run`, async () =>
        (await sessionStatus(s, id)).isStreaming === false)
    }
    const first = await rpc(s, 'spawn', { agent: 'web-open', task: 'HOLD#s1 first of two ACCEPTREPORT', callerOwned: true })
    assert.equal(first.success, true)
    const run1 = runIdOf(first)
    assert.ok(run1, 'the spawn reply carries a run id')
    await waitForHold(s, 's1')
    const childId = String((await waitFor('the child under the parent', async () => (await childrenOf(s))[0])).id)
    await stopRuntime(s)
    // pi-web reopens the closed parent to record the quiet completion, so the event may
    // come before the prompt below, but only from the runtime that starts again.
    const closed = rpcMark(s)
    release(s, 's1')
    await childIdle(childId)
    await observe(CLOSED_PARENT_WINDOW_MS)
    assert.equal(eventsWhileClosed(s, s.parentId, closed, run1), 0,
      'no event while the parent is closed')
    await s.send('STORE# reopen')
    const event1 = await awaitEvent(s, run1)
    assert.equal(eventsWhileClosed(s, s.parentId, closed, run1), 0,
      'no event before the parent starts again')
    assert.equal(event1.callerOwned, true)
    const second = await rpc(s, 'resume', { id: childId, message: 'HOLD#s2 FAILTURN second of two', callerOwned: true })
    console.log('second:', cut(second))
    assert.equal(second.success, true)
    const run2 = runIdOf(second)
    assert.ok(run2, 'the resume reply carries a run id')
    await waitForHold(s, 's2')
    await stopRuntime(s)
    release(s, 's2')
    await childIdle(childId)
    await s.send('STORE# reopen again')
    const event2 = await awaitEvent(s, run2)
    // The event comes from the watcher and may be ahead of the turn of the prompt.
    await waitFor('both STORE# turns', () => parentAnswers(s, 'STORED').length >= 2)
    await parentIdle(s)
    await observe(DUPLICATE_WINDOW_MS)
    assert.equal(completeEvents(s, run1).length, 1, 'one event for run 1')
    assert.equal(completeEvents(s, run2).length, 1, 'one event for run 2')
    assert.notEqual(event1.state, event2.state, `outcomes differ: ${String(event1.state)} / ${String(event2.state)}`)
    assert.equal(parentCalls(s), 2, 'only the two STORE# prompts reached the parent model')
    // A busy ordinary child: the check refuses before anything is recorded.
    const known = new Set((await childrenOf(s)).map((child) => String(child.id)))
    await s.send(launch({ agent: 'web-open', task: 'HOLD#b3 ordinary busy child' }))
    const ordinary = await waitFor('the ordinary child', async () =>
      (await childrenOf(s)).find((child) => !known.has(String(child.id))), 60_000)
    const ordinaryId = String(ordinary.id)
    await waitForHold(s, 'b3')
    const busy = await rpc(s, 'resume', { id: ordinaryId, message: 'must be refused', callerOwned: true })
    console.log('busy reply:', cut(busy))
    assert.equal(busy.success, false)
    assert.ok(!hasCallerRuns(s, ordinaryId), 'no caller-runs file of the busy child')
    assert.ok(!s.parentText().includes(`"sessionId":"${ordinaryId}"`) ||
      !jsonLines(s.parentFile).some((entry) => entry.customType === 'pi-web.subsession.quiet' &&
        entry.data?.sessionId === ordinaryId), 'no quiet record of the busy child')
    // The launch turn of the parent ends before the wake is counted.
    await waitFor('the launch turn of the parent to end', async () => doneLines(s).length >= 1 &&
      (await sessionStatus(s, s.parentId)).isStreaming === false)
    const callsBefore = parentCalls(s)
    release(s, 'b3')
    await waitFor('the parent to be woken by the end of the ordinary child', () =>
      parentCalls(s) > callsBefore, 90_000)
    // Settled: idle with the same number of model calls over a whole window.
    let settled = -1
    await waitFor('the parent to settle', async () => {
      const calls = parentCalls(s)
      const done = calls === settled && notices(s).length >= 1 &&
        (await sessionStatus(s, s.parentId)).isStreaming === false
      settled = calls
      if (!done) await observe(SETTLE_WINDOW_MS)
      return done
    }, 60_000)
    // Resume with the option and a reload of the parent at once.
    const third = await rpc(s, 'resume', { id: childId, message: 'HOLD#s4 third after reload', callerOwned: true })
    assert.equal(third.success, true)
    const run3 = runIdOf(third)
    assert.ok(run3, 'the resume reply carries a run id')
    await reloadParent(s)
    await waitForHold(s, 's4')
    const callsMid = parentCalls(s)
    release(s, 's4')
    await awaitEvent(s, run3)
    await observe(DUPLICATE_WINDOW_MS)
    assert.equal(completeEvents(s, run3).length, 1, 'one event for run 3')
    assert.equal(parentCalls(s), callsMid, 'no model call of the parent after the reload')
  })
})
