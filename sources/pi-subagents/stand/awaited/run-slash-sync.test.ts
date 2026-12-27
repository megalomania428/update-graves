// 20261218-01-web-awaited-children, scenario 7: /run without --bg returns the result at
// once; a synchronous workflowScript with parallel steps goes through waiting.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guard, waitFor } from '../lib/stand.ts'
import { childrenOf, doneLines, holds, parentCalls, release } from '../lib/runs.ts'
import { awaitedBoot } from './helpers.ts'

void test('/run and a synchronous workflowScript go through waiting', async () => {
  const s = await awaitedBoot()
  await guard(s, async () => {
    const calls = parentCalls(s)
    const ran = await s.web('POST', `/api/sessions/${s.parentId}/commands/run`,
      { cwd: s.work, text: '/run web-worker Do the slash task' })
    assert.equal(ran.status, 200)
    await waitFor('the /run result in the parent session', () => s.parentText().split('\n').some((line) =>
      line.includes('WORKER_DONE') && line.includes('Do the slash task') && !line.includes('PARENT_DONE')))
    assert.equal(parentCalls(s), calls)
    await s.send('PARALLEL delegate')
    await waitFor('both parallel steps to hold at once', () => {
      const held = new Set(holds(s).map((line) => line.hold))
      return held.has('a') && held.has('b')
    })
    release(s, 'a')
    release(s, 'b')
    await waitFor('the parent to report the workflow', () => doneLines(s).length >= 1)
    const steps = (await childrenOf(s)).filter((session) => String(session.name ?? '').includes('web-worker'))
    assert.ok(steps.length >= 3, 'the /run child and the two steps')
  })
})
