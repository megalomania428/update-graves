// 20261219-01-web-fork, scenario 6: Stop of the parent before the fork child accepted its
// task: the child never starts working. The session-holds extension of the stand holds
// the opening of the child session.
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { test } from 'node:test'
import { guard, observe, sessionStatus, waitFor } from '../lib/stand.ts'
import {
  answersOf, childrenOf, launch, ledgerDir, ledgerOf, mark, release, waitForHold
} from '../lib/runs.ts'
import { FACT, forkBoot, noForks, recoveryFiles, store } from './helpers.ts'

// After the cancellation a turn of the child would start within moments of the release
// of its opening.
const CHILD_START_WINDOW_MS = 2000

void test('Stop of the parent before the child accepted its task leaves the child without a turn', async () => {
  const s = await forkBoot()
  await guard(s, async () => {
    await store(s, FACT)
    mark(s, 'hold-start')
    await s.send(launch({ async: false, agent: 'web-fork', task: 'RECALL never' }))
    await waitForHold(s, 'start')
    assert.equal((await s.web('POST', `/api/sessions/${s.parentId}/abort`, { cwd: s.work })).status, 200)
    await waitFor('the parent to stop', async () => (await sessionStatus(s, s.parentId)).isStreaming === false)
    // The ledger of the child is written before its session opens.
    const ids = fs.readdirSync(ledgerDir(s)).filter((name) => name.endsWith('.json'))
      .map((name) => name.slice(0, -'.json'.length))
    assert.ok(ids.length > 0, 'the ledger of the held child exists')
    release(s, 'start')
    await waitFor('the launch to be cancelled before the child accepted its task', () =>
      ids.every((id) => ledgerOf(s, id).state === 'failed'))
    await observe(CHILD_START_WINDOW_MS)
    assert.ok(!answersOf(s, 'worker').some((line) => String(line.lastUser).includes('RECALL never')),
      'the child never started its turn')
    for (const child of await childrenOf(s)) {
      assert.notEqual(ledgerOf(s, String(child.id)).lastTurn?.outcome, 'completed')
    }
    noForks(s, '6')
    assert.deepEqual(recoveryFiles(s), [], 'no recovery of a never-started child')
  })
})
