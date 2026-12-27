// 20261218-01-web-awaited-children, scenario 2: Stop in the chat of the parent aborts the
// child it waits for; its completion is recorded with the report and without a turn.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guard, observe, waitFor } from '../lib/stand.ts'
import {
  childrenOf, completionsOf, launch, ledgerOf, notices, parentCalls, waitForHold
} from '../lib/runs.ts'
import { NO_PARENT_TURN_WINDOW_MS, awaitedBoot } from './helpers.ts'

void test('Stop of the parent aborts the awaited child without a new parent turn', async () => {
  const s = await awaitedBoot()
  await guard(s, async () => {
    await s.send(launch({ async: false, agent: 'web-worker', task: 'HOLD#s2 hold the child' }))
    await waitForHold(s, 's2')
    const childId = String((await waitFor('the child under the parent', async () => (await childrenOf(s))[0])).id)
    const parentTurns = parentCalls(s)
    assert.equal((await s.web('POST', `/api/sessions/${s.parentId}/abort`, { cwd: s.work })).status, 200)
    await waitFor('the child turn to be aborted', () => ledgerOf(s, childId).lastTurn?.outcome === 'aborted', 60_000)
    const completion = await waitFor('the completion of the child in the parent', () =>
      completionsOf(s.parentFile, childId)[0], 30_000)
    assert.match(String(completion.content), /--- SUBSESSION REPORT: [0-9a-f-]+ ---/)
    assert.doesNotMatch(String(completion.content), /Its result was returned/)
    await observe(NO_PARENT_TURN_WINDOW_MS)
    assert.equal(parentCalls(s), parentTurns, 'the stopped parent got no new turn')
    assert.equal(notices(s).length, 0)
    assert.equal(ledgerOf(s, childId).terminated, undefined)
  })
})
