// 20261218-01-web-awaited-children, scenario 3: closing the runtime of the parent during
// the wait does not abort the child; it works on and its notice wakes the parent.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guard, observe, sessionStatus, waitFor } from '../lib/stand.ts'
import {
  childrenOf, launch, ledgerOf, notices, release, stopRuntime, waitForHold
} from '../lib/runs.ts'
import { awaitedBoot } from './helpers.ts'

// An abort that the close of the parent sent to the child would stop its stream within
// this window; the window of the original scenario is kept.
const CLOSED_PARENT_WINDOW_MS = 2500

void test('closing the parent runtime leaves the awaited child working', async () => {
  const s = await awaitedBoot()
  await guard(s, async () => {
    await s.send(launch({ async: false, agent: 'web-worker', task: 'HOLD#s3 hold the child' }))
    await waitForHold(s, 's3')
    const childId = String((await waitFor('the child under the parent', async () => (await childrenOf(s))[0])).id)
    await stopRuntime(s)
    await observe(CLOSED_PARENT_WINDOW_MS)
    assert.equal((await sessionStatus(s, childId)).isStreaming, true,
      'the child still works after the runtime of the parent closed')
    release(s, 's3')
    const notified = await waitFor('the notice to wake the parent', () => notices(s)[0])
    assert.match(JSON.stringify(notified.content), /--- SUBSESSION REPORT: [0-9a-f-]+ ---/)
    assert.doesNotMatch(JSON.stringify(notified.content), /Its result was returned/)
    assert.equal(ledgerOf(s, childId).lastTurn?.outcome, 'completed')
  })
})
