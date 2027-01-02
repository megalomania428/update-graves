// 20261224-140-async-workflow-run: runs.all of three agents returns at once, every child is
// in the tree under a label with the workflow and its key and wakes the parent, the script
// gets the results and one message tells the parent about the end.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guard, waitFor, webBoot } from '../lib/stand.ts'
import {
  answerText, childrenOf, completionsOf, doneLines, holds, launch, linksOf, notices, parentIdle,
  release
} from '../lib/runs.ts'
import {
  awaitWorkflowEnd, listed, startWorkflow, upstreamNotices, workflowEnds
} from './helpers.ts'

const KEYS = ['a', 'b', 'c']
const SCRIPT = `const results = await runs.all([${KEYS.map((key) =>
  `{ key: '${key}', agent: 'web-worker', task: 'HOLD#${key} Step ${key}' }`).join(', ')}]); ` +
  'return results.map((result) => result.ok + " " + /Step [abc]/.exec(result.output)[0]);'

void test('a background runs.all returns at once and every child wakes the parent', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    const id = await startWorkflow(s, SCRIPT)
    await waitFor('the three steps to hold at once', () =>
      new Set(holds(s).map((line) => line.hold)).size === KEYS.length)
    await parentIdle(s)
    assert.deepEqual(completionsOf(s.parentFile), [], 'the call returned while the children work')
    assert.equal((await childrenOf(s)).length, KEYS.length, 'the children are in the tree')
    const labels = linksOf(s.parentFile).map((entry) => String(entry.data.label)).sort()
    assert.equal(labels.length, KEYS.length)
    KEYS.forEach((key, index) => assert.match(labels[index],
      new RegExp(`^web-worker, pi-subagents workflow ${id} step ${key}, run [0-9a-f-]+$`)))
    assert.match(await listed(s),
      new RegExp(`Background work:\\n- pi-subagents workflow ${id} \\[working\\]`))

    for (const [index, key] of KEYS.entries()) {
      release(s, key)
      await waitFor(`the parent to answer the notice of step ${key}`, () =>
        notices(s).some((line) => String(line.lastUser).includes(`workflow ${id} step ${key},`)))
      assert.equal(completionsOf(s.parentFile).length, index + 1, 'one notice per child')
    }
    assert.match(await awaitWorkflowEnd(s), new RegExp(`^Workflow ${id} completed\\.`))
    assert.doesNotMatch(await listed(s), /Background work/)

    await parentIdle(s)
    const before = doneLines(s).length
    await s.send(launch({ action: 'status', id }))
    const status = answerText(await waitFor('the status of the workflow', () => doneLines(s)[before]))
    for (const key of KEYS) assert.ok(status.includes(`true Step ${key}`), status)
    assert.equal(workflowEnds(s).length, 1, 'one message about the end')
    assert.deepEqual(upstreamNotices(s), [])
  })
})
