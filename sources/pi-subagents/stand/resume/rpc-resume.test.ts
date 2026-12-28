// 20261221-01-web-resume, scenario 7: resume through the RPC of the event bus gives the
// same result as the tool.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guard, rpc, waitFor, webBoot } from '../lib/stand.ts'
import { answersOf, answerText, ledgerOf, notices } from '../lib/runs.ts'
import { firstChild, ledgerRunId, policyEntries, quiet, runIdIn } from './helpers.ts'

void test('the RPC resume continues the child like the tool', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    const child = await firstChild(s, 'first task')
    const id = String(child.id)
    const r1 = ledgerRunId(s, id)
    const noticesBefore = notices(s).length
    const reply = await rpc(s, 'resume', { id, message: 'second task by rpc' })
    assert.equal(reply.success, true, JSON.stringify(reply))
    await waitFor('the notice of the second run', () => notices(s)[noticesBefore])
    await quiet(s)
    const notice = notices(s).at(-1)
    assert.ok(notice !== undefined)
    const ledger = ledgerOf(s, id)
    const r2 = runIdIn(ledger, id)
    assert.notEqual(r2, r1)
    assert.ok(ledger.runIds.includes(r1), 'the ledger keeps the earlier run id')
    assert.ok(JSON.stringify(reply).includes(r2), 'the receipt names the new run id')
    assert.ok(answerText(notice).split('\n')[0].includes(r2), 'the first line of the notice names it')
    assert.equal(policyEntries(String(child.path)).length, 2, 'the child continued in the same file')
    assert.ok(answersOf(s, 'worker').some((line) =>
      String(line.lastUser).includes('Task: second task by rpc')))
  })
})
