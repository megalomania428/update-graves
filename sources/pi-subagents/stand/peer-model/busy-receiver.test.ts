// 20261225-02-peer-model-questions, scenario 2: a question reaches the busy B only after its
// current work.
// cspell:ignore BUSYSLEEP
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  checkReplyEvent, guard, jsonLines, observe, waitFor, webBoot, type Entry
} from '../lib/stand.ts'
import { answersOf, release } from '../lib/runs.ts'
import { historyCards, peerReplies, requestCards } from '../lib/peer.ts'
import { askBusyReceiver } from './helpers.ts'

// The asker looks for replies every 250 ms; the window of the original scenario is kept.
const SECOND_REPLY_WINDOW_MS = 1500
const REPLY_LIMIT_MS = 120_000

void test('a question waits for the end of the turn of a busy session', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    const { A, B, C, live, question, requestId } = await askBusyReceiver(s, 'S2')
    assert.deepEqual(peerReplies(s, A.id), [], 'no answer while the slow tool runs')
    release(s, 'busy')
    await waitFor('the reply in A', () => peerReplies(s, A.id)[0], REPLY_LIMIT_MS)
    const events = peerReplies(s, A.id)
    assert.equal(events.length, 1)
    checkReplyEvent(events[0], {
      requestId, to: B.id, reason: 'need_decision', status: 'replied', message: 'STAND_DECISION_YES'
    })
    const entries = jsonLines(B.file)
    const toolResultAt = entries.findIndex((entry) => entry.type === 'message' &&
      entry.message?.role === 'toolResult' && entry.message.toolName === 'bash')
    const busyDoneAt = entries.findIndex((entry) => entry.type === 'message' &&
      entry.message?.role === 'assistant' && JSON.stringify(entry.message).includes('BUSY_DONE'))
    const cardAt = entries.findIndex((entry) => entry.type === 'custom_message' &&
      entry.details?.requestId === requestId)
    assert.ok(toolResultAt >= 0 && busyDoneAt > toolResultAt,
      `the turn of B ended with its tool result and BUSY_DONE: ${toolResultAt} ${busyDoneAt}`)
    assert.ok(cardAt > busyDoneAt, `the card follows the end of the busy turn: ${busyDoneAt} ${cardAt}`)
    const calls = answersOf(s, 'parent')
    const afterTool = calls.find((line) => line.lastUser.includes('BUSYSLEEP') === true &&
      line.messages.some((message: Entry) => message.role === 'toolResult'))
    assert.ok(afterTool !== undefined, 'the call of B after the slow tool is audited')
    assert.ok(!JSON.stringify(afterTool.messages).includes(question), 'that call has no text of the question')
    assert.ok(afterTool.content.some((part: Entry) => part.type === 'text' && part.text === 'BUSY_DONE'),
      'the turn was not interrupted')
    assert.ok(calls.some((line) => JSON.stringify(line.messages).includes(question)),
      'a later call of B carries the question')
    assert.equal(requestCards(B.file, requestId).length, 1, 'one card in the file of B')
    await observe(SECOND_REPLY_WINDOW_MS)
    assert.equal(peerReplies(s, A.id).length, 1, 'one event of A')
    assert.deepEqual([...peerReplies(s, B.id), ...peerReplies(s, C.id)], [], 'no peer-reply in B and C')
    assert.equal((await historyCards(s, B.id, requestId)).length, 1, 'one card in the history of B')
    live.close()
  })
})
