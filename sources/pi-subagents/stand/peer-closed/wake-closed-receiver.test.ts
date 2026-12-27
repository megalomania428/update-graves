// 20261225-04-peer-closed-wake, scenario 1: the question of B opens the closed A of the
// same pi-web daemon.
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { test } from 'node:test'
import {
  addressFiles, guard, newSession, peerCards, peerEventsOf, readAddress, rpcOf, sameFile,
  waitFor, webBoot
} from '../lib/stand.ts'
import { askOf, repliedOnce } from './helpers.ts'

void test('a question opens the closed receiver of the same daemon', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    const A = await newSession(s, 'PLAINTEXT a turn of A')
    const B = await newSession(s, 'PLAINTEXT a turn of B')
    const names = addressFiles(s, A.id)
    assert.equal(names.length, 1, `one address file of A: ${JSON.stringify(names)}`)
    const address = readAddress(s, A.id, names[0])
    assert.deepEqual(Object.keys(address).sort(), ['cwd', 'dataDir', 'sessionFile', 'sessionId'])
    assert.equal(address.sessionId, A.id)
    assert.equal(fs.realpathSync(address.cwd), s.work)
    assert.ok(sameFile(address.sessionFile, A.file), `sessionFile ${String(address.sessionFile)} is ${A.file}`)
    assert.equal(path.resolve(address.dataDir), path.resolve(s.dataDir))
    const activeBefore = await s.active()
    const stopped = await s.web('POST', `/api/sessions/${A.id}/stop`, { cwd: s.work })
    assert.ok(stopped.status >= 200 && stopped.status < 300, 'the runtime of A is stopped')
    await waitFor('the runtime of A is gone', async () => (await s.active()) === activeBefore - 1, 30_000)
    const asked = await rpcOf(s, B.id, 'peerAsk', askOf(A.id, 'S1'))
    assert.equal(asked.success, true, JSON.stringify(asked))
    const requestId = String(asked.data.requestId)
    await repliedOnce(s, B.id, requestId, A.id, 'B')
    assert.equal(await s.active(), activeBefore, 'the daemon opened A again')
    assert.equal(peerCards(A.file, requestId).length, 1, 'one card of the question in the file of A')
    assert.equal(peerEventsOf(s, A.id, 'subagent:peer-request').length, 1, 'A got one peer-request event')
    assert.equal(addressFiles(s, A.id).length, 1, 'one address file of A after the open')
  })
})
