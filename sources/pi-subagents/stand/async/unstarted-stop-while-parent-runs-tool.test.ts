// cspell:ignore subsessions
// 20261215-01-web-async-children, scenario 18: the launch of an asynchronous child fails
// while the parent runs a long tool; the user stops the parent before the notice of the
// unstarted child is delivered.
// cspell:ignore LAUNCHHOLD
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guard, jsonLines, observe, sessionStatus, waitFor, webBoot } from '../lib/stand.ts'
import {
  answersOf, bashStarted, childrenOf, completionsOf, linksOf, release, waitingOf
} from '../lib/runs.ts'
import {
  BUSY_PARENT_WINDOW_MS, NOT_WARM_LIMIT_MS, SETTLED_NOTICE_WINDOW_MS, UNSTARTED_LAUNCH,
  unstartedProfile, waitForNotWarm
} from './helpers.ts'

void test('Stop of a busy parent keeps one completion of the unstarted child and no wake', async () => {
  const s = await webBoot(unstartedProfile())
  await guard(s, async () => {
    await s.send(UNSTARTED_LAUNCH)
    const child = await waitFor('the failed child in the session list', async () => (await childrenOf(s))[0])
    const childId = String(child.id)
    await waitFor('the long tool of the parent to run', () => bashStarted(s, 'bad'))
    await observe(BUSY_PARENT_WINDOW_MS)
    assert.equal((await sessionStatus(s, s.parentId)).isStreaming, true,
      'the parent still runs its long tool, so the notice waits in its queue')
    assert.equal(jsonLines(s.parentFile).filter((entry) => entry.customType === 'subsession.completion').length,
      0, 'no completion yet')
    assert.equal((await s.web('POST', `/api/sessions/${s.parentId}/abort`, { cwd: s.work })).status, 200)
    await waitFor('the parent to stop streaming', async () =>
      (await sessionStatus(s, s.parentId)).isStreaming === false, 30_000)
    await waitFor('the completion of the refused child in the parent', () =>
      completionsOf(s.parentFile, childId).length > 0, 30_000)
    await observe(SETTLED_NOTICE_WINDOW_MS)
    assert.equal(linksOf(s.parentFile).length, 1, 'the link of the failed child is in the parent')
    assert.equal(completionsOf(s.parentFile, childId).length, 1, 'exactly one completion of the child')
    assert.notEqual(waitingOf(s), 'subsessions', 'classify does not count the parent as waiting')
    assert.equal(answersOf(s, 'parent').filter((line) =>
      String(line.lastUser).includes('stopped before it started working') &&
      JSON.stringify(line.content).includes('PARENT_NOTIFIED')).length, 0, 'the stopped parent was not woken')
    assert.equal((await sessionStatus(s, s.parentId)).isStreaming, false)
    await waitForNotWarm(s, 'the parent not to be kept warm', NOT_WARM_LIMIT_MS)
    release(s, 'bad')
  })
})
