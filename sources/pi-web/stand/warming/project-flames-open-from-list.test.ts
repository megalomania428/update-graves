// 20261214-01-warming-sessions, check S5.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { boot, openSession, projectRow, waitFor, withBrowser } from '../lib/stand.ts'
import { closeWarming, dialog, openWarming, projectFlame, stopAll, warmRow } from './helpers.ts'

void test('a warming session opens in its project and the window gets an empty state', async () => {
  const s = await boot(['p1', 'p2'])
  await withBrowser(s, async (page) => {
    await s.freshSession('A', 'plain for A')
    await s.freshSession('D', 'plain for D', 'p2')
    await openSession(page, 'p1', 'sess-A')
    await projectFlame(page, 'p2').waitFor()
    await openWarming(page)
    const item = warmRow(page, 'sess-D')
    await item.waitFor()
    await item.locator('button.open').click()
    await page.locator('.action-row.selected', { hasText: 'sess-D' }).first().waitFor()
    await dialog(page).waitFor({ state: 'detached' })
    await openWarming(page)
    await warmRow(page, 'sess-D').waitFor()
    await stopAll(s)
    await dialog(page).getByText('No session is warming its prompt cache.', {
      exact: true
    }).waitFor()
    assert.equal(await dialog(page).locator('.row').count(), 0)
    await closeWarming(page)
    const flames = projectFlame(page, 'p1').or(projectFlame(page, 'p2'))
    await waitFor('the flames of p1 and p2 to be out together',
      async () => await flames.count() === 0)
    for (const project of ['p1', 'p2']) await projectRow(page, project).waitFor()
  })
})
