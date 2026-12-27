// 20261219-01-web-fork, scenario 1: an agent with the default context fork and no context
// in the call: the child holds the history of the parent and answers its fact.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guard, jsonLines, sameFile, waitFor } from '../lib/stand.ts'
import { childrenOf, doneLines, launch } from '../lib/runs.ts'
import {
  FACT, childFileOf, forkBoot, noForks, policyIndex, recoveryFiles, rememberIndex, store
} from './helpers.ts'

void test('a default-fork agent child answers the fact the parent stored', async () => {
  const s = await forkBoot()
  await guard(s, async () => {
    await store(s, FACT)
    await s.send(launch({ async: false, agent: 'web-fork', task: 'RECALL the stored fact' }))
    const done = await waitFor('the parent to report the result', () => doneLines(s)[0])
    assert.match(JSON.stringify(done.content), /RECALLED PINEAPPLE/)
    const child = await waitFor('the child under the parent', async () => (await childrenOf(s))[0])
    const entries = jsonLines(childFileOf(s, String(child.id)))
    // pi-web names the parent by the path it gave the stand; the header holds the same file.
    assert.ok(sameFile(String(entries[0].parentSession), s.parentFile),
      `the parent session of the child ${String(entries[0].parentSession)} is ${s.parentFile}`)
    assert.ok(rememberIndex(entries) > 0 && rememberIndex(entries) < policyIndex(entries),
      'the history of the parent is in the file of the child before its policy')
    noForks(s, '1')
    assert.deepEqual(recoveryFiles(s), [])
  })
})
