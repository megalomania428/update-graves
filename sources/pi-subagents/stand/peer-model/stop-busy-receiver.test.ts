// 20261225-02-peer-model-questions, scenario 4: Stop of the busy B drops the queued card; it
// is shown again without a turn, and a later prompt answers it.
// cspell:ignore ANSWERPEER
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { test } from 'node:test'
import {
  checkReplyEvent, guard, jsonLines, observe, plainTurn, providerCalls, waitFor, webBoot
} from '../lib/stand.ts'
import { answersOf } from '../lib/runs.ts'
import {
  channelFile, historyCards, liveCards, peerReplies, reloadedCards, requestCards, waitForLiveCard
} from '../lib/peer.ts'
import { askBusyReceiver } from './helpers.ts'

// The card comes back when the stopped turn settles, and a turn for it or a second card
// would follow at once; the windows of the original scenario are kept.
const SHOWN_AGAIN_WINDOW_MS = 3000
const PLAIN_TURN_WINDOW_MS = 2000
// The asker looks for replies every 250 ms.
const SECOND_REPLY_WINDOW_MS = 2000

void test('Stop of a busy session shows its queued question again without a turn', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    const { A, B, live, question, requestId } = await askBusyReceiver(s, 'S4')
    const callsBefore = providerCalls(s)
    const aborted = await s.web('POST', `/api/sessions/${B.id}/abort`, { cwd: s.work })
    assert.ok(aborted.status < 300, `Stop is accepted: ${aborted.status}`)
    await waitFor('the card in the file of B after Stop', () => requestCards(B.file, requestId).length >= 1)
    await observe(SHOWN_AGAIN_WINDOW_MS)
    assert.equal(requestCards(B.file, requestId).length, 1, 'one card in the file of B after Stop')
    assert.equal(providerCalls(s), callsBefore, 'Stop and the card shown again make no provider call')
    await waitForLiveCard(live, requestId)
    assert.equal(liveCards(live, requestId).length, 1, 'one live card')
    live.close()
    assert.equal((await reloadedCards(s, B.id, requestId)).length, 1, 'one card in the history after the page reload')
    assert.deepEqual(peerReplies(s, A.id), [], 'no answer yet')
    await plainTurn(s, B.id, B.file, 'PLAINTEXT only')
    const plainCall = answersOf(s, 'parent').find((line) => line.lastUser?.includes('PLAINTEXT'))
    assert.ok(JSON.stringify(plainCall?.messages).includes(question), 'the call of the next prompt contains the card')
    assert.ok(jsonLines(B.file).some((entry) => entry.type === 'message' &&
      JSON.stringify(entry.message).includes('PLAIN_OK')), 'the plain prompt is answered')
    await observe(PLAIN_TURN_WINDOW_MS)
    assert.equal(requestCards(B.file, requestId).length, 1, 'still one card in the file of B after the plain turn')
    assert.deepEqual(peerReplies(s, A.id), [], 'the plain answer sends no reply')
    assert.equal((await s.prompt(B.id, 'ANSWERPEER now')).status, 200)
    await waitFor('the reply in A', () => peerReplies(s, A.id)[0])
    await observe(SECOND_REPLY_WINDOW_MS)
    const events = peerReplies(s, A.id)
    assert.equal(events.length, 1, 'one peer-reply in A')
    checkReplyEvent(events[0], {
      requestId, to: B.id, reason: 'need_decision', status: 'replied', message: 'STAND_DECISION_YES'
    })
    assert.equal(requestCards(B.file, requestId).length, 1, 'one card in the file of B at the end')
    assert.equal((await historyCards(s, B.id, requestId)).length, 1, 'one card in the history of B at the end')
    assert.ok(!fs.existsSync(channelFile(s, B.id, 'replies', requestId)), 'the reply file is removed')
  })
})
