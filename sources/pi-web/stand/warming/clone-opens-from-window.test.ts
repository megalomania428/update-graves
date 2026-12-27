// 20261214-01-warming-sessions, check E4: a clone that another tab made, missing from
// the session list of this tab, opens from the cache warming window.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { boot, openPalette, projectRow, row, waitFor, withBrowser } from '../lib/stand.ts'

void test('a clone of another tab opens from the cache warming window', async () => {
  const s = await boot()
  await withBrowser(s, async (page) => {
    const X = await s.freshSession('X', 'plain for e4')
    await waitFor('X warms', async () => (await s.status(X)).cacheWarming !== undefined)
    await page.reload()
    await projectRow(page, 'p1').click()
    await row(page, 'sess-X').waitFor()
    const clone = await s.api('POST', `/sessions/${encodeURIComponent(X.id)}/commands/run`,
      { cwd: X.cwd, text: '/clone' })
    const cloneId = clone.body.session?.id
    assert.ok(typeof cloneId === 'string', `the clone is made: ${JSON.stringify(clone.body).slice(0, 300)}`)
    const K = { id: cloneId, cwd: X.cwd }
    await s.turn(K, 'plain in the clone')
    await s.api('POST', `/sessions/${encodeURIComponent(K.id)}/rename`, { cwd: K.cwd, name: 'sess-K' })
    await waitFor('K warms', async () => (await s.status(K)).cacheWarming !== undefined)
    assert.equal(await row(page, 'sess-K').count(), 0, 'the clone is not in the session list of this tab')
    await openPalette(page, 'Cache warming')
    const cloneRow = page.locator('cache-warming-dialog .row', { hasText: 'sess-K' })
    await cloneRow.first().waitFor()
    await cloneRow.locator('button.open').click()
    await page.locator('.action-row.selected', { hasText: 'sess-K' }).first().waitFor()
    await page.locator('cache-warming-dialog').waitFor({ state: 'detached' })
    const body = await page.locator('body').innerText()
    assert.ok(!body.includes('not listed in its workspace'),
      'no «not listed in its workspace» error')
  })
})
