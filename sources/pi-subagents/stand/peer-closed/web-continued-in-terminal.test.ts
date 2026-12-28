// 20261225-04-peer-closed-wake, scenario 5: a session of pi-web continued in a terminal Pi
// loses its address, so the daemon does not open it and the terminal takes the question.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  addressFiles, guard, newSession, peerCards, rpcOf, terminalPi, waitFor, webBoot
} from '../lib/stand.ts'
import { stopRuntime } from '../lib/runs.ts'
import { requestIdOf } from '../lib/peer.ts'
import { askOf, repliedOnce } from './helpers.ts'

void test('a pi-web session continued in a terminal takes its questions there', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    const A = await newSession(s, 'PLAINTEXT a turn of A')
    const B = await newSession(s, 'PLAINTEXT a turn of B')
    assert.equal(addressFiles(s, A.id).length, 1, 'one address file of A after its turn in pi-web')
    await stopRuntime(s, A.id)
    const activeAfterStop = await s.active()
    const T = await terminalPi(s, { session: A.file })
    // A live terminal Pi keeps the scenario process up to its time limit after a failure.
    try {
      assert.equal(T.id, A.id, 'the terminal continues A')
      await waitFor('the address files of A to go', () => addressFiles(s, A.id).length === 0, 30_000)
      const asked = await rpcOf(s, B.id, 'peerAsk', askOf(A.id, 'S5'))
      const requestId = requestIdOf(asked)
      await repliedOnce(s, B.id, requestId, A.id, 'B')
      assert.equal(await s.active(), activeAfterStop, 'the daemon did not open A')
      assert.equal(peerCards(A.file, requestId).length, 1, 'one card of the question in the file of A')
      assert.deepEqual(addressFiles(s, A.id), [], 'still no address file of A')
    } finally {
      await T.stop()
    }
  })
})
