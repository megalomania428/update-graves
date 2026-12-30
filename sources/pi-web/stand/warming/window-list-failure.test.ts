// Source: 20261214-01-warming-sessions, S12.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { boot, observe, type Entry } from '../lib/stand.ts'
import { dialog, stopApi, waitWarm, warmRow } from './helpers.ts'
import { isListUrl, waitWindowRow, withEmptyWindow } from './window.ts'

const FAILED_LIST_WINDOW_MS = 25_000
const BURST_WINDOW_MS = 100
const STABLE_PERIOD_MS = 15_000
const EVENTS_PATH = '/api/machines/local/events'

function peakGets (timestamps: readonly number[]): number {
  return Math.max(0, ...timestamps.map((start) =>
    timestamps.filter((at) => at >= start && at < start + BURST_WINDOW_MS).length))
}

void test('list retries follow warming frames and the open window recovers', async () => {
  console.log('S12 start')
  let failing = false
  let failed = 0
  const timestamps: number[] = []
  const attempts: Array<{ requestId: string, time: number }> = []
  const responses = new Map<string, number>()
  const frames: Array<{ time: number, sessionId: string }> = []
  const printTrace = (warmRequests: number): void => {
    console.log('S12 total: %d HTTP 503s, %d warm requests, peak %d GETs in 100 ms',
      failed, warmRequests, peakGets(timestamps))
    console.log('S12 trace: %j', { timestamps, attempts, frames, responses: Array.from(responses) })
  }
  const s = await boot().catch((error: unknown) => {
    printTrace(0)
    throw error
  })
  await withEmptyWindow(s, async (page) => {
    failing = true
    const e = await s.freshSession('E', 'warm E while the list fails', 'p1', 20_000)
    await waitWarm(s, e)
    const error = dialog(page).locator('.dialog-error')
    await error.waitFor({ timeout: 15_000 })
    assert.equal(await warmRow(page, 'sess-E').count(), 0, 'no row while list requests fail')
    const warmsBefore = s.warmCount(e)
    const failedBefore = failed
    await observe(FAILED_LIST_WINDOW_MS)
    const warms = s.warmCount(e) - warmsBefore
    const failures = failed - failedBefore
    console.log('S12 window: %d HTTP 503s, %d warm updates; peak %d GETs in 100 ms so far',
      failures, warms, peakGets(timestamps))
    assert.ok(await error.isVisible(), 'the error stays visible during the outage')
    failing = false
    await waitWindowRow(page, 'sess-E', 30_000)
    assert.equal(await error.count(), 0, 'a successful response clears the error')
    const stable = timestamps.length
    await observe(STABLE_PERIOD_MS)
    assert.equal(timestamps.length, stable, 'no repeat GET after recovery')
    assert.equal(attempts.length, timestamps.length, 'Chromium sees every routed list GET')
    assert.equal(attempts.filter(({ requestId }) => responses.get(requestId) === 503).length,
      failed, 'Chromium sees every injected 503')
    const ordered = attempts.slice().sort((a, b) => a.time - b.time)
    const available = frames.filter((frame) => frame.sessionId === e.id)
      .sort((a, b) => a.time - b.time)
    for (const [index, retry] of ordered.entries()) {
      const previous = ordered[index - 1]
      if (previous === undefined || responses.get(previous.requestId) !== 503) continue
      // The application may process a frame one request after the browser receives it.
      const earliest = ordered[index - 2]?.time ?? previous.time
      let frame = available.shift()
      while (frame !== undefined && frame.time < earliest) frame = available.shift()
      assert.ok(frame !== undefined && frame.time < retry.time,
        `GET at ${retry.time} after failed GET at ${previous.time} has no unused E status ` +
        `received after ${earliest}`)
    }
    assert.equal(await stopApi(s, e), true, 'final stop of E')
  }, async (page) => {
    // Keep requests and frames on Chromium's clock, not the route callback's clock.
    const cdp = await page.context().newCDPSession(page)
    const sockets = new Set<string>()
    const host = new URL(s.base).host
    cdp.on('Network.webSocketCreated', ({ requestId, url: address }) => {
      const url = new URL(address)
      if (url.host === host && url.pathname === EVENTS_PATH) sockets.add(requestId)
    })
    cdp.on('Network.webSocketFrameReceived', ({ requestId, timestamp, response }) => {
      if (!sockets.has(requestId)) return
      const { opcode, payloadData } = response
      if (opcode !== 1 && opcode !== 2) return
      const text = opcode === 2 ? Buffer.from(payloadData, 'base64').toString('utf8') : payloadData
      const event: Entry = JSON.parse(text)
      const rawId: unknown = event?.status?.sessionId
      if (event?.type === 'status.update' && typeof rawId === 'string' &&
        event.status.cacheWarming != null) {
        frames.push({ time: timestamp, sessionId: rawId })
      }
    })
    cdp.on('Network.requestWillBeSent', ({ requestId, timestamp, request }) => {
      if (request.method === 'GET' && isListUrl(new URL(request.url), s)) {
        attempts.push({ requestId, time: timestamp })
      }
    })
    cdp.on('Network.responseReceived', ({ requestId, response }) => {
      if (isListUrl(new URL(response.url), s)) responses.set(requestId, response.status)
    })
    await cdp.send('Network.enable')
    await page.route((url) => isListUrl(url, s), async (route) => {
      if (route.request().method() !== 'GET') return await route.continue()
      timestamps.push(performance.now())
      if (!failing) return await route.continue()
      failed += 1
      await route.fulfill({ status: 503, json: { error: 'daemon restarting' } })
    })
  }).finally(() => {
    const warmRequests = s.stub.journal.filter((entry) => entry.kind === 'warm').length
    printTrace(warmRequests)
  })
})
