// 20261221-01-web-resume, scenario 2: Stop of the parent during a waiting resume aborts the
// turn of the child and does not wake the parent.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guard, observe, sessionStatus, waitFor, webBoot } from '../lib/stand.ts'
import {
  completionsOf, launch, ledgerOf, notices, parentCalls, release, waitForHold
} from '../lib/runs.ts'
import { firstChild } from './helpers.ts'

// A wake of the parent would follow the completion record at once; the windows of the
// original scenario before and after the release are kept.
const ABORTED_TURN_WINDOW_MS = 3000
const RELEASED_TURN_WINDOW_MS = 1500

void test('Stop during a waiting resume aborts the child without a parent turn', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    const id = String((await firstChild(s, 'first task', true)).id)
    const noticesBefore = notices(s).length
    const recordsBefore = completionsOf(s.parentFile, id).length
    await s.send(launch({ action: 'resume', id, message: 'HOLD#r2 second task', async: false }))
    await waitForHold(s, 'r2')
    assert.equal((await sessionStatus(s, id)).isStreaming, true, 'the child works')
    const callsBefore = parentCalls(s)
    assert.equal((await s.web('POST', `/api/sessions/${s.parentId}/abort`, { cwd: s.work })).status, 200)
    await waitFor('the turn of the child to be aborted', () => ledgerOf(s, id).lastTurn?.outcome === 'aborted')
    await waitFor('the completion record of the resumed run', () =>
      completionsOf(s.parentFile, id).length > recordsBefore)
    await observe(ABORTED_TURN_WINDOW_MS)
    release(s, 'r2')
    await observe(RELEASED_TURN_WINDOW_MS)
    assert.equal(parentCalls(s), callsBefore, 'the parent got no new turn')
    assert.equal(notices(s).length, noticesBefore, 'the parent was not woken by a notice')
    assert.equal((await sessionStatus(s, id)).isStreaming, false, 'the child is idle')
  })
})
