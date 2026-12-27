// 20261225-04-peer-closed-wake, scenario 4: between two terminal Pi, a question waits
// until the receiver starts again on its file.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  hasAssistant, jsonLines, makeDirs, observe, peerCards, terminalPi, waitFor, type TerminalPi
} from '../lib/stand.ts'
import { askOf, peerReplies, repliedOnce } from './helpers.ts'

// Nothing can answer while A is closed; a reply would mean the question reached
// something else, which happens within seconds.
const CLOSED_RECEIVER_WINDOW_MS = 5000

void test('a question waits for the start of the terminal receiver on its file', async () => {
  const d = makeDirs({ terminal: true })
  const started: TerminalPi[] = []
  try {
    const A = await terminalPi(d)
    started.push(A)
    await A.send('PLAINTEXT a turn of A')
    await waitFor('the file of the terminal A', () => hasAssistant(A.file))
    await A.stop()
    const B = await terminalPi(d)
    started.push(B)
    const asked = await B.rpc('peerAsk', askOf(A.id, 'S4'))
    assert.equal(asked.success, true, JSON.stringify(asked))
    const requestId = String(asked.data.requestId)
    await observe(CLOSED_RECEIVER_WINDOW_MS)
    assert.deepEqual(peerReplies(d, B.id), [], 'no peer-reply while A is closed')
    const again = await terminalPi(d, { session: A.file })
    started.push(again)
    assert.equal(again.id, A.id, 'the terminal A runs again on the same session')
    await repliedOnce(d, B.id, requestId, A.id, 'B')
    assert.equal(peerCards(A.file, requestId).length, 1, 'one card of the question in the file of A')
  } catch (error) {
    console.log('PEER EVENTS:', JSON.stringify(jsonLines(d.peerLog)).slice(0, 3000))
    console.log('RPC LOG:', JSON.stringify(jsonLines(d.rpcFile)).slice(0, 3000))
    throw error
  } finally {
    for (const t of started.reverse()) await t.stop()
  }
})
