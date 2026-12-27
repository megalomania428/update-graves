// 20261215-01-web-async-children, scenarios 6 and 7: cache warming of a parent whose
// asynchronous child still works.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guard, sessionStatus, waitFor, webBoot } from '../lib/stand.ts'
import {
  childrenOf, doneLines, holds, launch, notices, parentIdle, release, waitForHold
} from '../lib/runs.ts'
import { ASYNC_START, FIXTURE_AGENTS, waitForNotWarm, waitForWarm } from './helpers.ts'

void test('the parent of a working asynchronous child is kept warm and closes alone', async () => {
  const s = await webBoot({ compaction: false, warming: true, agents: FIXTURE_AGENTS })
  await guard(s, async () => {
    // A finished foreground child first: it is idle and must stay open when the parent
    // stops warming.
    await s.send(launch({ async: false, agent: 'web-worker', task: 'Do the fixture task' }))
    await waitFor('the foreground delegation', () => doneLines(s)[0])
    const syncChild = String((await waitFor('the foreground child', async () =>
      (await childrenOf(s))[0])).id)
    await s.send(ASYNC_START)
    await waitForHold(s, 'async1')
    await parentIdle(s)
    const asyncChild = String((await waitFor('the asynchronous child', async () =>
      (await childrenOf(s)).find((child) => child.id !== syncChild))).id)
    // 7: with a tracked child at work the parent counts as waiting, so its prompt cache
    // stays warm; Pi names the active warming refreshing.
    await waitForWarm(s, 'the parent to be warmed while its child works')
    // 6: stopping the warming closes the idle parent only; both children keep their
    // sessions and work.
    const activeBefore = await s.active()
    const stopped = await s.web('POST', `/api/sessions/${s.parentId}/cache-warming/stop`, { cwd: s.work })
    assert.equal(stopped.status, 200, JSON.stringify(stopped.body))
    await waitFor('the parent runtime to close', async () => (await s.active()) === activeBefore - 1,
      30_000)
    assert.equal((await sessionStatus(s, asyncChild)).isStreaming, true, 'the asynchronous child still works')
    assert.equal((await sessionStatus(s, syncChild)).isStreaming, false,
      'the foreground child is idle and open')
    assert.equal(holds(s, 'async1').length, 1, 'the held run was not started again')
    const status = await s.web('GET', `/api/sessions/${asyncChild}/status?cwd=${encodeURIComponent(s.work)}`)
    assert.ok(status.body.error === undefined, JSON.stringify(status.body))
    // The notice of the finished child reopens the parent, which answers it; the tracked
    // foreground child may be noticed too, so the answer is taken by its text.
    release(s, 'async1')
    const answer = await waitFor('the parent to be reopened by the completion notice', () =>
      notices(s).find((entry) => JSON.stringify(entry.content).includes('web-open, pi-subagents run')))
    assert.match(JSON.stringify(answer.content), /web-open, pi-subagents run/)
    assert.match(JSON.stringify(answer.content), /--- SUBSESSION REPORT:/)
    // 7: once nothing tracked works any more the parent is no longer kept warm.
    await waitForNotWarm(s, 'the warming to stop without tracked work')
  })
})
