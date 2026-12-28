// 20261224-01-peer-open, scenario 3: a relative cwd that leads outside the registered
// workspaces is refused without traces.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { filesUnder, guard, providerCalls, rpc, webBoot } from '../lib/stand.ts'
import { errorMessage } from './helpers.ts'

void test('peerOpen refuses a cwd outside the registered projects', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    const before = filesUnder(s.sessionsDir)
    const reply = await rpc(s, 'peerOpen', { message: '/rpc peerOpener', cwd: '../outside' })
    assert.equal(reply.success, false)
    const message = errorMessage(reply)
    assert.ok(message.includes(`${s.outside} is not a workspace of a registered PI WEB project`), message)
    assert.deepEqual(filesUnder(s.sessionsDir), before, 'no files in the session directories')
    assert.deepEqual(filesUnder(s.sessionsDir).filter((file) => file.includes('outside')), [])
    assert.equal(providerCalls(s), 0, 'the provider was not called')
  })
})
