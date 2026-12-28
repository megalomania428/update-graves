// 20261215-01-web-async-children, scenario 9: an asynchronous child whose run timeout
// ends is aborted, and the parent is woken with a failed report.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guard, sessionStatus, waitFor, webBoot } from '../lib/stand.ts'
import {
  answersOf, childrenOf, launch, notices, parentIdle, waitForHold
} from '../lib/runs.ts'
import { FIXTURE_AGENTS } from './helpers.ts'

// The run timeout of the launch, named in the reason of the report.
const RUN_TIMEOUT_MS = 2000

void test('a run timeout wakes the parent with a failed report', async () => {
  const s = await webBoot({ compaction: false, agents: FIXTURE_AGENTS })
  await guard(s, async () => {
    const startedAt = Date.now()
    await s.send(launch({
      agent: 'web-open',
      task: 'HOLD#async3 asynchronous task with a short timeout',
      timeoutMs: RUN_TIMEOUT_MS
    }))
    await waitForHold(s, 'async3')
    const heldAt = Date.now()
    const answer = await waitFor('the parent to be woken by the failed child', () => notices(s)[0])
    const text = String(answer.content[0].text)
    assert.match(text, /web-open, pi-subagents run/)
    assert.match(text, /--- SUBSESSION REPORT:/)
    assert.match(text, /web-open failed – Subagent timed out after 2000ms\./)
    // The limit counts from the launch, so the time from the hold has no lower bound; the
    // audit dates the answer, whatever the delay of its reading.
    const sinceLaunch = Number(answer.at) - startedAt
    const waited = Number(answer.at) - heldAt
    assert.ok(sinceLaunch >= RUN_TIMEOUT_MS && waited < 20000,
      `the child was aborted by its timeout: ${sinceLaunch} ms after the launch, ${waited} ms after its hold`)
    const child = (await childrenOf(s))[0]
    assert.equal((await sessionStatus(s, String(child.id))).isStreaming, false, 'the aborted child is idle')
    // A new turn of the aborted child is not limited by the timeout of the launch.
    await parentIdle(s)
    await s.send(`CONTINUE#${String(child.id)} CONTINUED turn`)
    await waitFor('the new turn of the child', () => answersOf(s, 'worker').find((line) =>
      String(line.lastUser).includes('CONTINUED turn')))
  })
})
