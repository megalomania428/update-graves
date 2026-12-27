// 20261219-01-web-fork, scenario 4: a parent with an open ask_user runs a forked child
// (woken by the notice of an earlier child, which does not void the ask): the child shows
// no form and gets no answers message, the parent keeps its form.
// cspell:ignore ASKUSER NOFACT
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guard, jsonLines, sessionStatus, waitFor } from '../lib/stand.ts'
import {
  answersOf, childrenOf, launch, mark, parentAnswers, release, waitForHold
} from '../lib/runs.ts'
import { childFileOf, forkBoot, noForks } from './helpers.ts'

void test('a forked child of a parent with an open ask shows no form', async () => {
  const s = await forkBoot()
  await guard(s, async () => {
    await s.send(launch({ agent: 'web-open', task: 'HOLD#a4 earlier child' }))
    await waitForHold(s, 'a4')
    await s.send('ASKUSER please ask')
    await waitFor('the open ask of the parent', async () =>
      (await sessionStatus(s, s.parentId)).pendingAsk, 60_000)
    mark(s, 'fork-on-notice')
    release(s, 'a4')
    const done = await waitFor('the woken parent to report the result of the fork child', () =>
      parentAnswers(s, 'PARENT_DONE').find((line) => JSON.stringify(line.content).includes('NOFACT')))
    assert.ok(done)
    const child = await waitFor('the fork child under the parent', async () =>
      (await childrenOf(s)).find((session) => String(session.name ?? '').includes('web-fork')))
    const childId = String(child.id)
    const entries = jsonLines(childFileOf(s, childId))
    assert.ok(entries.some((entry) => entry.type === 'message' && entry.message?.toolName === 'ask_user'),
      'the file of the child holds the ask result of the history of the parent')
    assert.equal((await sessionStatus(s, childId)).pendingAsk, undefined, 'the child has no form')
    assert.ok((await sessionStatus(s, s.parentId)).pendingAsk, 'the parent keeps its form')
    assert.ok(!entries.some((entry) => JSON.stringify(entry).includes('pi-web.ask.answers')),
      'no ask answers message in the file of the child')
    assert.ok(!answersOf(s, 'worker').some((line) => JSON.stringify(line.users).includes('pi-web.ask.answers')),
      'no ask answers message in the model context of the child')
    noForks(s, '4')
  })
})
