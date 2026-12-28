// 20261221-01-web-resume, scenario 1: resume of a finished child continues its session and
// file under a new run id, which the receipt, the notice and the label name.
// cspell:ignore LISTSUBS subsessions
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { guard, waitFor, webBoot, type WebStand } from '../lib/stand.ts'
import {
  answersOf, answerText, ledgerOf, notices, parentAnswers, sessionsOf
} from '../lib/runs.ts'
import {
  firstChild, labelsOf, ledgerRunId, policyEntries, quiet, reported, runIdIn
} from './helpers.ts'

async function sessionIds (s: WebStand): Promise<string[]> {
  return (await sessionsOf(s)).map((session) => String(session.id)).sort()
}

// Only the session files themselves: every run adds a transcript in a subdirectory.
function sessionFiles (s: WebStand): string[] {
  return fs.readdirSync(s.sessionsDir).filter((name) => name.endsWith('.jsonl')).sort()
}

void test('an asynchronous resume continues the child under a new run id', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    const child = await firstChild(s, 'first task')
    const id = String(child.id)
    const r1 = ledgerRunId(s, id)
    const idsBefore = await sessionIds(s)
    const filesBefore = sessionFiles(s)
    assert.equal(policyEntries(String(child.path)).length, 1)
    const receipt = await reported(s, { action: 'resume', id, message: 'second task' })
    const notice = await waitFor('the notice of the second run', () => notices(s)[1])
    await quiet(s)
    const ledger = ledgerOf(s, id)
    const r2 = runIdIn(ledger, id)
    assert.notEqual(r2, r1, 'a new run id')
    assert.ok(ledger.runIds.includes(r1), `the ledger keeps the earlier run id: ${JSON.stringify(ledger.runIds)}`)
    assert.ok(answerText(notice).split('\n')[0].includes(r2), `the first line of the notice names ${r2}`)
    assert.ok(answerText(receipt).includes(r2), 'the receipt names the new run id')
    assert.deepEqual(await sessionIds(s), idsBefore, 'no new session')
    assert.deepEqual(sessionFiles(s), filesBefore, 'no new session file')
    assert.equal(policyEntries(String(child.path)).length, 2, 'the file of the child holds a second policy')
    assert.ok(answersOf(s, 'worker').some((line) => String(line.lastUser).includes('Task: second task')),
      'the child received the second task')
    const label: unknown = labelsOf(s, id).at(-1)?.data.label
    assert.ok(typeof label === 'string' && label.includes(r2), 'the last label names the new run id')
    await s.send('LISTSUBS')
    const listed = await waitFor('list_subsessions', () => parentAnswers(s, 'PARENT_LISTED')[0])
    assert.ok(answerText(listed).includes(r2), 'list_subsessions shows the label with the new run id')
  })
})
