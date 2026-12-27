// 20261215-01-web-async-children, scenario 14: PI WEB is slow to accept the file of an
// asynchronous child (its first lstat waits past the request limit of the adapter); the
// adapter gives up and stops the child, then the late acceptance runs on and must be
// refused: nothing is tracked, the parent has no link and no wait, no child is open.
// cspell:ignore lstat
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guard, jsonLines, observe, sessionStatus, waitFor, webBoot } from '../lib/stand.ts'
import { answersOf, holds } from '../lib/runs.ts'
import { ASYNC_START, delayLog, fixtureProfile, preload } from './helpers.ts'

// The wait of the acceptance outlasts the limit of 30 s of the adapter for a request of
// the daemon, which the scenario checks.
const DELAY_ADOPT_MS = 38_000
// The adapter fails no sooner than its request limit, up to one second of clock skew.
const ADAPTER_FAILURE_MIN_MS = 29_000
// The late acceptance refuses within moments after the wait; an accepted child would
// open within this window.
const LATE_ACCEPTANCE_WINDOW_MS = 3000

void test('a late acceptance of a child the adapter gave up is refused', async () => {
  const s = await webBoot(fixtureProfile({
    daemonEnv: preload('delay-adopt.cjs', { STAND_DELAY_ADOPT_MS: String(DELAY_ADOPT_MS) })
  }))
  await guard(s, async () => {
    const started = Date.now()
    await s.send(ASYNC_START)
    await waitFor('the delayed acceptance to start', () => delayLog(s).includes('delay-start'), 60_000)
    const delayLine = delayLog(s).split('\n')[0]
    assert.match(delayLine, /adoptSessionFile/, `the delayed call is the one of the acceptance: ${delayLine}`)
    await waitFor('the parent to end its turn with the adapter error', async () =>
      (await sessionStatus(s, s.parentId)).isStreaming === false)
    const failedAfter = Date.now() - started
    assert.ok(failedAfter >= ADAPTER_FAILURE_MIN_MS, `the adapter waited for its request timeout: ${failedAfter} ms`)
    const parentAnswer = answersOf(s, 'parent').map((line) => JSON.stringify(line.content)).join('\n')
    assert.match(parentAnswer, /PI WEB hosting: /, 'the subagent tool returned the error of the adapter')
    await waitFor('the delayed acceptance to end', () => delayLog(s).includes('delay-end'), 60_000)
    await observe(LATE_ACCEPTANCE_WINDOW_MS)
    assert.equal(await s.active(), 1, 'only the parent is open in the session daemon')
    assert.deepEqual(jsonLines(s.parentFile).filter((entry) =>
      entry.customType === 'pi-web.subsession.link' || entry.customType === 'subsession.completion')
      .map((entry) => entry.customType), [],
    'the parent has no link and no completion for a child that never started')
    assert.equal(holds(s, 'async1').length, 0, 'the child never began its task')
    assert.ok(!answersOf(s, 'worker').some((line) => String(line.lastUser).includes('asynchronous task')),
      'the child never asked the model')
  })
})
