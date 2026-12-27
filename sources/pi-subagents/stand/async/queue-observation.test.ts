// 20261215-01-web-async-children, scenario 16: the queue observation of a working child
// gets its snapshot: no 400 and no reconnect loop in the daemon log.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guard, observe, waitFor, webBoot } from '../lib/stand.ts'
import {
  childrenOf, daemonRequests, notices, release, statusCodes, waitForHold
} from '../lib/runs.ts'
import { ASYNC_START, fixtureProfile } from './helpers.ts'

// A failed snapshot or a reconnect loop of the adapter, which reconnects 200 ms after a
// close, shows within this window; the window of the original scenario is kept.
const OBSERVATION_WINDOW_MS = 8000

void test('the queue observation of a working child gets its snapshot', async () => {
  const s = await webBoot(fixtureProfile())
  await guard(s, async () => {
    await s.send(ASYNC_START)
    await waitForHold(s, 'async1')
    const children = await childrenOf(s)
    assert.equal(children.length, 1)
    const childId = String(children[0].id)
    const snapshots = (): typeof children => statusCodes(s).filter((entry) => String(entry.url).includes('/status'))
      .filter((entry) => String(entry.url).startsWith(`/sessions/${childId}/status?cwd=`))
    await waitFor('the first snapshot of the queue of the child', () => snapshots().length > 0)
    await observe(OBSERVATION_WINDOW_MS)
    const statusRequests = statusCodes(s).filter((entry) => String(entry.url).includes('/status'))
    const bad = statusRequests.filter((entry) => Number(entry.status) >= 400)
    assert.deepEqual(bad.map((entry) => `${String(entry.method)} ${String(entry.url)} ${String(entry.status)}`), [],
      'no status request of the daemon failed')
    const eventRequests = daemonRequests(s).filter((entry) => entry.req?.url === `/sessions/${childId}/events`)
    assert.ok(eventRequests.length <= 3,
      `the observation of the child did not reconnect in a loop: ${eventRequests.length} event connections`)
    assert.ok(snapshots().length >= 1, 'the snapshot of the queue was requested with the cwd')
    release(s, 'async1')
    await waitFor('the parent to be told', () => notices(s)[0])
  })
})
