// cspell:ignore subsessions
// 20261218-01-web-awaited-children, scenario 10: a child with an awaiting claim that is
// stopped before it started working: the notice has no new turn and the tool returned
// the error.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guard, observe, waitFor } from '../lib/stand.ts'
import {
  childrenOf, completionsOf, doneLines, launch, notices, parentCalls, waitingOf
} from '../lib/runs.ts'
import { NO_PARENT_TURN_WINDOW_MS, awaitedBoot } from './helpers.ts'

void test('an unstarted awaited child ends the wait with a notice and no new turn', async () => {
  const s = await awaitedBoot(true)
  await guard(s, async () => {
    await s.send(launch({ async: false, agent: 'web-bad', task: 'never starts' }))
    const reported = await waitFor('the tool result of the waiting call', () => doneLines(s)[0])
    assert.match(JSON.stringify(reported.content), /tool|refused|locked|not provide|no_such_tool/i)
    const childId = String((await waitFor('the failed child under the parent', async () =>
      (await childrenOf(s))[0], 30_000)).id)
    const completion = await waitFor('the completion of the unstarted child', () =>
      completionsOf(s.parentFile, childId)[0], 30_000)
    assert.match(String(completion.content), /was stopped before it started working/)
    const parentTurns = parentCalls(s)
    await observe(NO_PARENT_TURN_WINDOW_MS)
    assert.equal(parentCalls(s), parentTurns, 'no new parent turn')
    assert.equal(notices(s).length, 0)
    assert.notEqual(waitingOf(s), 'subsessions')
  })
})
