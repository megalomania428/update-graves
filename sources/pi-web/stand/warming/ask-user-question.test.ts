// 20261214-01-warming-sessions, check S6.
// cspell:ignore найдена наблюдения точка
import assert from 'node:assert/strict'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { type JSHandle, type Page } from 'playwright'
import { boot, openSession, waitFor, withBrowser, type Entry } from '../lib/stand.ts'
import {
  askForm, askId, assertVisibleAsk, dialog, isSessionRequest, openWarming, STOP_WARMING,
  submitAnswer, waitWarm, warmRow
} from './helpers.ts'

const WARM_LIMIT_MS = 40_000
const FORM_RETURN_LIMIT_MS = 10_000
const READOUT_LIMIT_MS = 12_000
const MISSING = 'точка наблюдения не найдена'

function observationLog (file: string): Entry[] {
  // Ignore a trailing partial line if the daemon is appending a record.
  const rows = readFileSync(file, 'utf8').split('\n').slice(0, -1)
    .map((line) => JSON.parse(line) as Entry)
  const problem = rows.find((row) => row.type === 'missing')
  assert.ok(problem === undefined, `${MISSING}: ${String(problem?.detail)}; log: ${file}`)
  return rows
}

function requireObservation (file: string, found: boolean, detail: string): void {
  if (found) return
  appendFileSync(file, `${JSON.stringify({ type: 'missing', detail })}\n`)
  throw new Error(`${MISSING}: ${detail}; log: ${file}`)
}

async function observeVisibleAsk (page: Page, askId: string):
Promise<JSHandle<{ closedAt?: number, visibleAt?: number }>> {
  return await page.locator('chat-view').first().evaluateHandle((view, { askId, limitMs }) => {
    const timing: { closedAt?: number, visibleAt?: number } = {}
    function closeClick (event: Event): void {
      const path = event.composedPath()
      const dialog = path.find((node): node is HTMLElement =>
        node instanceof HTMLElement && node.localName === 'cache-warming-dialog')
      if (dialog === undefined || !path.some((node) =>
        node instanceof HTMLElement && node.classList.contains('close-button'))) return
      document.removeEventListener('click', closeClick, true)
      const closedAt = Date.now()
      timing.closedAt = closedAt
      let pendingFrame = 0
      const changed = new MutationObserver(sample)
      const watched = new Set<Node>()
      function watch (root: Node | null): void {
        if (root === null || watched.has(root)) return
        watched.add(root)
        changed.observe(root, { attributes: true, childList: true, subtree: true })
      }
      function watchParents (node: Node): void {
        const root = node.getRootNode()
        watch(root)
        if (root instanceof ShadowRoot) watchParents(root.host)
      }
      function sample (): void {
        if (Date.now() > closedAt + limitMs) {
          changed.disconnect()
          cancelAnimationFrame(pendingFrame)
          return
        }
        const cards = view.shadowRoot?.querySelectorAll('ask-user-card') ?? []
        for (const card of cards) watch(card.shadowRoot)
        if (dialog?.isConnected === true && dialog.checkVisibility()) return
        for (const card of cards) {
          const ask = (card as HTMLElement & { ask?: { askId: string } }).ask
          const article = card.shadowRoot?.querySelector('article.open-card')
          if (ask?.askId === askId && article?.checkVisibility({ visibilityProperty: true }) === true &&
            article.getClientRects().length > 0) {
            timing.visibleAt = Date.now()
            changed.disconnect()
            cancelAnimationFrame(pendingFrame)
            return
          }
        }
      }
      function frame (): void {
        if (Date.now() <= closedAt + limitMs && timing.visibleAt === undefined) {
          pendingFrame = requestAnimationFrame(frame)
        }
        sample()
      }
      // A render can update the DOM between the last frame callback and the deadline.
      watchParents(dialog)
      watchParents(view)
      watch(view.shadowRoot)
      queueMicrotask(sample)
      pendingFrame = requestAnimationFrame(frame)
    }
    document.addEventListener('click', closeClick, true)
    return timing
  }, { askId, limitMs: FORM_RETURN_LIMIT_MS })
}

void test('an open question survives stopping cache warming and can be answered', async () => {
  let file = ''
  const s = await boot(['p1'], (root, webRoot) => {
    const preload = new URL('./observe-ask-reopen.mjs', import.meta.url)
    file = join(root, 'ask-reopen.jsonl')
    writeFileSync(file, '')
    return {
      NODE_OPTIONS: `--import=${preload.href}`,
      STAND_ASK_REOPEN_LOG: file,
      STAND_OBSERVER_WEB_ROOT: webRoot
    }
  })
  await withBrowser(s, async (page) => {
    requireObservation(file, observationLog(file).some((row) => row.type === 'installed'),
      'daemon preload did not install its hook')
    const C = await s.freshQuestion('C', 'ASK me something')
    await openSession(page, 'p1', 'sess-C')
    const form = askForm(page)
    await form.waitFor()
    const before = await askId(s, C)
    assert.ok(before, 'question has an id in status')
    await waitWarm(s, C)
    await waitFor('the status of C warming with its open question', async () => {
      const state = await s.status(C)
      return Boolean(state.cacheWarming) && state.pendingAsk?.askId === before
    }, WARM_LIMIT_MS)
    await assertVisibleAsk(page, before)
    await openWarming(page)
    const rows = observationLog(file)
    requireObservation(file, rows.some((row) => row.type === 'active' && row.sessionId === C.id),
      'the hook did not observe the initial active runtime for C')
    const timing = await observeVisibleAsk(page, before)
    const ack = page.waitForResponse((response) =>
      isSessionRequest(response.request(), s, C, 'POST', STOP_WARMING), { timeout: 20_000 })
    void ack.catch(() => {}) // A failed response wait is asserted before submitting the answer.
    const assertStopped = async (): Promise<void> => {
      const response = await ack
      assert.ok(response.ok(), `stop ${C.id}: HTTP ${response.status()}`)
      assert.equal((await response.json()).stopped, true, 'the exact Stop closed the old runtime')
    }
    await warmRow(page, 'sess-C').locator('button.stop').click()
    await dialog(page).locator('.close-button').click()
    try {
      await waitFor('the new runtime and visible question within 10 seconds of closing', async () => {
        // Both processes stamp the observations in the container's wall clock.
        const { closedAt, visibleAt } = await timing.jsonValue()
        const fresh = observationLog(file).slice(rows.length)
        if (closedAt === undefined || visibleAt === undefined) return false
        const deadline = closedAt + FORM_RETURN_LIMIT_MS
        const stops = fresh.filter((row) => row.type === 'stop' && row.sessionId === C.id)
        const token = stops[0]?.token
        return stops.length === 1 && typeof token === 'number' &&
          visibleAt >= closedAt && visibleAt <= deadline && fresh.some((row) =>
          row.type === 'active' && row.sessionId === C.id && row.askId === before &&
          row.afterStop === token && typeof row.at === 'number' && row.at <= deadline)
      }, READOUT_LIMIT_MS)
    } catch (error) {
      console.error('S6 observation log:', readFileSync(file, 'utf8').slice(-2000))
      // A closed runtime without the mark means the Stop bypassed the hooked method.
      await assertStopped()
      requireObservation(file, observationLog(file).slice(rows.length)
        .some((row) => row.type === 'stop' && row.sessionId === C.id),
      'the hook did not observe the Stop of C')
      throw error
    } finally {
      await timing.dispose()
    }
    await assertStopped()
    await submitAnswer(page, s, C, before, 'Postgres')
  })
})
