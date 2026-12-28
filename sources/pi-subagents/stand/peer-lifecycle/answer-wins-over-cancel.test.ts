// 20261225-03-peer-requests-lifecycle, scenario 2: a reply that came first wins over the
// cancellation.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { checkReplyEvent, createSession, guard, observe, rpcOf, waitFor, webBoot } from '../lib/stand.ts'
import { askDecision, peerReplies } from '../lib/peer.ts'

// The asker looks for replies every 250 ms; the window of the original scenario is kept.
const SECOND_REPLY_WINDOW_MS = 3000

void test('a cancellation after the reply is refused', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    const A = await createSession(s)
    const B = await createSession(s)
    const requestId = await askDecision(s, A, B, `STAND_CANCEL_S2 ${randomUUID()}`)
    await waitFor('the reply in A', () => peerReplies(s, A.id)[0])
    const cancelled = await rpcOf(s, A.id, 'peerCancel', { requestId })
    assert.equal(cancelled.success, false)
    assert.equal(cancelled.error?.code, 'invalid_state', `cancel after the reply: ${JSON.stringify(cancelled)}`)
    await observe(SECOND_REPLY_WINDOW_MS)
    const events = peerReplies(s, A.id)
    assert.equal(events.length, 1, `exactly one peer-reply in A: ${JSON.stringify(events)}`)
    checkReplyEvent(events[0], {
      requestId, to: B.id, reason: 'need_decision', status: 'replied', message: 'STAND_DECISION_YES'
    })
    assert.deepEqual(peerReplies(s, B.id), [], 'no peer-reply in B')
  })
})
