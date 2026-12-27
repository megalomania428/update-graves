// 20261225-04-peer-closed-wake, scenario 3: a closed session of a terminal Pi has no
// address, so the pi-web daemon does not open it for a question.
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { test } from 'node:test'
import {
  addressFiles, guard, hasAssistant, newSession, observe, peerCards, rpcOf, terminalPi,
  waitFor, webBoot
} from '../lib/stand.ts'
import { askOf, peerReplies } from './helpers.ts'

// An open by the daemon and the answer of A take a few seconds; ten leave room for a
// slow runner.
const TERMINAL_OPEN_WINDOW_MS = 10_000

void test('the daemon does not open a closed terminal session', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    const A = await terminalPi(s)
    // A live terminal Pi keeps the scenario process up to its time limit after a failure.
    try {
      await A.send('PLAINTEXT a turn of A')
      await waitFor('the file of the terminal A', () => hasAssistant(A.file))
      assert.ok(fs.realpathSync(path.dirname(A.file)).startsWith(fs.realpathSync(s.sessionsDir)),
        `the file of A ${A.file} lies in the session directories ${s.sessionsDir}`)
      assert.deepEqual(addressFiles(s, A.id), [], 'no address file of the terminal A')
    } finally {
      await A.stop()
    }
    const B = await newSession(s, 'PLAINTEXT a turn of B')
    const activeBefore = await s.active()
    const asked = await rpcOf(s, B.id, 'peerAsk', askOf(A.id, 'S3'))
    assert.equal(asked.success, true, JSON.stringify(asked))
    const requestId = String(asked.data.requestId)
    await observe(TERMINAL_OPEN_WINDOW_MS)
    assert.deepEqual(peerReplies(s, B.id), [], 'no peer-reply in B')
    const pending = await rpcOf(s, B.id, 'peerPending', {})
    assert.equal(pending.data.requests.filter((item: { requestId: string }) =>
      item.requestId === requestId).length, 1, `the question is pending: ${JSON.stringify(pending.data)}`)
    assert.equal(await s.active(), activeBefore, 'the daemon did not open A')
    assert.deepEqual(peerCards(A.file, requestId), [], 'no card in the file of A')
  })
})
