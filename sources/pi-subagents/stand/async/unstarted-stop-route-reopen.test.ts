// cspell:ignore subsessions
// 20261215-01-web-async-children, scenario 19: the launch of an asynchronous child fails
// while the parent runs a long tool; the user stops the parent through the stop route
// (the runtime closes), then the parent is opened again.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guard, observe, sessionStatus, waitFor, webBoot } from '../lib/stand.ts'
import {
  bashStarted, childrenOf, completionsOf, linksOf, notices, release, waitingOf
} from '../lib/runs.ts'
import {
  BUSY_PARENT_WINDOW_MS, SETTLED_NOTICE_WINDOW_MS, UNSTARTED_LAUNCH, unstartedProfile
} from './helpers.ts'

// A closed runtime that kept the queued notice would record it within this window.
const CLOSED_RUNTIME_WINDOW_MS = 3000
// A further open would record another completion within this window.
const FURTHER_OPEN_WINDOW_MS = 2000

void test('Stop through the stop route loses the queued notice until the parent opens again', async () => {
  const s = await webBoot(unstartedProfile())
  await guard(s, async () => {
    await s.send(UNSTARTED_LAUNCH)
    const child = await waitFor('the failed child in the session list', async () => (await childrenOf(s))[0])
    const childId = String(child.id)
    const completions = (): number => completionsOf(s.parentFile, childId).length
    await waitFor('the long tool of the parent to run', () => bashStarted(s, 'bad'))
    await observe(BUSY_PARENT_WINDOW_MS)
    assert.equal((await sessionStatus(s, s.parentId)).isStreaming, true,
      'the parent still runs its long tool, so the notice waits in its queue')
    assert.equal(completions(), 0, 'no completion yet')
    assert.equal((await s.web('POST', `/api/sessions/${s.parentId}/stop`, { cwd: s.work })).status, 200)
    // The child stays open: the adapter polls its status.
    await waitFor('the parent runtime to close', async () => (await s.active()) <= 1, 30_000)
    await observe(CLOSED_RUNTIME_WINDOW_MS)
    assert.equal(completions(), 0, 'the closed runtime lost the queued notice')
    assert.equal(waitingOf(s), 'subsessions', 'before the parent is opened again it still looks as waiting')
    await sessionStatus(s, s.parentId)
    await waitFor('the completion of the refused child in the parent', () => completions() > 0, 30_000)
    await observe(SETTLED_NOTICE_WINDOW_MS)
    assert.equal(linksOf(s.parentFile).length, 1, 'the link of the failed child is in the parent')
    assert.equal(completions(), 1, 'exactly one completion of the child')
    assert.notEqual(waitingOf(s), 'subsessions', 'classify does not count the parent as waiting')
    assert.equal(notices(s).length, 0, 'the stopped parent was not woken')
    assert.equal((await sessionStatus(s, s.parentId)).isStreaming, false)
    await sessionStatus(s, s.parentId)
    await observe(FURTHER_OPEN_WINDOW_MS)
    assert.equal(completions(), 1, 'a further open adds nothing')
    release(s, 'bad')
  })
})
