// 20261219-01-web-fork, scenario 2: the same agent with context fresh: the child knows no
// fact and its file has no history of the parent.
// cspell:ignore NOFACT
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { test } from 'node:test'
import { guard, jsonLines, waitFor } from '../lib/stand.ts'
import { childrenOf, doneLines, launch } from '../lib/runs.ts'
import { FACT, childFileOf, forkBoot, noForks, rememberIndex, store } from './helpers.ts'

void test('context fresh gives a child without the history of the parent', async () => {
  const s = await forkBoot()
  await guard(s, async () => {
    await store(s, FACT)
    await s.send(launch({ async: false, agent: 'web-fork', task: 'RECALL the stored fact', context: 'fresh' }))
    const done = await waitFor('the parent to report the result', () => doneLines(s)[0])
    assert.match(JSON.stringify(done.content), /NOFACT/)
    const child = await waitFor('the child under the parent', async () => (await childrenOf(s))[0])
    const file = childFileOf(s, String(child.id))
    assert.ok(!fs.readFileSync(file, 'utf8').includes('PINEAPPLE'),
      'the file of the child holds nothing of the history of the parent')
    assert.equal(rememberIndex(jsonLines(file)), -1)
    noForks(s, '2')
  })
})
