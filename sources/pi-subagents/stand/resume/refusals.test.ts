// 20261221-01-web-resume, scenario 4: resume of a working child is refused with the advice
// to steer it and leaves no trace; resume of a stopped child names the stop.
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { test } from 'node:test'
import { guard, sessionStatus, waitFor, webBoot } from '../lib/stand.ts'
import {
  answersOf, answerText, ledgerDir, release, waitForHold
} from '../lib/runs.ts'
import { firstChild, labelsOf, quiet, reported } from './helpers.ts'

void test('resume refuses a working and a stopped child', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    const child = await firstChild(s, 'first task')
    const id = String(child.id)
    const streaming = async (): Promise<unknown> => (await sessionStatus(s, id)).isStreaming
    const ledgerText = (): string => fs.readFileSync(path.join(ledgerDir(s), `${id}.json`), 'utf8')
    const policyLines = (): number => fs.readFileSync(String(child.path), 'utf8').split('\n')
      .filter((line) => line.includes('policy')).length
    assert.equal((await s.prompt(id, 'HOLD#h4 turn of a person')).status, 200)
    await waitForHold(s, 'h4')
    assert.equal(await streaming(), true)
    const ledgerBefore = ledgerText()
    const labelsBefore = labelsOf(s, id)
    const policyBefore = policyLines()
    const refused = await reported(s, { action: 'resume', id, message: 'second task' })
    assert.match(answerText(refused), /steer/)
    assert.equal(ledgerText(), ledgerBefore, 'the ledger did not change')
    assert.deepEqual(labelsOf(s, id), labelsBefore, 'the label did not change')
    assert.equal(policyLines(), policyBefore, 'no policy record was added')
    assert.equal(await streaming(), true, 'the turn of the person is not interrupted')
    release(s, 'h4')
    await waitFor('the turn of the person to finish', async () => (await streaming()) === false)
    assert.ok(answersOf(s, 'worker').some((line) =>
      answerText(line).includes('WORKER_DONE for HOLD#h4 turn of a person')), 'the turn of the person ran to its end')
    await quiet(s)
    await reported(s, { action: 'stop', id })
    await quiet(s)
    const stopped = await reported(s, { action: 'resume', id, message: 'third task' })
    assert.match(answerText(stopped), /stop/i)
  })
})
