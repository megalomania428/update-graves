// 20261214-01-warming-sessions, check S3.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { boot, observe, openSession, row, waitFor, withBrowser } from '../lib/stand.ts'
import { clickSessionPost, noNewWarmUsage, STOP_WARMING, stopByClick } from './helpers.ts'

const NO_WARM_STOP_AFTER_ABORT_MS = 2_000

void test('Stop at the prompt stops warming or aborts live work', async () => {
  const s = await boot()
  await withBrowser(s, async (page) => {
    const B = await s.freshSession('B', 'plain for B')
    await openSession(page, 'p1', 'sess-B')
    const flame = row(page, 'sess-B').locator('.cache-warming-indicator')
    await flame.waitFor()
    const stop = page.locator('prompt-editor .stop-button')
    const warming = page.locator('prompt-editor .stop-button.cache-warming')
    await warming.waitFor()
    assert.ok(await warming.isEnabled(), 'warming Stop is enabled')
    assert.ok(await warming.locator('svg path').count() > 0, 'warming Stop has a flame')
    assert.match(await warming.getAttribute('title') ?? '', /cache warming/i)
    await stopByClick(page, s, B, warming)
    await row(page, 'sess-B').waitFor()
    await flame.waitFor({ state: 'detached' })
    await noNewWarmUsage(s, B)
    const A = await s.freshSession('A', 'plain for A')
    await openSession(page, 'p1', 'sess-A')
    await s.send(A, 'SLOW please')
    await waitFor('the held provider reply for A', async () =>
      s.stub.held() === 1 && (await s.status(A)).isStreaming === true)
    const abort = page.locator('prompt-editor .stop-button:not(.cache-warming):enabled')
    await abort.waitFor()
    assert.ok(await stop.isEnabled(), 'ordinary Stop is enabled')
    assert.equal(await warming.count(), 0, 'ordinary Stop has no warming class')
    let warmStops = 0
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith(STOP_WARMING)) {
        warmStops += 1
      }
    })
    await clickSessionPost(page, s, A, '/abort', abort)
    await waitFor('A stops streaming and the held reply closes', async () =>
      (await s.status(A)).isStreaming === false && s.stub.held() === 0)
    await observe(NO_WARM_STOP_AFTER_ABORT_MS)
    assert.equal(warmStops, 0, 'ordinary Stop made no cache-warming stop call')
  })
})
