// 20261224-140-async-workflow-run: a script that throws tells the parent why and leaves no
// background work; a script with an unknown agent is refused before anything starts.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guard, waitFor, webBoot } from '../lib/stand.ts'
import {
  answerText, childrenOf, doneLines, launch, notices, parentIdle
} from '../lib/runs.ts'
import {
  awaitWorkflowEnd, listed, startWorkflow, upstreamNotices, workflowEnds
} from './helpers.ts'

void test('a failed background workflow names its reason and ends its work', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    await s.send(launch({
      workflowScript: "return runs.run('x', { agent: 'no-such-agent', task: 'never' });"
    }))
    const refused = answerText(await waitFor('the refusal', () => doneLines(s)[0]))
    assert.match(refused, /no children launched\. Unknown agent: no-such-agent/)
    assert.deepEqual(await childrenOf(s), [], 'no child of a refused script')
    assert.doesNotMatch(await listed(s), /Background work/)

    await parentIdle(s)
    const id = await startWorkflow(s, "await runs.run('one', { agent: 'web-worker', task: 'Only step' }); " +
      "throw new Error('stand script failure');")
    const end = await awaitWorkflowEnd(s)
    assert.ok(end.startsWith(`Workflow ${id} failed: `) && end.includes('stand script failure'), end)
    await waitFor('the parent to answer the notice of the step', () =>
      notices(s).some((line) => String(line.lastUser).includes(`workflow ${id} step one,`)))
    assert.doesNotMatch(await listed(s), /Background work/)
    assert.equal(workflowEnds(s).length, 1, 'one message about the end')
    assert.deepEqual(upstreamNotices(s), [])
  })
})
