// 20261218-01-web-awaited-children, scenario 6: the run timeout fires while the runtime
// of the parent is closed.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guard, waitFor } from '../lib/stand.ts'
import { childrenOf, launch, ledgerOf, release, stopRuntime, waitForHold } from '../lib/runs.ts'
import { awaitedBoot } from './helpers.ts'

// The run timeout of the launch, named in the reason in the ledger; it leaves time to
// close the parent first.
const RUN_TIMEOUT_MS = 10_000

void test('the run timeout fires while the runtime of the parent is closed', async () => {
  const s = await awaitedBoot()
  await guard(s, async () => {
    const launchedAt = Date.now()
    await s.send(launch({ agent: 'web-open', task: 'HOLD#s6 hold the child', timeoutMs: RUN_TIMEOUT_MS }))
    await waitForHold(s, 's6')
    const childId = String((await waitFor('the child under the parent', async () => (await childrenOf(s))[0])).id)
    await stopRuntime(s)
    // The limit starts after launchedAt, and its record in the ledger may lag behind it.
    const closedAfter = Date.now() - launchedAt
    assert.ok(closedAfter < RUN_TIMEOUT_MS, `the parent closed before the limit: ${closedAfter} ms after the launch`)
    await waitFor('the limit to close the request with the timeout reason', () =>
      ledgerOf(s, childId).lastTurn?.error === 'Subagent timed out after 10000ms.', 60_000)
    release(s, 's6')
  })
})
