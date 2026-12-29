// 20261214-01-warming-sessions, check S4.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { boot, observe, openSession, row, waitFor, withBrowser } from '../lib/stand.ts'
import { containsSession, forkLast, stopApi, waitWarm } from './helpers.ts'

const NO_FORK_WARMING_MS = 4_000

void test('forking a warming session extinguishes its flame on the live page', async () => {
  const s = await boot()
  await withBrowser(s, async (page) => {
    const A = await s.freshSession('A', 'plain for A')
    await waitWarm(s, A)
    assert.equal(await stopApi(s, A), true, 'A starts the next turn with warming stopped')
    await s.turn(A, 'before fork')
    await s.freshSession('C', 'plain for C')
    await openSession(page, 'p1', 'sess-C')
    // The title of a row is the path of its session file, which ends with the session id:
    // the fork inherits the name of A but has a file of its own.
    const rowOfA = page.locator(`.action-row[title$="_${A.id}.jsonl"]`)
    await rowOfA.locator('.cache-warming-indicator').waitFor({ timeout: 45_000 })
    const fork = await forkLast(s, A)
    await observe(NO_FORK_WARMING_MS)
    assert.equal(containsSession(await s.warmList(), fork), false,
      'the fork does not warm before its own turn')
    await waitFor('the only row of A to lose its flame', async () => {
      const flames = await rowOfA.evaluateAll((rows) =>
        rows.map((found) => found.querySelectorAll('.cache-warming-indicator').length))
      return flames.length === 1 && flames[0] === 0
    })
    await waitFor('A to stop warming',
      async () => (await s.status(A)).cacheWarming === undefined)
    assert.ok(await row(page, 'sess-C').and(page.locator('.selected')).isVisible(),
      'C stays selected')
  })
})
