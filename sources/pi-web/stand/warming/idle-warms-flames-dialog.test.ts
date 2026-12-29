// 20261214-01-warming-sessions, check S1.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type Locator } from 'playwright'
import { boot, openSession, row, waitFor, withBrowser } from '../lib/stand.ts'
import { dialog, openWarming, projectFlame, warmRow } from './helpers.ts'

async function total (item: Locator): Promise<number | undefined> {
  const match = /\$([0-9.]+) in total/.exec(await item.innerText())
  return match === null ? undefined : Number(match[1])
}

void test('idle sessions warm and show flames and updated totals', async () => {
  const s = await boot(['p1', 'p2'])
  await withBrowser(s, async (page) => {
    const A = await s.freshSession('A', 'plain for A')
    await s.freshSession('B', 'plain for B')
    await s.freshSession('D', 'plain for D', 'p2')
    await openSession(page, 'p1', 'sess-A')
    const flame = row(page, 'sess-A').locator('.cache-warming-indicator')
    await flame.waitFor({ timeout: 40_000 })
    await row(page, 'sess-B').locator('.cache-warming-indicator').waitFor()
    await projectFlame(page, 'p1').waitFor()
    await projectFlame(page, 'p2').waitFor()
    assert.equal(await flame.getAttribute('title'), 'Cache warming…')
    await waitFor('cache warming usage in the file of A', () => s.warmCount(A) > 0)
    await openWarming(page)
    const a = warmRow(page, 'sess-A')
    const b = warmRow(page, 'sess-B')
    const d = warmRow(page, 'sess-D')
    await waitFor('at least three rows', async () => await dialog(page).locator('.row').count() >= 3)
    await a.waitFor()
    await b.waitFor()
    await d.waitFor()
    const text = await a.innerText()
    assert.match(text, /sess-A/)
    assert.match(text, /\bp1\b/)
    assert.match(text, /Fake Claude|fake-model/)
    assert.match(text, /prompt tokens/)
    assert.match(text, /next refresh|refreshing/)
    assert.match(text, /Spent/)
    assert.match(await d.innerText(), /sess-D[\s\S]*\bp2\b/)
    const before = await total(a)
    assert.ok(before !== undefined && Number.isFinite(before), 'A has a numeric total')
    const warmCount = s.warmCount(A)
    await waitFor('a new cache refresh in the file of A', () => s.warmCount(A) > warmCount)
    await waitFor('the displayed cost of A grows', async () => {
      if (await a.count() !== 1 || await b.count() !== 1 || await d.count() !== 1) return false
      const after = await total(a)
      return after !== undefined && after > before
    })
  })
})
