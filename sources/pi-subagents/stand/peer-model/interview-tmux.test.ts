// 20261225-02-peer-model-questions, scenario 3: two interactive Pi in tmux, an
// interview question from A to B answered by the model of B.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { test } from 'node:test'
import {
  checkReplyEvent, observe, peerCards, stopTmux, tmuxPi, tmuxShared, waitFor
} from '../lib/stand.ts'

// A repeated reply would follow the first one within seconds.
const SECOND_REPLY_WINDOW_MS = 2500

void test('an interview question between two interactive Pi in tmux', async () => {
  const shared = tmuxShared()
  try {
    const A = await tmuxPi('a', shared)
    const B = await tmuxPi('b', shared)
    assert.ok(A.id !== B.id, 'two sessions')
    const question = `STAND_ASK_S3 ${randomUUID()}`
    const interview = { questions: [{ id: 'q1', question: 'Which way should the task go?' }] }
    const reply = await A.rpc('peerAsk', { to: B.id, reason: 'interview_request', message: question, interview })
    assert.ok(reply.success === true && reply.data?.requestId !== undefined,
      `a reply with requestId: ${JSON.stringify(reply)}`)
    const requestId = String(reply.data.requestId)
    await waitFor('the peer-reply event of A', () => A.events('subagent:peer-reply')[0])
      .catch((error) => {
        console.log(`PANE b:\n${B.pane()}`)
        throw error
      })
    await observe(SECOND_REPLY_WINDOW_MS)
    const events = A.events('subagent:peer-reply')
    assert.equal(events.length, 1, `one peer-reply: ${JSON.stringify(events)}`)
    checkReplyEvent(events[0], { requestId, to: B.id, reason: 'interview_request', status: 'replied' })
    assert.deepEqual(events[0].structuredReply, { answers: { q1: 'stand-answer' } })
    // tmux draws the pane after the event, later still on a loaded runner.
    const screen = await waitFor('the card, the question and the reply on the screen of B', () => {
      const text = B.pane()
      return (text.includes('Sender session:') || text.includes('needs')) && text.includes(question) &&
        (text.includes('Replied to supervisor request') || text.includes('PEER_ANSWERED')) && text
    }).catch((error) => {
      console.log(`PANE b:\n${B.pane()}\nPANE a:\n${A.pane()}`)
      throw error
    })
    console.log(`PANE b:\n${screen}\nPANE a:\n${A.pane()}`)
    assert.ok(B.file !== undefined, 'B has a session file')
    assert.equal(peerCards(B.file, requestId).length, 1, 'one card in the file of B')
    assert.ok(!fs.existsSync(path.join(shared.tempRoot, 'supervisor-channels', `peer-${B.id}`,
      'replies', `${requestId}.json`)), 'the reply file is removed')
    assert.deepEqual(B.events('subagent:peer-reply'), [], 'no peer-reply in B')
  } finally {
    stopTmux()
  }
})
