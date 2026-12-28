// cspell:ignore ckpt
// 20261218-01-web-awaited-children, scenario 4: the run timeout and the checkpoint of an
// asynchronous child, then one waiting child that gets the checkpoint and is ended by
// the run timeout.
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { test } from 'node:test'
import { guard, sessionStatus, waitFor, type WebStand } from '../lib/stand.ts'
import {
  answersOf, childrenOf, doneLines, holds, launch, ledgerOf, mark, parentIdle, release,
  waitForHold
} from '../lib/runs.ts'
import { awaitedBoot } from './helpers.ts'

// Run timeouts and checkpoint leads of the launches: the checkpoint is armed only with
// at least one second of run time before it, so the timeouts leave the child seconds to
// take its task; the reasons name the timeouts.
const FIRST_TIMEOUT_MS = 14_000
const FIRST_CHECKPOINT_MS = 6500
const SHORT_TIMEOUT_MS = 2000
const WAITING_TIMEOUT_MS = 15_000
const WAITING_CHECKPOINT_MS = 7500

// The checkpoint steer queues in the session of the child while its held turn streams.
async function checkpointQueued (s: WebStand, id: string): Promise<void> {
  await waitFor(`the checkpoint steer in the queue of ${id}`, async () =>
    Number((await sessionStatus(s, id)).pendingMessageCount ?? 0) > 0)
}

void test('the checkpoint and the run timeout of asynchronous and waiting children', async () => {
  const s = await awaitedBoot()
  await guard(s, async () => {
    await s.send(launch({
      agent: 'web-open',
      task: 'HOLD#s4a hold the child',
      timeoutMs: FIRST_TIMEOUT_MS,
      checkpointBeforeDeadlineMs: FIRST_CHECKPOINT_MS
    }))
    await waitForHold(s, 's4a')
    const first = String((await waitFor('the child under the parent', async () => (await childrenOf(s))[0])).id)
    await checkpointQueued(s, first)
    release(s, 's4a')
    const checkpoint = await waitFor('the checkpoint steer in the child', () => answersOf(s, 'worker').find((line) =>
      String(line.lastUser).includes('Deadline checkpoint from the runner')), 60_000)
    assert.match(String(checkpoint.lastUser), /this run is killed in about \d+ seconds\. Finish the current tool call only, then stop and reply with a handoff: changed files, build\/test state, remaining work, and commit\/PR state\. Do not start new work\./)
    await s.send(launch({ agent: 'web-open', task: 'HOLD#s4b hold the child', timeoutMs: SHORT_TIMEOUT_MS }))
    await waitForHold(s, 's4b')
    const timed = await waitFor('the notice of the child that timed out', () => answersOf(s, 'parent').find((line) =>
      JSON.stringify(line.content).includes('PARENT_NOTIFIED') &&
      JSON.stringify(line.content).includes('Subagent timed out after 2000ms.')))
    assert.ok(timed)
    const victim = (await childrenOf(s)).find((session) =>
      ledgerOf(s, String(session.id)).lastTurn?.error === 'Subagent timed out after 2000ms.')
    assert.ok(victim, 'the ledger names the timeout')
    const victimId = String(victim.id)
    release(s, 's4b')
    const doneBefore = doneLines(s).length
    await s.send(`CONTINUE#${victimId}`)
    await waitFor('the continued turn of the timed-out child', () => answersOf(s, 'worker').find((line) =>
      String(line.lastUser).includes('CONTINUED turn')))
    await waitFor('the continuation to complete', () => ledgerOf(s, victimId).lastTurn?.outcome === 'completed')
    // The report of the steer comes before the waiting call is counted.
    await waitFor('the parent to report the steer', () => doneLines(s).length > doneBefore)
    await parentIdle(s)
    // The waiting call: one child gets the checkpoint steer, holds on it and is ended by
    // the run timeout.
    const before = doneLines(s).length
    const known = new Set((await childrenOf(s)).map((session) => String(session.id)))
    mark(s, 'hold-ckpt')
    await s.send(launch({
      async: false,
      agent: 'web-open',
      task: 'HOLD#s4c hold the child',
      timeoutMs: WAITING_TIMEOUT_MS,
      checkpointBeforeDeadlineMs: WAITING_CHECKPOINT_MS
    }))
    await waitForHold(s, 's4c')
    const waiter = await waitFor('the waiting child under the parent', async () =>
      (await childrenOf(s)).find((session) => !known.has(String(session.id))))
    await checkpointQueued(s, String(waiter.id))
    release(s, 's4c')
    const held = await waitFor('the checkpoint turn of the waiting child to hold', () => holds(s, 'ckpt')[0], 60_000)
    assert.match(String(held.lastUser), /Deadline checkpoint from the runner: this run is killed in about \d+ seconds\./)
    assert.match(fs.readFileSync(String(waiter.path), 'utf8'), /Deadline checkpoint from the runner/,
      'the checkpoint is in the session of the very child the call waits for')
    const reported = await waitFor('the tool result of the waiting call', () => doneLines(s)[before])
    assert.match(JSON.stringify(reported.content), /Subagent timed out after 15000ms\./)
    assert.equal(ledgerOf(s, String(waiter.id)).launchResult?.error, 'Subagent timed out after 15000ms.')
    assert.equal(ledgerOf(s, String(waiter.id)).launchResult?.outcome, 'failed')
    assert.ok(holds(s, 'ckpt').length === 1 &&
      (await childrenOf(s)).filter((session) => !known.has(String(session.id))).length === 1,
    'one child got both the checkpoint and the limit')
  })
})
