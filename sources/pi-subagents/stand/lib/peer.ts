// What the scenarios of messages and questions between top-level sessions share: the
// question itself, its files in the channel of the receiver, its card in the live events
// and the history of pi-web, and the replies the asker gets.
import assert from 'node:assert/strict'
import * as path from 'node:path'
import {
  jsonLines, peerCards, peerEventsOf, rpcOf, waitFor, type Dirs, type Entry, type Loose,
  type WebStand
} from './stand.ts'
import { daemonRequests } from './runs.ts'

export interface Session {
  id: string
  file: string
}

// How long a question of a session waits for its reply unless the asker names a time.
export const WEEK_MS = 7 * 24 * 60 * 60 * 1000

// The first line of a session file is its header.
export function hasHeaderOf (file: string, id: string): boolean {
  return jsonLines(file)[0]?.id === id
}

// Asks for a decision and returns the id of the request.
export async function askDecision (
  s: WebStand, from: Session, to: Session, message: string
): Promise<string> {
  const reply = await rpcOf(s, from.id, 'peerAsk', { to: to.id, reason: 'need_decision', message })
  return requestIdOf(reply)
}

// The id of the question a successful peerAsk names; another type must not turn into text.
export function requestIdOf (reply: Loose): string {
  assert.equal(reply.success, true, `peerAsk succeeds: ${JSON.stringify(reply)}`)
  const requestId: unknown = reply.data?.requestId
  assert.ok(typeof requestId === 'string' && requestId !== '', 'peerAsk answers a requestId')
  return requestId
}

// The cards of a question by their details, not by its id anywhere in the entry.
export function requestCards (file: string, requestId: string): Entry[] {
  return peerCards(file).filter((entry) => entry.details?.requestId === requestId)
}

export function channelDir (
  d: Dirs, owner: string, kind: 'requests' | 'replies' | 'outbox'
): string {
  return path.join(d.tempRoot, 'supervisor-channels', `peer-${owner}`, kind)
}

// Requests and replies lie in the channel of the receiver, the journal of sent requests
// in the outbox of the sender.
export function channelFile (
  d: Dirs, owner: string, kind: 'requests' | 'replies' | 'outbox', requestId: string
): string {
  return path.join(channelDir(d, owner, kind), `${requestId}.json`)
}

export function peerReplies (d: Dirs, askerId: string): Entry[] {
  return peerEventsOf(d, askerId, 'subagent:peer-reply')
}

export interface Live {
  events: Entry[]
  close: () => void
}

// The live events of a session as the browser reads them. The socket of the browser opens
// before the web process has subscribed at the session daemon, so this waits for the
// request of that subscription in the log of the daemon.
export async function openLive (s: WebStand, id: string): Promise<Live> {
  const route = `/sessions/${encodeURIComponent(id)}/events`
  const subscriptions = (): number => daemonRequests(s).filter((entry) =>
    String(entry.req?.url ?? '').startsWith(`${route}?`)).length
  const before = subscriptions()
  const events: Entry[] = []
  const query = `cwd=${encodeURIComponent(s.work)}`
  const socket = new globalThis.WebSocket(`ws://127.0.0.1:${s.port}/api/machines/local${route}?${query}`) // DevSkim: ignore DS162092,DS137138
  // Text of the daemon can arrive as binary data; a Blob would be read out of order.
  socket.binaryType = 'arraybuffer'
  socket.onmessage = ({ data }) => {
    events.push(JSON.parse(typeof data === 'string' ? data : Buffer.from(data).toString('utf8')))
  }
  await waitFor(`the live events of ${id}`, () => {
    assert.ok(socket.readyState <= socket.OPEN, `the event socket of ${id} is closed`)
    return socket.readyState === socket.OPEN && subscriptions() > before
  })
  return { events, close: () => socket.close() }
}

function isCard (message: unknown, requestId: string): boolean {
  const text = JSON.stringify(message)
  return text.includes(requestId) && text.includes('Sender session:')
}

export function liveCards (live: Live, requestId: string): Entry[] {
  return live.events.filter((event) =>
    (event.type === 'message.append' || event.type === 'message.end') && isCard(event.message, requestId))
}

export async function waitForLiveCard (live: Live, requestId: string): Promise<void> {
  await waitFor('the live card of the question', () => liveCards(live, requestId).length >= 1)
    .catch((error) => {
      console.log('LIVE EVENTS:', JSON.stringify(live.events).slice(0, 4000))
      throw error
    })
}

export async function historyOf (s: WebStand, id: string): Promise<Entry[]> {
  const page = await s.web('GET', `/api/sessions/${id}/messages?cwd=${encodeURIComponent(s.work)}`)
  assert.equal(page.status, 200, `history read: ${JSON.stringify(page.body).slice(0, 300)}`)
  return page.body.messages ?? page.body
}

export async function historyCards (s: WebStand, id: string, requestId: string): Promise<Entry[]> {
  return (await historyOf(s, id)).filter((message) => isCard(message, requestId))
}

// A reload of the page: a new client connection and the history from the server.
export async function reloadedCards (s: WebStand, id: string, requestId: string): Promise<Entry[]> {
  const live = await openLive(s, id)
  try {
    return await historyCards(s, id, requestId)
  } finally {
    live.close()
  }
}
