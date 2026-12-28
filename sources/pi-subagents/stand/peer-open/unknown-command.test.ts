// 20261224-01-peer-open, scenario 2: an unknown first command is refused, the peer stays.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { filesUnder, guard, jsonLines, providerCalls, rpc, webBoot } from '../lib/stand.ts'
import { errorMessage } from './helpers.ts'

void test('peerOpen names the peer whose first command is unknown', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    const reply = await rpc(s, 'peerOpen', { message: '/no-such-command' })
    assert.equal(reply.success, false)
    const message = errorMessage(reply)
    assert.ok(message.includes('first prompt was not run'), message)
    assert.ok(message.includes('Unknown command'), message)
    const peerFile = /(\/\S+\.jsonl)/.exec(message)?.[1]
    assert.ok(peerFile !== undefined, `the error names the peer file: ${message}`)
    assert.ok(filesUnder(s.sessionsDir).includes(peerFile), 'the peer file stays')
    const peerId = String(jsonLines(peerFile)[0].id)
    assert.ok(message.includes(peerId), `the error names the peer id ${peerId}: ${message}`)
    assert.equal(providerCalls(s), 0, 'the provider was not called')
  })
})
