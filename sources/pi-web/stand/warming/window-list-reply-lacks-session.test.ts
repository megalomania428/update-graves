// Source: 20261214-01-warming-sessions, S11b.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type Request } from 'playwright'
import { boot, observe, waitFor } from '../lib/stand.ts'
import { containsSession, dialog, stopApi, waitWarm, warmRow } from './helpers.ts'
import { isListUrl, listReply, waitWindowRow, withEmptyWindow } from './window.ts'

const STABLE_PERIOD_MS = 15_000

void test('the next warming period gets a new list after a reply without E', async () => {
  const s = await boot()
  await withEmptyWindow(s, async (page, requests) => {
    const before = requests.length
    const gate = Promise.withResolvers<undefined>()
    let held: Request | undefined
    await page.route((url) => isListUrl(url, s), async (route) => {
      if (held === undefined && route.request().method() === 'GET') {
        held = route.request()
        await gate.promise
      }
      await route.continue()
    })
    try {
      const e = await s.freshSession('E', 'first warming period of E', 'p1', 20_000)
      await waitWarm(s, e)
      const request = await waitFor('the first GET for E is held', () => held)
      await dialog(page).getByText('Loading…', { exact: true }).waitFor()
      assert.equal(requests.length - before, 1, 'one GET for the first warming period')
      assert.equal(await stopApi(s, e), true, 'stop E while its GET is held')
      gate.resolve(undefined)
      assert.ok(!containsSession(await listReply(request), e), 'the held GET returns without E')
      await dialog(page).getByText('No session is warming its prompt cache.').waitFor()
      assert.equal(await warmRow(page, 'sess-E').count(), 0, 'there is no row for E')
      await s.send(e, 'E warms again')
      await waitWarm(s, e)
      await waitWindowRow(page, 'sess-E')
      assert.equal(requests.length - before, 2, 'two GETs for the two warming periods')
      const stable = requests.length
      await observe(STABLE_PERIOD_MS)
      assert.equal(requests.length, stable, 'no repeat GET in the second period')
      assert.equal(await stopApi(s, e), true, 'final stop of E')
    } finally {
      gate.resolve(undefined)
    }
  })
})
