// 20261224-140-async-workflow-run: yield_to_subsessions between two steps, while no child
// works and the script has not started the next one, ends the run instead of going on.
// cspell:ignore subsessions
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { test } from 'node:test'
import { filesUnder } from '../../../../_shared/stand/helpers.ts'
import {
  guard, jsonLines, PACKAGE_FIXTURES, sessionStatus, waitFor, webBoot, type WebStand
} from '../lib/stand.ts'
import {
  childrenOf, completionsOf, mark, notices, parentAnswers, parentIdle, release, waitForHold
} from '../lib/runs.ts'
import { awaitWorkflowEnd, startWorkflow } from './helpers.ts'

// Between its steps the script waits for the key `go` of its state: a script has no timers
// and reads its state from the file again only after it wrote to it.
const SCRIPT = "const one = await runs.run('one', { agent: 'web-worker', task: 'HOLD#one First step' }); " +
  "for (let n = 0; (await state.get('go')) !== true; n += 1) { " +
  "const until = Date.now() + 100; while (Date.now() < until) {} await state.set('poll', n); } " +
  "return (await runs.run('two', { agent: 'web-worker', task: 'HOLD#two Second step, ok ' + one.ok })).output;"

// Writes `go` under the lock of the product, which the script takes for its own writes.
async function letScriptGoOn (s: WebStand): Promise<void> {
  const file = await waitFor('the state of the script', () =>
    filesUnder(s.agentDir).find((name) => path.basename(name) === 'state.json'))
  const { createMissionWorkflowState } = await import(
    path.join(PACKAGE_FIXTURES, '..', '..', 'src', 'missions', 'workflow-state.ts'))
  const mission = path.dirname(file)
  createMissionWorkflowState({ missionDir: path.dirname(mission) }, path.basename(mission))
    .set('go', true)
}

function yields (s: WebStand): string[] {
  return jsonLines(s.parentFile).filter((entry) => entry.message?.role === 'toolResult' &&
    entry.message.toolName === 'yield_to_subsessions')
    .map((entry) => entry.message.content.map((part: { text?: string }) => part.text ?? '').join(''))
}

void test('a yield between the steps of a background workflow waits for the next step', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    const id = await startWorkflow(s, SCRIPT)
    await waitForHold(s, 'one')
    mark(s, 'yield-on-notice')
    release(s, 'one')
    const first = await waitFor('the yield between the steps', () => yields(s)[0])
    assert.equal((await childrenOf(s)).length, 1, 'the second step has not started')
    assert.equal(first, `Working: background work "pi-subagents workflow ${id}". ` +
      'Ending this run; completion notices will wake you.')
    await parentIdle(s)
    assert.deepEqual(parentAnswers(s, 'PARENT_WENT_ON'), [], 'the yield ended the run')
    await letScriptGoOn(s)
    const second = await waitForHold(s, 'two')
    assert.ok(second, 'the script went on')
    assert.equal((await sessionStatus(s, s.parentId)).isStreaming, false, 'the parent waits')
    assert.deepEqual(parentAnswers(s, 'PARENT_WENT_ON'), [], 'the yield ended the run')
    assert.equal(yields(s).length, 1)
    fs.rmSync(`${s.audit}.yield-on-notice`)
    release(s, 'two')
    assert.match(await awaitWorkflowEnd(s), new RegExp(`^Workflow ${id} completed\\.`))
    await waitFor('the parent to answer the notice of the second step', () =>
      notices(s).some((line) => String(line.lastUser).includes(`workflow ${id} step two,`)))
    assert.equal(completionsOf(s.parentFile).length, 2, 'one notice per child')
  })
})
