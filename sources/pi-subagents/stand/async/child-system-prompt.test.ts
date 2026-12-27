// 20261215-01-web-async-children, scenario 5: two turns of one asynchronous child reach
// the provider under one agent system prompt.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guard, waitFor, webBoot } from '../lib/stand.ts'
import { answersOf, childrenOf, notices, parentIdle, release, waitForHold } from '../lib/runs.ts'
import { ASYNC_START, FIXTURE_AGENTS } from './helpers.ts'

void test('two turns of one asynchronous child carry the same agent system prompt', async () => {
  const s = await webBoot({ compaction: false, agents: FIXTURE_AGENTS })
  await guard(s, async () => {
    await s.send(ASYNC_START)
    await waitForHold(s, 'async1')
    const child = await waitFor('the asynchronous child', async () => (await childrenOf(s))[0])
    release(s, 'async1')
    await waitFor('the first notice', () => notices(s)[0])
    await parentIdle(s)
    await s.send(`CONTINUE#${String(child.id)} CONTINUED turn`)
    await waitFor('the second turn of the child', () => answersOf(s, 'worker').find((line) =>
      String(line.lastUser).includes('CONTINUED turn')))
    const turns = answersOf(s, 'worker')
    assert.ok(turns.length >= 2, `${turns.length} requests of the child`)
    assert.ok(turns.every((line) => String(line.systemPrompt).includes('You are the open web worker.')),
      'the agent prompt is in every request')
    assert.equal(new Set(turns.map((line) => line.systemPrompt)).size, 1,
      'the system prompt is the same in every request')
  })
})
