// 20261221-01-web-resume, scenario 5: resume opens the closed session of a child again; a
// reopening that hangs ends with the run timeout and leaves the child unstopped.
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { test } from 'node:test'
import { guard, observe, waitFor, webBoot } from '../lib/stand.ts'
import {
  answersOf, answerText, doneLines, launch, ledgerOf, mark, release, stopRuntime, waitForHold
} from '../lib/runs.ts'
import { firstChild, policyEntries, quiet, reported } from './helpers.ts'

// The run timeout of the hanging resume, named in its reason: enough to reach the hold on
// a busy runner and under the 30 s the adapter gives a session to open.
const RUN_TIMEOUT_MS = 10_000
// The reopening goes on within moments of its release, and a task would follow at once; the
// window of the original scenario is kept.
const RELEASED_OPEN_WINDOW_MS = 3000

void test('resume reopens a closed child and survives a hung reopening', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    const child = await firstChild(s, 'first task')
    const id = String(child.id)
    await stopRuntime(s, id)
    const done = await reported(s, { action: 'resume', id, message: 'after reopen', async: false })
    assert.match(answerText(done), /WORKER_DONE for Task: after reopen/)
    assert.equal(policyEntries(String(child.path)).length, 2)
    await quiet(s)
    await stopRuntime(s, id)
    mark(s, 'hold-start')
    const runBefore = ledgerOf(s, id).runId
    const reportsBefore = doneLines(s).length
    await s.send(launch({
      action: 'resume', id, message: 'never starts', async: false, timeoutMs: RUN_TIMEOUT_MS
    }))
    await waitForHold(s, 'start')
    const timedOut = await waitFor('the timeout', () => doneLines(s)[reportsBefore])
    assert.match(answerText(timedOut), /Subagent timed out after 10000ms\./)
    fs.unlinkSync(`${s.audit}.hold-start`)
    release(s, 'start')
    await observe(RELEASED_OPEN_WINDOW_MS)
    assert.ok(!answersOf(s, 'worker').some((line) => String(line.lastUser).includes('never starts')),
      'the child never started the task')
    const ledger = ledgerOf(s, id)
    assert.equal(ledger.runId, runBefore, 'the ledger did not move to the failed run')
    assert.ok(!JSON.stringify(ledger).includes('"stopped"'), 'the child was not stopped')
  })
})
