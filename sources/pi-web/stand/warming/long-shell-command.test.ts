// Source: 20261214-01-warming-sessions, E5.
import assert from 'node:assert/strict'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { boot, observe, openSession, sessionRoute, waitFor, withBrowser } from '../lib/stand.ts'
import { flamesMatch, stopMatches, waitFlames, waitWarmStatus } from './activity.ts'
import {
  closeWarming, containsSession, dialog, openWarming, stopApi, warmRow
} from './helpers.ts'

const HOLD = '.stand-shell-hold'
const NO_WARMING_DURING_SHELL_MS = 2_500
const NO_WARMING_STOP_AFTER_DIALOG_MS = 300
const NO_LOSS_ON_RETURN_MS = 2_500

void test('a held shell command hides warming and ordinary Stop stays enabled', async () => {
  const s = await boot()
  await withBrowser(s, async (page) => {
    const w = await s.freshSession('W', 'plain for e5', 'p1', 20_000)
    await waitWarmStatus(s, w)
    await openSession(page, 'p1', 'sess-W')
    await waitFlames(page, 'sess-W', true)
    const marker = join(w.cwd, HOLD)
    writeFileSync(marker, '')
    try {
      const shell = await s.api('POST', sessionRoute(w, '/shell'), {
        cwd: w.cwd, text: `!while [ -f ${HOLD} ]; do sleep 0.1; done`
      })
      assert.equal(shell.status, 200, JSON.stringify(shell.body))
      await waitFor('the shell command starts', async () =>
        (await s.status(w)).isBashRunning === true, 10_000)
      await observe(NO_WARMING_DURING_SHELL_MS)
      const running = await s.status(w)
      assert.equal(running.isBashRunning, true, 'the shell is still held')
      assert.equal(running.cacheWarming, undefined, 'no warming in running shell status')
      assert.ok(!containsSession(await s.warmList(), w), 'W is not listed while running')
      assert.ok(await flamesMatch(page, 'sess-W', false), 'both flames stay hidden')
      await openWarming(page)
      await dialog(page).getByText('No session is warming its prompt cache.').waitFor()
      assert.equal(await dialog(page).locator('.dialog-error').count(), 0)
      assert.equal(await warmRow(page, 'sess-W').count(), 0, 'W is not in the window')
      await closeWarming(page)
      await observe(NO_WARMING_STOP_AFTER_DIALOG_MS)
      assert.ok(await stopMatches(page, false), 'ordinary Stop stays enabled')
      assert.equal(await stopApi(s, w), false, 'warming stop cannot stop a working shell')
    } finally {
      rmSync(marker, { force: true })
    }
    await waitFor('the shell command ends', async () =>
      (await s.status(w)).isBashRunning === false, 60_000)
    await waitFor('the idle status shows warming again', async () =>
      (await s.status(w)).cacheWarming !== undefined, 30_000)
    await observe(NO_LOSS_ON_RETURN_MS)
    assert.notEqual((await s.status(w)).cacheWarming, undefined, 'warming stays in status')
    assert.ok(await flamesMatch(page, 'sess-W', true), 'both flames return')
    assert.ok(containsSession(await s.warmList(), w), 'W returns to the list')
    assert.ok(await stopMatches(page, true), 'warming Stop returns')
  })
})
