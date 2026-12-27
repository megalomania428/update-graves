// 20261225-02-peer-model-questions, scenario 5b: peerAsk from an in-memory session
// (pi --no-session) gives no_active_session and queues nothing.
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { test } from 'node:test'
import { observe, stopTmux, tmuxPi, tmuxShared } from '../lib/stand.ts'

// A request file would be written right after the refused reply if the refusal leaked.
const REQUEST_FILE_WINDOW_MS = 1500

void test('peerAsk from a session without a file is refused', async () => {
  const shared = tmuxShared()
  try {
    const B = await tmuxPi('b', shared)
    const A = await tmuxPi('a', shared, ['--no-session'])
    const dir = path.join(shared.tempRoot, 'supervisor-channels', `peer-${B.id}`, 'requests')
    const list = (): string[] => fs.existsSync(dir) ? fs.readdirSync(dir) : []
    const before = list()
    const reply = await A.rpc('peerAsk', { to: B.id, reason: 'need_decision', message: 'x' })
    await observe(REQUEST_FILE_WINDOW_MS)
    const after = list()
    const note = await A.rpc('peerMessage', { to: B.id, message: 'x' })
    console.log(`peerMessage from the in-memory A, for reference: ${JSON.stringify(note)}`)
    assert.equal(reply.success, false)
    assert.equal(reply.error?.code, 'no_active_session')
    assert.deepEqual(before, after)
    assert.deepEqual(after, [])
    assert.deepEqual(B.events('subagent:peer-request'), [])
  } finally {
    stopTmux()
  }
})
