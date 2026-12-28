import assert from 'node:assert/strict'
import {
  filesUnder, observe, providerCalls, rpcLines, rpcOf, type Loose, type WebStand
} from '../lib/stand.ts'
import { sessionsOf } from '../lib/runs.ts'

// The refusal comes before anything is made; what an open would make exists before its
// reply. The window of the original scenarios is kept for a late trace.
const AFTER_REFUSAL_WINDOW_MS = 1500

// The message of a refusal; another type must not turn into text.
export function errorMessage (reply: Loose): string {
  const message: unknown = reply.error?.message
  assert.ok(typeof message === 'string', `the refusal has a message: ${JSON.stringify(reply)}`)
  return message
}

// A child of pi-web, idle and with its parent idle, refuses peerOpen without traces.
export async function childRefusesPeerOpen (s: WebStand, childId: string): Promise<void> {
  const ids = async (): Promise<string[]> => (await sessionsOf(s)).map((session) => String(session.id)).sort()
  const idsBefore = await ids()
  const filesBefore = filesUnder(s.sessionsDir)
  const callsBefore = providerCalls(s)
  const reply = await rpcOf(s, childId, 'peerOpen', { message: '/rpc peerOpener' })
  assert.equal(reply.success, false)
  assert.ok(errorMessage(reply).includes('not available from a PI WEB hosted child'), JSON.stringify(reply))
  await observe(AFTER_REFUSAL_WINDOW_MS)
  assert.deepEqual(await ids(), idsBefore, 'no new sessions')
  assert.deepEqual(filesUnder(s.sessionsDir), filesBefore, 'no new session files')
  assert.equal(providerCalls(s), callsBefore, 'the command made no provider calls')
  assert.equal(rpcLines(s, s.parentId, 'peerOpen').length, 0, 'the parent was not asked')
}
