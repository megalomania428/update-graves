// 20261215-01-web-async-children, scenario 17: the child asks its supervisor while the
// runtime of the parent is closed; the parent opens, answers and the reply reaches the
// child.
// cspell:ignore CONTACTSUP
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guard, waitFor, webBoot } from '../lib/stand.ts'
import {
  answersOf, launch, notices, parentCalls, parentIdle, release, waitForHold
} from '../lib/runs.ts'
import { fixtureProfile, waitForWarm } from './helpers.ts'

void test('a request of the child opens the closed parent, whose reply reaches the child', async () => {
  const s = await webBoot(fixtureProfile({ warming: true }))
  await guard(s, async () => {
    await s.send(launch({
      agent: 'web-open',
      task: 'HOLD#cs1 CONTACTSUP asynchronous task that contacts its supervisor'
    }))
    await parentIdle(s)
    await waitForHold(s, 'cs1')
    await waitForWarm(s, 'the parent to be warmed while its child works')
    const activeBefore = await s.active()
    const stopped = await s.web('POST', `/api/sessions/${s.parentId}/cache-warming/stop`, { cwd: s.work })
    assert.equal(stopped.status, 200, JSON.stringify(stopped.body))
    await waitFor('the parent runtime to close', async () => (await s.active()) === activeBefore - 1,
      30_000)
    const before = parentCalls(s)
    release(s, 'cs1')
    await waitFor('the parent to be opened and to answer the request of its child', () =>
      answersOf(s, 'parent').slice(before).some((line) =>
        JSON.stringify(line.content).includes('subagent_supervisor')), 60_000)
    // The parent of the stand replies STAND_DECISION_YES; the child shows the result of its
    // tool after its answer.
    await waitFor('the reply to reach the child', () => answersOf(s, 'worker').some((line) =>
      JSON.stringify(line).includes('STAND_DECISION_YES')), 60_000)
    await waitFor('the completion notice of the child', () => notices(s)[0])
  })
})
