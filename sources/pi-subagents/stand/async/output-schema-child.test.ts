// 20261215-01-web-async-children, scenario 15: a synchronous child with outputSchema
// calls structured_output; the parent gets an accepted result.
// cspell:ignore STRUCTOUT
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guard, waitFor, webBoot } from '../lib/stand.ts'
import { answersOf, doneLines, launch } from '../lib/runs.ts'
import { fixtureProfile } from './helpers.ts'

void test('a synchronous child with outputSchema gives the parent an accepted result', async () => {
  const s = await webBoot(fixtureProfile())
  await guard(s, async () => {
    await s.send(launch({
      async: false,
      agent: 'web-worker',
      task: 'STRUCTOUT synchronous structured task',
      outputSchema: {
        type: 'object',
        properties: { answer: { type: 'string' } },
        required: ['answer'],
        additionalProperties: false
      }
    }))
    await waitFor('the parent to finish its turn', () => doneLines(s)[0])
    const answer = JSON.stringify(doneLines(s)[0].content)
    console.log('parent answer:', answer.slice(0, 600))
    assert.doesNotMatch(answer, /Missing structured_output|structured_output_failed|PI WEB hosting/,
      'the synchronous run was not rejected')
    assert.match(answer, /structured-ok/, 'the structured value reached the parent')
    assert.ok(answersOf(s, 'worker').some((line) => JSON.stringify(line.content).includes('structured_output')),
      'the child called structured_output')
  })
})
