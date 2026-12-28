// 20261225-03-peer-requests-lifecycle, scenario 3: A is closed while B replies; the reopened
// A gets the reply once.
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { test } from 'node:test'
import { checkReplyEvent, guard, observe, waitFor, webBoot } from '../lib/stand.ts'
import { release, stopRuntime } from '../lib/runs.ts'
import { channelFile, peerReplies } from '../lib/peer.ts'
import { askAndHold, pendingOf } from './helpers.ts'

// A removal of the journal record that lags behind the close of A would follow within
// moments; the window of the original scenario is kept.
const CLOSED_ASKER_WINDOW_MS = 2000
// The asker looks for replies every 250 ms; the window of the original scenario is kept.
const SECOND_REPLY_WINDOW_MS = 3000

void test('a reopened asker gets the reply once', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    const { A, B, live, requestId } = await askAndHold(s, 'S3')
    const outbox = channelFile(s, A.id, 'outbox', requestId)
    await stopRuntime(s, A.id)
    await observe(CLOSED_ASKER_WINDOW_MS)
    assert.ok(fs.existsSync(outbox), 'the journal record stays while A is closed')
    release(s, 'peer')
    await waitFor('the reply of B in the channel', () => fs.existsSync(channelFile(s, B.id, 'replies', requestId)))
    assert.deepEqual(peerReplies(s, A.id), [], 'A has no event while closed')
    assert.equal((await s.prompt(A.id, 'PLAINTEXT reopen')).status, 200)
    await waitFor('the reply in the reopened A', () => peerReplies(s, A.id)[0])
    await observe(SECOND_REPLY_WINDOW_MS)
    const events = peerReplies(s, A.id)
    assert.equal(events.length, 1, `exactly one peer-reply in A: ${JSON.stringify(events)}`)
    checkReplyEvent(events[0], {
      requestId, to: B.id, reason: 'need_decision', status: 'replied', message: 'STAND_DECISION_YES'
    })
    assert.ok(!fs.existsSync(outbox), 'the journal record is removed after the event')
    assert.deepEqual(await pendingOf(s, A.id), [], 'nothing is pending in A')
    live.close()
  })
})
