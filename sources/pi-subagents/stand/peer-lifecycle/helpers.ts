import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createSession, rpcOf, type Entry, type WebStand } from '../lib/stand.ts'
import { mark, waitForHold } from '../lib/runs.ts'
import {
  askDecision, openLive, waitForLiveCard, type Live, type Session
} from '../lib/peer.ts'

export interface HeldQuestion {
  A: Session
  B: Session
  live: Live
  requestId: string
}

// A asks B; the card of B is shown and the model call that answers it holds as `peer`.
export async function askAndHold (s: WebStand, tag: string): Promise<HeldQuestion> {
  const A = await createSession(s)
  const B = await createSession(s)
  mark(s, 'hold-peer')
  const live = await openLive(s, B.id)
  const requestId = await askDecision(s, A, B, `STAND_CANCEL_${tag} ${randomUUID()}`)
  await waitForLiveCard(live, requestId)
  await waitForHold(s, 'peer')
  return { A, B, live, requestId }
}

export async function pendingOf (s: WebStand, id: string): Promise<Entry[]> {
  const reply = await rpcOf(s, id, 'peerPending', {})
  assert.equal(reply.success, true, JSON.stringify(reply))
  return reply.data.requests
}
