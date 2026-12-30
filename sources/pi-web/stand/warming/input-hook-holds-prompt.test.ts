// Source: 20261214-01-warming-sessions, G1.
// cspell:ignore HOOKREJECT
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { boot, observe, openSession, sessionRoute, waitFor, withBrowser } from '../lib/stand.ts'
import { flamesMatch, stopMatches, waitFlames, waitWarmStatus } from './activity.ts'
import { containsSession } from './helpers.ts'

const HELD_PROMPT = 'HOOKREJECT please'
const NO_FLAMES_DURING_HOOK_MS = 2_500
const NO_LOSS_ON_RETURN_MS = 1_500

void test('a handled input hides warming until the input hook releases it', async () => {
  let inputRoot = ''
  const s = await boot(['p1'], (root) => {
    inputRoot = root
    const dir = join(root, 'agent', 'extensions')
    mkdirSync(dir)
    copyFileSync(new URL('../extensions/stand-reject.ts', import.meta.url),
      join(dir, 'stand-reject.ts'))
    return { STAND_INPUT_ROOT: root }
  })
  await withBrowser(s, async (page) => {
    const h = await s.freshSession('H', 'plain for g1', 'p1', 20_000)
    await waitWarmStatus(s, h)
    await openSession(page, 'p1', 'sess-H')
    await waitFlames(page, 'sess-H', true)
    assert.notEqual((await s.status(h)).cacheWarming, undefined,
      'H status shows warming before the held prompt')
    const before = s.stub.journal.length
    const marker = join(inputRoot, 'input.hold')
    writeFileSync(marker, '')
    try {
      const sent = await s.api('POST', sessionRoute(h, '/prompt'), {
        cwd: h.cwd, text: HELD_PROMPT
      })
      assert.ok(sent.status === 200 || sent.status === 202, JSON.stringify(sent.body))
      await waitFor('the hook is holding the prompt and status hides warming', async () =>
        existsSync(join(inputRoot, 'input.started')) &&
        (await s.status(h)).cacheWarming === undefined, 5_000)
      await observe(NO_FLAMES_DURING_HOOK_MS)
      assert.ok(await flamesMatch(page, 'sess-H', false), 'both flames stay hidden')
      assert.ok(!containsSession(await s.warmList(), h), 'the list lacks the held session')
    } finally {
      rmSync(marker, { force: true })
    }
    await waitFor('the status shows warming after the hook releases the prompt', async () =>
      (await s.status(h)).cacheWarming !== undefined, 20_000)
    await observe(NO_LOSS_ON_RETURN_MS)
    assert.notEqual((await s.status(h)).cacheWarming, undefined, 'warming stays in status')
    assert.ok(await flamesMatch(page, 'sess-H', true), 'both flames return')
    assert.ok(await stopMatches(page, true), 'warming Stop returns')
    assert.ok(containsSession(await s.warmList(), h), 'H returns to the list')
    assert.ok(!s.stub.journal.slice(before).some((entry) => entry.lastUser === HELD_PROMPT),
      'handled input reaches no model turn')
  })
})
