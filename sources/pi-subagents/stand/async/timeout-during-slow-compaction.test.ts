// 20261215-01-web-async-children, scenario 12: the run timeout ends while the request
// waits for a slow compaction to decide.
// cspell:ignore READAFTER
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  guard, jsonLines, observe, sessionStatus, waitFor, webBoot, type Entry
} from '../lib/stand.ts'
import {
  answersOf, childrenOf, launch, ledgerOf, mark, notices, parentIdle, release, waitForHold
} from '../lib/runs.ts'
import { fixtureProfile, reportsOf } from './helpers.ts'

// The run timeout of the launch, named in the reason of the report; the compaction holds
// until that report is written, so the limit always ends first.
const RUN_TIMEOUT_MS = 1500
// A continuation turn that wrongly ran would ask the model and call its tool within
// moments after the continuation message; the window of the original scenario is kept.
const CONTINUATION_WINDOW_MS = 4000
const TIMEOUT_REASON = /web-open failed – Subagent timed out after 1500ms\./

const isToolEntry = (entry: Entry): boolean => entry.type === 'message' &&
  (entry.message?.role === 'toolResult' ||
    (entry.message?.role === 'assistant' && JSON.stringify(entry.message.content).includes('toolCall')))

void test('a run timeout during a slow compaction runs no continuation turn', async () => {
  const s = await webBoot(fixtureProfile())
  await guard(s, async () => {
    mark(s, 'hold-compact')
    await s.send(launch({
      agent: 'web-open',
      task: 'COMPACT#sc READAFTER asynchronous task with a slow compaction',
      timeoutMs: RUN_TIMEOUT_MS
    }))
    await waitForHold(s, 'compact')
    const child = await waitFor('the child under the parent', async () => (await childrenOf(s))[0])
    assert.ok(child, 'the child is listed under the parent')
    const childFile = String(child.path)
    await waitFor('the timeout report of the child', () => reportsOf(childFile).some((entry) =>
      TIMEOUT_REASON.exec(String(entry.data?.text)) !== null))
    release(s, 'compact')
    const answer = await waitFor('the parent to be woken by the timed out child', () => notices(s)[0])
    const text = String(answer.content[0].text)
    assert.match(text, TIMEOUT_REASON)
    assert.match(text, /--- SUBSESSION REPORT:/)
    const compacted = await waitFor('the compaction of the child to end', () =>
      jsonLines(childFile).some((entry) => entry.type === 'compaction'))
    assert.ok(compacted)
    await waitFor('the continuation message after the compaction, with the child idle', async () =>
      jsonLines(childFile).some((entry) => entry.type === 'custom_message' &&
        entry.customType === 'compact-fixture') &&
      (await sessionStatus(s, String(child.id))).isStreaming === false)
    await observe(CONTINUATION_WINDOW_MS)
    const workerLines = answersOf(s, 'worker')
    assert.ok(workerLines.some((line) => String(line.lastUser).includes('COMPACT#sc')),
      'the child asked the model for the compaction first')
    assert.deepEqual(workerLines.filter((line) => String(line.lastUser).includes('Compaction continuation'))
      .map((line) => line.lastUser), [], 'the continuation turn made no model request')
    const entries = jsonLines(childFile)
    const compaction = entries.findIndex((entry) => entry.type === 'compaction')
    const continuation = entries.findIndex((entry) => entry.type === 'custom_message' &&
      entry.customType === 'compact-fixture')
    assert.ok(continuation > compaction, 'the continuation message was appended after the compaction')
    assert.ok(!entries.slice(continuation + 1).some(isToolEntry), 'no tool ran after the continuation message')
    assert.match(String(reportsOf(childFile).at(-1)?.data?.text), TIMEOUT_REASON,
      'the timeout report is the last report')
    const ledger = ledgerOf(s, String(child.id))
    assert.equal(ledger.lastTurn.outcome, 'failed')
    assert.equal(ledger.lastTurn.error, 'Subagent timed out after 1500ms.')
    assert.equal(notices(s).length, 1, 'exactly one notice')
    // A later request of the child is served as before.
    await parentIdle(s)
    await s.send(`CONTINUE#${String(child.id)} CONTINUED turn`)
    await waitFor('the new turn of the child', () => answersOf(s, 'worker').find((line) =>
      String(line.lastUser).includes('CONTINUED turn')))
  })
})
