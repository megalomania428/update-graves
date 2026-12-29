// 20261214-01-warming-sessions, check S2.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { boot, openSession, row, withBrowser } from '../lib/stand.ts'
import {
  closeWarming, containsSession, noNewWarmUsage, openWarming, projectFlame, stopByClick,
  warmRow
} from './helpers.ts'

void test('stop from the dialog removes only A and survives a reload', async () => {
  const s = await boot()
  await withBrowser(s, async (page) => {
    const A = await s.freshSession('A', 'plain for A')
    await s.freshSession('B', 'plain for B')
    await openSession(page, 'p1', 'sess-A')
    const flame = row(page, 'sess-A').locator('.cache-warming-indicator')
    await flame.waitFor()
    await row(page, 'sess-B').locator('.cache-warming-indicator').waitFor()
    await openWarming(page)
    const item = warmRow(page, 'sess-A')
    await stopByClick(page, s, A, item.locator('button.stop'))
    await item.waitFor({ state: 'detached' })
    await closeWarming(page)
    await row(page, 'sess-A').waitFor()
    await flame.waitFor({ state: 'detached' })
    await row(page, 'sess-B').locator('.cache-warming-indicator').waitFor()
    await projectFlame(page, 'p1').waitFor()
    await noNewWarmUsage(s, A)
    await page.reload()
    await openSession(page, 'p1', 'sess-A')
    assert.equal(Boolean((await s.status(A)).cacheWarming), false,
      'A is not warming after a reload')
    await noNewWarmUsage(s, A)
    assert.equal(containsSession(await s.warmList(), A), false)
  })
})
