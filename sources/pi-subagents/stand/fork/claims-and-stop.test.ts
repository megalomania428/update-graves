// 20261219-01-web-fork, scenario 5: the history of the fork holds claim records of an
// earlier waiting launch; Stop of the parent aborts only the child it waits for.
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { test } from 'node:test'
import { guard, observe, sessionStatus, waitFor } from '../lib/stand.ts'
import {
  childrenOf, completionsOf, doneLines, launch, ledgerOf, release, waitForHold
} from '../lib/runs.ts'
import { FACT, childFileOf, forkBoot, store } from './helpers.ts'

// An abort that reached the other child too would end its held turn within this window;
// the window of the original scenario is kept.
const OTHER_CHILD_ABORT_WINDOW_MS = 2500

void test('Stop of the parent aborts only the waiting fork child', async () => {
  const s = await forkBoot()
  await guard(s, async () => {
    await store(s, FACT)
    await s.send(launch({ async: false, agent: 'web-fork', task: 'RECALL first' }))
    await waitFor('the result of the first fork child', () => doneLines(s)[0])
    assert.ok(s.parentText().includes('pi-web.subsession.claim'),
      'the branch of the parent holds claim records of the first launch')
    const first = String((await childrenOf(s))[0].id)
    const afterFirst = doneLines(s).length
    await s.send(launch({ agent: 'web-open', task: 'HOLD#x5 other child' }))
    await waitForHold(s, 'x5')
    const known = new Set((await childrenOf(s)).map((session) => String(session.id)))
    const other = (await childrenOf(s)).find((session) => String(session.id) !== first)
    assert.ok(other, 'the other child exists')
    const otherId = String(other.id)
    await waitFor('the parent to finish its launch turn', async () => doneLines(s).length > afterFirst &&
      (await sessionStatus(s, s.parentId)).isStreaming === false)
    await s.send(launch({ async: false, agent: 'web-fork', task: 'HOLD#f5 RECALL second' }))
    await waitForHold(s, 'f5')
    const waiter = await waitFor('the waiting fork child under the parent', async () =>
      (await childrenOf(s)).find((session) => !known.has(String(session.id))))
    const waiterId = String(waiter.id)
    assert.ok(fs.readFileSync(childFileOf(s, waiterId), 'utf8').includes('pi-web.subsession.claim'),
      'the file of the fork child holds the claim records copied from the parent')
    assert.equal((await s.web('POST', `/api/sessions/${s.parentId}/abort`, { cwd: s.work })).status, 200)
    await waitFor('the turn of the waiting child to be aborted', () =>
      ledgerOf(s, waiterId).lastTurn?.outcome === 'aborted', 60_000)
    await observe(OTHER_CHILD_ABORT_WINDOW_MS)
    assert.equal((await sessionStatus(s, otherId)).isStreaming, true, 'the other child still works')
    assert.notEqual(ledgerOf(s, otherId).lastTurn?.outcome, 'aborted', 'the other child was not aborted')
    release(s, 'x5')
    release(s, 'f5')
    await waitFor('the other child to finish its turn', () =>
      ledgerOf(s, otherId).lastTurn?.outcome === 'completed', 60_000)
    await waitFor('the completion notice of the other child to reach the parent', () =>
      completionsOf(s.parentFile, otherId).length > 0, 60_000)
  })
})
