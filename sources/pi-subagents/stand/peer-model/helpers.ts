// cspell:ignore BUSYSLEEP
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  createSession, jsonLines, observe, peerCards, peerEventsOf, waitFor, type WebStand
} from '../lib/stand.ts'
import { bashStarted } from '../lib/runs.ts'
import { askDecision, liveCards, openLive, type Live, type Session } from '../lib/peer.ts'

// A card that did not wait for the turn would be appended with its event, and the socket
// shows it within moments; the window of the original scenarios is kept.
const BUSY_RECEIVER_WINDOW_MS = 1500

export interface BusyQuestion {
  A: Session
  B: Session
  C: Session
  live: Live
  question: string
  requestId: string
}

// A asks B while B runs bash that holds as `busy`; the question waits without a card.
export async function askBusyReceiver (s: WebStand, tag: string): Promise<BusyQuestion> {
  const A = await createSession(s)
  const B = await createSession(s)
  const C = await createSession(s)
  const live = await openLive(s, B.id)
  assert.equal((await s.prompt(B.id, 'BUSYSLEEP please')).status, 200)
  await waitFor('the bash call of B in its file', () => bashStarted(s, 'busy') &&
    jsonLines(B.file).some((entry) => entry.type === 'message' &&
      JSON.stringify(entry.message).includes('release-busy')))
  const question = `STAND_ASK_${tag} ${randomUUID()}`
  const requestId = await askDecision(s, A, B, question)
  await waitFor('the peer-request event of B', () =>
    peerEventsOf(s, B.id, 'subagent:peer-request').find((event) => event.requestId === requestId))
  await observe(BUSY_RECEIVER_WINDOW_MS)
  assert.equal(peerCards(B.file, requestId).length, 0, 'no card in the file of B while its tool runs')
  assert.equal(liveCards(live, requestId).length, 0, 'no live card of B while its tool runs')
  return { A, B, C, live, question, requestId }
}
