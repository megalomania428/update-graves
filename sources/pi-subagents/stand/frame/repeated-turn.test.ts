// The frame itself: a second turn of a session that has answered before ends with its
// own answer, not with the answer of the first turn.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  answerCount, guard, newSession, plainTurn, sessionStatus, webBoot
} from '../lib/stand.ts'

void test('a repeated turn of a pi-web session waits for its own answer', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    const A = await newSession(s, 'PLAINTEXT the first turn of A')
    await plainTurn(s, A.id, A.file, 'PLAINTEXT the second turn of A')
    assert.equal(answerCount(A.file), 2, 'the answer of the second turn is in the file')
    assert.equal((await sessionStatus(s, A.id)).isStreaming, false, 'the session is idle')
  })
})
