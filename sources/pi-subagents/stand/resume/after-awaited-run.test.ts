// 20261221-01-web-resume, scenario 3: after a waiting first launch an asynchronous resume
// wakes the parent with the report of the new run.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guard, waitFor, webBoot } from '../lib/stand.ts'
import { answerText, notices } from '../lib/runs.ts'
import { firstChild, ledgerRunId, reported } from './helpers.ts'

void test('an asynchronous resume after a waiting launch wakes the parent', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    const id = String((await firstChild(s, 'first task', true)).id)
    assert.equal(notices(s).length, 0, 'the waiting first launch gave no notice')
    const r1 = ledgerRunId(s, id)
    await reported(s, { action: 'resume', id, message: 'second task' })
    const text = answerText(await waitFor('the parent to wake with the report', () => notices(s)[0]))
    const r2 = ledgerRunId(s, id)
    assert.notEqual(r2, r1)
    assert.ok(text.includes(r2), 'the notice names the new run')
    assert.match(text, /WORKER_DONE for Task: second task/, 'the notice carries the report of the new run')
  })
})
