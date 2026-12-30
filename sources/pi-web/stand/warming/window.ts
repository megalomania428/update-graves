import assert from 'node:assert/strict'
import { type Page, type Request } from 'playwright'
import { waitFor, withBrowser, type Entry, type Stand } from '../lib/stand.ts'
import { dialog, openWarming, warmRow } from './helpers.ts'

const LIST_PATH = '/api/machines/local/sessions/cache-warming'

export function isListUrl (url: URL, s: Stand): boolean {
  return url.origin === s.base && url.pathname === LIST_PATH
}

export async function listReply (request: Request): Promise<Entry[]> {
  const response = await request.response()
  assert.ok(response?.ok(), `list HTTP ${String(response?.status())}`)
  const body: Entry = await response.json()
  assert.ok(Array.isArray(body.sessions), 'list response has sessions')
  return body.sessions
}

export async function withEmptyWindow (s: Stand,
  body: (page: Page, requests: Request[]) => Promise<void>,
  instrument?: (page: Page) => Promise<void>): Promise<void> {
  const requests: Request[] = []
  await withBrowser(s, async (page) => {
    const initial = await waitFor('the page requests its initial warming list', () => requests[0])
    assert.deepEqual(await listReply(initial), [])
    await openWarming(page)
    await waitFor('the open dialog loads an empty warming list', async () =>
      await dialog(page).getByText('No session is warming its prompt cache.').isVisible())
    assert.equal(await dialog(page).count(), 1)
    assert.equal(await dialog(page).locator('.row').count(), 0)
    assert.equal(await dialog(page).locator('.dialog-error').count(), 0)
    await body(page, requests)
  }, async (page) => {
    page.on('request', (request) => {
      if (request.method() === 'GET' && isListUrl(new URL(request.url()), s)) {
        requests.push(request)
      }
    })
    await instrument?.(page)
  })
}

export async function waitWindowRow (page: Page, name: string,
  timeout = 15_000): Promise<void> {
  const rows = warmRow(page, name)
  await rows.first().waitFor({ timeout })
  assert.equal(await rows.count(), 1, `one row for ${name} without reopening`)
}
