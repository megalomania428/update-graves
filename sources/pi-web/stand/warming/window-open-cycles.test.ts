// Source: 20261214-01-warming-sessions, S11.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { boot, observe, waitFor, type Session, type Stand } from '../lib/stand.ts'
import { stopAll, stopApi, stopByClick, waitWarm, warmRow } from './helpers.ts'
import { waitWindowRow, withEmptyWindow } from './window.ts'

const DUPLICATE_REQUEST_MS = 6_000
const STABLE_PERIOD_MS = 15_000
const ROW_GONE_MS = 15_000

async function prepareSession (s: Stand): Promise<Session> {
  try {
    const a = await s.freshSession('A', 'prepare the session', 'p1', 20_000)
    await waitWarm(s, a)
    await stopAll(s)
    assert.deepEqual(await s.warmList(), [], 'nothing warms before the window opens')
    return a
  } catch (error) {
    await s.stop()
    throw error
  }
}

void test('one open window follows repeated warming and stops without excess GETs', async () => {
  const s = await boot()
  const a = await prepareSession(s)
  await withEmptyWindow(s, async (page, requests) => {
    const rows = warmRow(page, 'sess-A')
    for (let cycle = 1; cycle <= 3; cycle += 1) {
      const before = requests.length
      await s.send(a, `window cycle ${cycle}`)
      await waitWarm(s, a)
      await waitWindowRow(page, 'sess-A')
      await observe(DUPLICATE_REQUEST_MS)
      const added = requests.length - before
      assert.ok(added <= 1, `GETs in cycle ${cycle}: ${added}`)
      const waitRowGone = async (): Promise<unknown> =>
        await waitFor(`A leaves the window in cycle ${cycle}`, async () =>
          await rows.count() === 0, ROW_GONE_MS)
      if (cycle === 2) {
        assert.equal(await stopApi(s, a), true, 'stop A through the API')
        await waitRowGone()
      } else {
        const stop = rows.getByRole('button', { name: /stop/i })
        await stop.click({ trial: true })
        // The row's time runs from the click, so a late ACK cannot restart it.
        await Promise.all([waitRowGone(), stopByClick(page, s, a, stop)])
      }
    }
    await s.send(a, 'window cycle 4, left to warm')
    await waitWarm(s, a)
    await waitWindowRow(page, 'sess-A')
    const stable = requests.length
    await observe(STABLE_PERIOD_MS)
    assert.equal(requests.length, stable, 'no repeat GET in the same warming period')
    assert.equal(await rows.count(), 1, 'A is still in the open window')
    assert.equal(await stopApi(s, a), true, 'final stop of A')
  })
})
