// 20261224-01-peer-open, scenario 7: a child of the native spawn_subsession refuses
// peerOpen without traces, its top-level parent still opens a peer.
// cspell:ignore SPAWNSUB subsession
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  filesUnder, guard, jsonLines, rpc, rpcLines, sessionStatus, waitFor, webBoot
} from '../lib/stand.ts'
import { answersOf, answerText, childrenOf, notices, parentAnswers, parentIdle } from '../lib/runs.ts'
import { childRefusesPeerOpen } from './helpers.ts'

void test('a child of spawn_subsession refuses peerOpen', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    await s.send('SPAWNSUB please')
    const childId: unknown = (await waitFor('the spawned child', async () => (await childrenOf(s))[0])).id
    assert.ok(typeof childId === 'string' && childId !== '', 'the child has an id')
    await waitFor('the answer of the child', () => answersOf(s, 'worker').find((line) =>
      String(line.lastUser).includes('Do the spawn task')))
    await waitFor('PARENT_SPAWNED', () => parentAnswers(s, 'PARENT_SPAWNED').find((line) =>
      answerText(line).startsWith('PARENT_SPAWNED')))
    await waitFor('PARENT_NOTIFIED', () => notices(s)[0])
    await parentIdle(s)
    await waitFor('the child to be idle', async () => (await sessionStatus(s, childId)).isStreaming === false)
    const childFile = filesUnder(s.sessionsDir).find((file) => file.endsWith(`_${childId}.jsonl`))
    assert.ok(childFile !== undefined, 'the child file is on disk')
    const lines = jsonLines(childFile)
    const marker = lines.find((line) => line.type === 'custom' && line.customType === 'pi-web.subsession.spawned')
    assert.equal(marker?.data?.spawnedSessionId, childId, 'the child carries its own spawn marker')
    assert.ok(lines[0].parentSession, 'the child header names its parent')
    await childRefusesPeerOpen(s, childId)
    const control = await rpc(s, 'peerOpen', { message: '/rpc peerOpener' })
    assert.equal(control.success, true, JSON.stringify(control))
    assert.equal(rpcLines(s, s.parentId, 'peerOpen').length, 1, 'the control reply is recorded under the parent')
  })
})
