import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { checkReplyEvent, observe, peerEventsOf, waitFor, type Dirs, type Entry } from '../lib/stand.ts'

// A second reply would come from a second open of the receiver or from a card shown
// again, both within seconds of the first reply.
export const SECOND_REPLY_WINDOW_MS = 3000

export function askOf (to: string, tag: string): Entry {
  return { to, reason: 'need_decision', message: `STAND_CLOSED_${tag} ${randomUUID()}` }
}

export function peerReplies (d: Dirs, askerId: string): Entry[] {
  return peerEventsOf(d, askerId, 'subagent:peer-reply')
}

export async function repliedOnce (
  d: Dirs,
  askerId: string,
  requestId: string,
  to: string,
  label: string
): Promise<void> {
  await waitFor(`the peer-reply in ${label}`, () => peerReplies(d, askerId)[0])
  await observe(SECOND_REPLY_WINDOW_MS)
  const events = peerReplies(d, askerId)
  assert.equal(events.length, 1, `exactly one peer-reply in ${label}: ${JSON.stringify(events)}`)
  checkReplyEvent(events[0], {
    requestId,
    to,
    reason: 'need_decision',
    status: 'replied',
    message: 'STAND_DECISION_YES'
  })
}
