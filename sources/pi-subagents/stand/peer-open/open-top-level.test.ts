// 20261224-01-peer-open, scenario 1: the parent opens a top-level peer whose first prompt
// is a command, without a model turn.
// cspell:ignore sessiond
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { test } from 'node:test'
import { guard, jsonLines, providerCalls, rpc, rpcLines, waitFor, webBoot } from '../lib/stand.ts'
import { sessionsOf } from '../lib/runs.ts'

void test('peerOpen opens a top-level peer', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    assert.ok(!fs.existsSync(s.parentFile), 'the parent file is not on disk before the opening')
    const reply = await rpc(s, 'peerOpen', { message: '/rpc peerOpener' })
    assert.equal(reply.success, true, JSON.stringify(reply))
    const { sessionId: peerId, sessionFile: peerFile, cwd } = reply.data
    assert.ok(typeof peerId === 'string' && peerId !== '', 'the reply names the peer')
    assert.ok(typeof peerFile === 'string' && peerFile !== '', 'the reply names the file of the peer')
    assert.equal(cwd, s.work)
    assert.notEqual(peerId, s.parentId)
    assert.ok(fs.existsSync(s.parentFile), 'the file of the opening session exists on disk')
    const [header, opener] = jsonLines(peerFile)
    assert.equal(header.type, 'session', 'the first line is the header')
    assert.equal(header.parentSession, undefined, 'the header has no parentSession')
    assert.equal(header.id, peerId)
    assert.equal(opener.type, 'custom')
    assert.equal(opener.customType, 'pi-subagents.peer-opener')
    assert.deepEqual(opener.data, {
      version: 1, sessionId: s.parentId, sessionFile: s.parentFile, peerSessionId: peerId
    })
    const line = await waitFor('the peerOpener reply in the peer', () =>
      rpcLines(s, peerId, 'peerOpener')[0])
    assert.equal(line.reply.success, true)
    assert.deepEqual(line.reply.data, { sessionId: s.parentId, sessionFile: s.parentFile })
    assert.equal(providerCalls(s), 0, 'the provider was not called')
    const listed = (await sessionsOf(s)).find((session) => session.id === peerId)
    assert.ok(listed !== undefined, 'the peer is listed')
    assert.equal(listed.parentSessionPath ?? '', '', 'the peer has no parent')
    const target = await s.sessiond('GET', `/sessions/target?cwd=${encodeURIComponent(s.work)}`)
    assert.equal(target.status, 200)
    assert.equal(target.body.registered, true)
  })
})
