// 20261224-01-peer-open, scenario 6: a hosted child refuses peerOpen without traces.
import { test } from 'node:test'
import { guard, sessionStatus, waitFor, webBoot } from '../lib/stand.ts'
import { awaitEvent, parentIdle, spawnOwned, visibleRecords } from '../lib/runs.ts'
import { childRefusesPeerOpen } from './helpers.ts'

const RUN_END_LIMIT_MS = 120_000

void test('a hosted child refuses peerOpen', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    const child = await spawnOwned(s, 'first quick task')
    await awaitEvent(s, child.runId, RUN_END_LIMIT_MS)
    // pi-web records the end of the child on its own, before or after the event.
    await waitFor('the record of the child', async () => (await visibleRecords(s)).length >= 1)
    await waitFor('the child to be idle', async () => (await sessionStatus(s, child.ref)).isStreaming === false)
    await parentIdle(s)
    await childRefusesPeerOpen(s, child.ref)
  })
})
