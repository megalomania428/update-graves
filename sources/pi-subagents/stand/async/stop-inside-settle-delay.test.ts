// 20261215-01-web-async-children, scenario 13: a child stopped within the settle delay
// after its work period tells the parent once. The settle-hold preload of the daemon
// holds the settle timer, so the stop lands inside the delay without a race with it.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guard, observe, waitFor, webBoot } from '../lib/stand.ts'
import {
  answersOf, childrenOf, completionsOf, mark, notices, parentIdle, release, waitForHold
} from '../lib/runs.ts'
import {
  ASYNC_START, fixtureProfile, pendingSettleTimers, preload, reportsOf, settleEvents
} from './helpers.ts'

// A second notice would come right after the held settle timer fires; three settle
// delays of pi-web (1 s) leave room for it.
const SECOND_NOTICE_WINDOW_MS = 3000

void test('a child stopped inside the settle delay tells the parent once', async () => {
  const s = await webBoot(fixtureProfile({ daemonEnv: preload('settle-hold.cjs') }))
  await guard(s, async () => {
    mark(s, 'hold-settle')
    await s.send(ASYNC_START)
    await waitForHold(s, 'async1')
    const child = await waitFor('the asynchronous child', async () => (await childrenOf(s))[0])
    await parentIdle(s)
    release(s, 'async1')
    await waitFor('the child to answer', () => answersOf(s, 'worker').find((line) =>
      String(line.lastUser).includes('asynchronous task')))
    await waitFor('the report of the child', () => reportsOf(String(child.path)).length > 0)
    await waitFor('the settle timer of the child', () => settleEvents(s).includes('settle-armed'))
    assert.equal(notices(s).length, 0, 'inside the settle delay the parent is not told yet')
    assert.ok(pendingSettleTimers(s) > 0, 'the settle timer is armed, not cleared or fired')
    const stopped = await s.web('POST', `/api/sessions/${String(child.id)}/stop`, { cwd: s.work })
    assert.equal(stopped.status, 200)
    assert.ok(!settleEvents(s).includes('settle-fired'), 'the stop came while the settle timer was held')
    const answer = await waitFor('the parent to be told', () => notices(s)[0], 30_000)
    // The close does not wait for its notice, which can reach the parent before the
    // response of the stop; the held timer shows that the notice is the one of the stop.
    assert.ok(!settleEvents(s).includes('settle-fired'), 'the stop told the parent')
    const text = String(answer.content[0].text)
    assert.match(text, /stopped working \(idle\)/)
    assert.match(text, /--- SUBSESSION REPORT:/)
    release(s, 'settle')
    await observe(SECOND_NOTICE_WINDOW_MS)
    assert.equal(notices(s).length, 1, 'exactly one notice, none after the settle delay')
    assert.equal(completionsOf(s.parentFile, String(child.id)).length, 1, 'one completion in the parent')
  })
})
