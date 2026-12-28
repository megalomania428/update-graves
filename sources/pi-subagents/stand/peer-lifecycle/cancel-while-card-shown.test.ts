// 20261225-03-peer-requests-lifecycle, scenario 1: a question is cancelled while the card of
// B is shown; the later reply of B is refused.
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { test } from 'node:test'
import { guard, observe, rpcOf, waitFor, webBoot, type Entry } from '../lib/stand.ts'
import { answersOf, release } from '../lib/runs.ts'
import { WEEK_MS, channelFile, liveCards, peerReplies } from '../lib/peer.ts'
import { askAndHold, pendingOf } from './helpers.ts'

// The asker looks for replies every 250 ms; the window of the original scenario is kept.
const CANCELLED_REPLY_WINDOW_MS = 5000
// The tolerance of the original scenario for the week of a question.
const EXPIRY_TOLERANCE_MS = 5000

void test('a cancelled question refuses the later reply', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    const { A, B, live, requestId } = await askAndHold(s, 'S1')
    assert.equal(liveCards(live, requestId).length, 1, 'one live card of the question')
    const mine = async (): Promise<Entry[]> =>
      (await pendingOf(s, A.id)).filter((item) => item.requestId === requestId)
    const pending = await mine()
    assert.equal(pending.length, 1, 'the request is pending')
    assert.equal(pending[0].kind, 'ask')
    assert.equal(pending[0].to, B.id)
    assert.ok(Math.abs(pending[0].expiresAt - pending[0].createdAt - WEEK_MS) < EXPIRY_TOLERANCE_MS,
      `the question expires 7 days after its creation: ${JSON.stringify(pending[0])}`)
    assert.ok(fs.existsSync(channelFile(s, A.id, 'outbox', requestId)), 'the journal record of the sender exists')
    const cancelled = await rpcOf(s, A.id, 'peerCancel', { requestId })
    assert.equal(cancelled.success, true, JSON.stringify(cancelled))
    assert.deepEqual(cancelled.data, { requestId, cancelled: true })
    assert.deepEqual(await mine(), [], 'no longer pending')
    const second = await rpcOf(s, A.id, 'peerCancel', { requestId })
    assert.equal(second.success, false)
    assert.equal(second.error?.code, 'not_found', `second cancel: ${JSON.stringify(second)}`)
    release(s, 'peer')
    const refused = await waitFor('the tool result of the reply of B', () => answersOf(s, 'parent')
      .flatMap((line): Entry[] => line.messages).filter((message) => message.role === 'toolResult' &&
        message.toolName === 'subagent_supervisor').at(-1))
    assert.ok(JSON.stringify(refused).includes('its sender cancelled it'), 'the reply is refused with the reason')
    assert.equal(refused.isError, true, 'the result of the tool is an error')
    await waitFor('the channel of B to be clean', () => !fs.existsSync(channelFile(s, B.id, 'replies', requestId)) &&
      !fs.existsSync(channelFile(s, B.id, 'requests', requestId)))
    await observe(CANCELLED_REPLY_WINDOW_MS)
    assert.deepEqual(peerReplies(s, A.id), [], 'no peer-reply in A')
    assert.deepEqual(peerReplies(s, B.id), [], 'no peer-reply in B')
    assert.deepEqual(await pendingOf(s, A.id), [], 'nothing is pending in A')
    assert.ok(!fs.existsSync(channelFile(s, A.id, 'outbox', requestId)), 'the journal record is removed')
    live.close()
  })
})
