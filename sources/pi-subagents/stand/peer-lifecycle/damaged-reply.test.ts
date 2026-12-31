// 20261230-01-fs-rules-peers: the reply file of a question is damaged. The question waits,
// cannot be cancelled, and at its expiry A gets one event that names the file.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import { test } from 'node:test'
import {
  checkReplyEvent, createSession, guard, jsonLines, observe, rpcOf, waitFor, webBoot
} from '../lib/stand.ts'
import { mark, waitForHold } from '../lib/runs.ts'
import { channelFile, peerReplies, requestIdOf } from '../lib/peer.ts'
import { pendingOf } from './helpers.ts'

// The shortest life of a question that peerAsk takes.
const QUESTION_TTL_MS = 60_000
// A limit, not a wait: the expiry comes at the end of that life.
const EXPIRY_LIMIT_MS = 120_000
// The asker looks for replies every 250 ms.
const SECOND_EVENT_WINDOW_MS = 3000

void test('a question with a damaged reply expires and names the file', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    const A = await createSession(s)
    const B = await createSession(s)
    // B holds its answer, so the only reply is the damaged one.
    mark(s, 'hold-peer')
    const requestId = requestIdOf(await rpcOf(s, A.id, 'peerAsk', {
      to: B.id,
      reason: 'need_decision',
      message: `STAND_DAMAGED ${randomUUID()}`,
      ttlMs: QUESTION_TTL_MS
    }))
    await waitForHold(s, 'peer')
    const replyFile = channelFile(s, B.id, 'replies', requestId)
    fs.writeFileSync(replyFile, '{')
    const named = (): number => s.logText().split('\n')
      .filter((line) => line.includes(replyFile) && line.includes('damaged: not JSON')).length
    await waitFor('the damaged file in the log', () => named() > 0)
    const pending = await pendingOf(s, A.id)
    assert.deepEqual(pending.map((item) => item.requestId), [requestId], 'the question waits')
    const expiresAt = Number(pending[0]?.expiresAt)
    const cancelled = await rpcOf(s, A.id, 'peerCancel', { requestId })
    assert.equal(cancelled.success, false)
    assert.equal(cancelled.error?.code, 'execution_failed', JSON.stringify(cancelled))
    assert.ok(String(cancelled.error?.message).includes(replyFile), 'the refusal names the file')
    assert.deepEqual(peerReplies(s, A.id), [], 'no event before the expiry')
    await waitFor('the expiry in A', () => peerReplies(s, A.id)[0], EXPIRY_LIMIT_MS)
    await observe(SECOND_EVENT_WINDOW_MS)
    const events = peerReplies(s, A.id)
    assert.equal(events.length, 1, `exactly one peer-reply in A: ${JSON.stringify(events)}`)
    const logged = jsonLines(s.peerLog).find((record) =>
      record.sessionId === A.id && record.channel === 'subagent:peer-reply')
    assert.ok(Number(logged?.at) >= expiresAt, 'the event comes no earlier than the expiry')
    checkReplyEvent(events[0], {
      requestId,
      to: B.id,
      reason: 'need_decision',
      status: 'expired',
      message: `The request expired; its reply file is damaged: ${replyFile}`
    })
    assert.deepEqual(await pendingOf(s, A.id), [], 'nothing is pending in A')
    assert.ok(!fs.existsSync(channelFile(s, A.id, 'outbox', requestId)), 'the journal record is removed')
    assert.ok(fs.existsSync(replyFile), 'the damaged file stays')
    // Both the asker and the receiver read the file, each in a runtime of its own.
    assert.ok(named() <= 2, `the damage is named once by a runtime, not on every poll: ${named()}`)
  })
})
