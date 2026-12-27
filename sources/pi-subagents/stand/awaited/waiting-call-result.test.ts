// cspell:ignore subsessions
// 20261218-01-web-awaited-children, scenarios 1 and 8: a waiting call returns its result;
// the child is a tracked, labelled child; the parent is not woken; classify counts the
// parent as waiting only while the child works. The same run serves both.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guard, observe, waitFor } from '../lib/stand.ts'
import {
  childrenOf, completionsOf, doneLines, launch, ledgerOf, notices, parentCalls, release,
  waitForHold, waitingOf
} from '../lib/runs.ts'
import { NO_PARENT_TURN_WINDOW_MS, SHORT, awaitedBoot } from './helpers.ts'

void test('a waiting call returns the result of a tracked child without a parent turn', async () => {
  const s = await awaitedBoot(true)
  await guard(s, async () => {
    await s.send(launch({ async: false, agent: 'web-worker', task: 'HOLD#s1 hold the child' }))
    await waitForHold(s, 's1')
    const child = await waitFor('the child under the parent', async () => (await childrenOf(s))[0])
    const childId = String(child.id)
    assert.match(String(child.name ?? ''), /web-worker/)
    assert.equal(waitingOf(s), 'subsessions', '8: while the awaited child works the parent counts as waiting')
    release(s, 's1')
    const done = await waitFor('the parent to report the result', () => doneLines(s)[0])
    assert.match(JSON.stringify(done.content), /WORKER_DONE/)
    const completion = await waitFor('the completion of the child in the parent', () =>
      completionsOf(s.parentFile, childId)[0], 30_000)
    assert.equal(completion.content,
      `Subsession ${childId} (web-worker, pi-subagents run ${String(ledgerOf(s, childId).runId)}) stopped working (idle). ${SHORT}`)
    const parentTurns = parentCalls(s)
    await observe(NO_PARENT_TURN_WINDOW_MS)
    assert.equal(parentCalls(s), parentTurns, 'the parent got no new turn')
    assert.equal(notices(s).length, 0)
    assert.equal(ledgerOf(s, childId).mode, 'async')
    assert.equal(ledgerOf(s, childId).launchResult?.outcome, 'completed')
    assert.notEqual(waitingOf(s), 'subsessions',
      '8: after the claimed period classify no longer counts the parent as waiting')
  })
})
