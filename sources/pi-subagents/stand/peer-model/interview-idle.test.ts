// 20261225-02-peer-model-questions, scenario 1: an interview question of A to the idle B;
// the reply of the model of B reaches the code of A.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import { test } from 'node:test'
import {
  checkReplyEvent, createSession, guard, hasAssistant, observe, peerEventsOf, rpcOf,
  waitFor, webBoot
} from '../lib/stand.ts'
import { mark, release, waitForHold } from '../lib/runs.ts'
import {
  WEEK_MS, channelFile, hasHeaderOf, liveCards, openLive, peerReplies, reloadedCards, requestCards,
  requestIdOf, waitForLiveCard
} from '../lib/peer.ts'

// The asker looks for replies every 250 ms; the window of the original scenario is kept.
const SECOND_REPLY_WINDOW_MS = 2000

void test('an interview question reaches an idle session and its reply the asker', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    const A = await createSession(s)
    const B = await createSession(s)
    const C = await createSession(s)
    const live = await openLive(s, B.id)
    const interview = { questions: [{ id: 'q1', question: 'Which way should the task go?' }] }
    const question = `STAND_ASK_S1 ${randomUUID()}`
    // The receiver removes the request file with its reply, so it holds while it is read.
    mark(s, 'hold-peer')
    const reply = await rpcOf(s, A.id, 'peerAsk', {
      to: B.id, reason: 'interview_request', message: question, interview
    })
    const requestId = requestIdOf(reply)
    assert.ok(hasHeaderOf(A.file, A.id), 'the file of the sender A is written')
    await waitForHold(s, 'peer')
    const sent = JSON.parse(fs.readFileSync(channelFile(s, B.id, 'requests', requestId), 'utf8'))
    release(s, 'peer')
    await waitFor('the reply in A', () => peerReplies(s, A.id)[0])
    const events = peerReplies(s, A.id)
    assert.equal(events.length, 1, `exactly one peer-reply in A: ${JSON.stringify(events)}`)
    checkReplyEvent(events[0], { requestId, to: B.id, reason: 'interview_request', status: 'replied' })
    assert.deepEqual(events[0].structuredReply, { answers: { q1: 'stand-answer' } })
    assert.equal(events[0].structuredReplyParseError, undefined)
    await observe(SECOND_REPLY_WINDOW_MS)
    assert.equal(peerReplies(s, A.id).length, 1, 'still one event of A')
    assert.deepEqual(peerReplies(s, B.id), [], 'no peer-reply in B')
    assert.deepEqual(peerReplies(s, C.id), [], 'no peer-reply in C')
    assert.ok(!fs.existsSync(channelFile(s, B.id, 'replies', requestId)), 'the reply file is removed')
    assert.equal(requestCards(B.file, requestId).length, 1, 'one card of the question in the file of B')
    assert.equal(sent.type, 'subagent.supervisor.request')
    assert.equal(sent.reason, 'interview_request')
    assert.equal(sent.expectsReply, true)
    assert.equal(sent.orchestratorSessionId, B.id)
    assert.equal(sent.sender.sessionFile, A.file)
    assert.deepEqual(sent.interview, interview)
    assert.equal(sent.expiresAt, Number(sent.createdAt) + WEEK_MS, 'the question expires after a week')
    assert.ok(!('peerDelivery' in sent), 'no peerDelivery in the request')
    assert.equal(sent.message, question)
    const requestEvents = peerEventsOf(s, B.id, 'subagent:peer-request')
    assert.equal(requestEvents.length, 1, `one peer-request event of B: ${JSON.stringify(requestEvents)}`)
    assert.equal(requestEvents[0].expiresAt, sent.expiresAt, 'the event names the same expiry')
    await waitForLiveCard(live, requestId)
    assert.equal(liveCards(live, requestId).length, 1, 'one live card of the question')
    live.close()
    assert.equal((await reloadedCards(s, B.id, requestId)).length, 1, 'one card in the history after the page reload')
    await waitFor('the model of B to answer', () => hasAssistant(B.file))
    assert.ok(s.auditLines().some((line) => line.model === 'parent' && Array.isArray(line.messages) &&
      JSON.stringify(line.messages).includes(requestId)), 'the provider call with the card is audited')
  })
})
