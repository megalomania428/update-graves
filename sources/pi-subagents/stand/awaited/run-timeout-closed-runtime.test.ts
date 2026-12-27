// 20261218-01-web-awaited-children, scenario 6: the run timeout fires while the runtime
// of the parent is closed.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guard, waitFor } from '../lib/stand.ts'
import { childrenOf, launch, ledgerOf, release, waitForHold } from '../lib/runs.ts'
import { awaitedBoot } from './helpers.ts'

// The run timeout of the launch, named in the reason in the ledger.
const RUN_TIMEOUT_MS = 3000

void test('the run timeout fires while the runtime of the parent is closed', async () => {
  const s = await awaitedBoot()
  await guard(s, async () => {
    await s.send(launch({ agent: 'web-open', task: 'HOLD#s6 hold the child', timeoutMs: RUN_TIMEOUT_MS }))
    await waitForHold(s, 's6')
    const childId = String((await waitFor('the child under the parent', async () => (await childrenOf(s))[0])).id)
    assert.equal((await s.web('POST', `/api/sessions/${s.parentId}/stop`, { cwd: s.work })).status, 200)
    await waitFor('the limit to close the request with the timeout reason', () =>
      ledgerOf(s, childId).lastTurn?.error === 'Subagent timed out after 3000ms.', 60_000)
    release(s, 's6')
  })
})
