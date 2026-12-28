// 20261224-01-peer-open, scenario 4: a terminal Pi refuses peerOpen without traces, and
// ping declares the capability.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { filesUnder, guard, rpc, terminalBoot } from '../lib/stand.ts'
import { errorMessage } from './helpers.ts'

void test('a terminal Pi refuses peerOpen and declares it in ping', async () => {
  const s = await terminalBoot()
  await guard(s, async () => {
    const before = filesUnder(s.sessionsDir)
    const reply = await rpc(s, 'peerOpen', { message: '/rpc peerOpener' })
    assert.equal(reply.success, false)
    assert.ok(errorMessage(reply).includes('works only inside PI WEB'), JSON.stringify(reply))
    assert.deepEqual(filesUnder(s.sessionsDir), before, 'no files in the session directory of the terminal Pi')
    const ping = await rpc(s, 'ping')
    assert.equal(ping.success, true)
    assert.deepEqual(ping.data.capabilities.peerOpen, { version: 1 })
  })
})
