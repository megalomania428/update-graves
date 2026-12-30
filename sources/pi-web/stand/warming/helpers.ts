// cspell:ignore askid
import assert from 'node:assert/strict'
import { type Locator, type Page, type Request, type Response } from 'playwright'
import {
  checkReply, observe, openPalette, sessionRoute, waitFor,
  type Entry, type Session, type Stand
} from '../lib/stand.ts'

export const STOP_WARMING = '/cache-warming/stop'
const STOP_ATTEMPTS = 5
const NO_USAGE_AFTER_STOP_MS = 30_000
const ANSWERS = 'The user submitted answers to your questions.'

export function dialog (page: Page): Locator {
  return page.locator('cache-warming-dialog')
}

export function warmRow (page: Page, name: string): Locator {
  return dialog(page).locator('.row').filter({ has: page.getByText(name, { exact: true }) })
}

export function projectFlame (page: Page, name: string): Locator {
  const label = page.locator('.workspace-primary-label').and(page.getByText(name, { exact: true }))
  return page.locator('.workspace-primary').filter({ has: label })
    .locator('.cache-warming-indicator')
}

export async function openWarming (page: Page): Promise<void> {
  await openPalette(page, 'Cache warming')
  await dialog(page).waitFor()
}

export async function closeWarming (page: Page): Promise<void> {
  await dialog(page).locator('.close-button').click()
  await dialog(page).waitFor({ state: 'detached' })
}

export async function waitWarm (s: Stand, session: Session, timeout?: number): Promise<void> {
  await waitFor(`warming at ${session.id}`, async () =>
    containsSession(await s.warmList(), session), timeout)
}

export function containsSession (items: Entry[], session: Session): boolean {
  return items.some((item) => item.sessionId === session.id)
}

export async function stopApi (s: Stand, session: Session): Promise<boolean> {
  const reply = await s.api('POST', sessionRoute(session, STOP_WARMING), { cwd: session.cwd })
  checkReply(reply, `stop warming ${session.id}`)
  assert.equal(typeof reply.body.stopped, 'boolean')
  return reply.body.stopped === true
}

export async function stopAll (s: Stand): Promise<void> {
  let attempts = 0
  await waitFor('an empty warming list after stopping its sessions', async () => {
    const list = await s.warmList()
    if (list.length === 0) return true
    assert.ok(attempts < STOP_ATTEMPTS, `still warming: ${JSON.stringify(list)}`)
    attempts += 1
    for (const entry of list) await stopApi(s, { id: entry.sessionId, cwd: entry.cwd })
    return false
  })
}

export async function noNewWarmUsage (s: Stand, session: Session): Promise<void> {
  const before = s.warmCount(session)
  await observe(NO_USAGE_AFTER_STOP_MS)
  assert.equal(s.warmCount(session), before, `no new warm usage in ${session.id}`)
}

export function isSessionRequest (request: Request, s: Stand, session: Session,
  method: string, suffix: string): boolean {
  const url = new URL(request.url())
  return request.method() === method && url.origin === s.base &&
    url.pathname === `/api/machines/local${sessionRoute(session, suffix)}`
}

function watchRefreshedStatus (page: Page, s: Stand, session: Session,
  matches: (status: Entry) => boolean, postSuffix: string): {
    matched: () => boolean
    close: () => void
  } {
  const requests = new WeakSet<Request>()
  let after = false
  let matched = false
  const onRequest = (request: Request): void => {
    if (after) requests.add(request)
  }
  const onResponse = (response: Response): void => {
    if (!response.ok()) return
    const request = response.request()
    if (isSessionRequest(request, s, session, 'POST', postSuffix)) after = true
    if (requests.has(request) && isSessionRequest(request, s, session, 'GET', '/status')) {
      void response.json().then((status: Entry) => { matched ||= matches(status) }).catch(() => {})
    }
  }
  page.on('request', onRequest)
  page.on('response', onResponse)
  return {
    matched: () => matched,
    close: () => {
      page.off('request', onRequest)
      page.off('response', onResponse)
    }
  }
}

export async function withRefreshedStatus (page: Page, s: Stand, session: Session,
  matches: (status: Entry) => boolean, action: () => Promise<void>,
  postSuffix: string): Promise<void> {
  const probe = watchRefreshedStatus(page, s, session, matches, postSuffix)
  try {
    await action()
    await waitFor('the page obtains the expected status after the operation', probe.matched, 20_000)
  } finally {
    probe.close()
  }
}

// Runs the action, then waits for a refresh of the selected session which the page starts
// after it: the status that this very refresh read holds the question, and the refresh
// ran to its end on the same selection, the snapshot applied or skipped as identical.
export async function withSelectedRefresh (page: Page, session: Session, id: string,
  action: () => Promise<void>): Promise<void> {
  const probe = await page.locator('pi-web-app').evaluateHandle((app, expected) => {
    interface Status { pendingAsk?: { askId?: string } }
    type Refresh = () => Promise<void>
    const { sessions } = app as HTMLElement & {
      sessions: {
        api: { status: (ref: { id: string }, machineId?: string) => Promise<Status> }
        selectionSeq: number
        getState: () => { selectedSession?: { id: string } }
        selectedSessionRefreshes: { request: (key: string, refresh: Refresh) => Promise<void> }
      }
    }
    const coordinator = sessions.selectedSessionRefreshes
    const request = coordinator.request
    const state = {
      armed: false,
      matched: false,
      restore: (): void => { coordinator.request = request }
    }
    const observed = (refresh: Refresh): Refresh => async () => {
      if (!state.armed) return await refresh()
      const api = sessions.api
      const selection = sessions.selectionSeq
      let status: Promise<Status> | undefined
      // A refresh reads the status before its first await, so the swapped api sees the
      // call of this refresh and of no other.
      sessions.api = {
        ...api,
        status: async (ref, machineId) => {
          const result = api.status(ref, machineId)
          if (ref.id === expected.session) status = result
          return await result
        }
      }
      let run: Promise<void>
      try {
        run = refresh()
      } finally {
        sessions.api = api
      }
      void run.then(async () => {
        const read = await status
        if (read?.pendingAsk?.askId === expected.ask && selection === sessions.selectionSeq &&
          sessions.getState().selectedSession?.id === expected.session) state.matched = true
      }).catch(() => {})
      return await run
    }
    coordinator.request = async function (key, refresh) {
      return await request.call(this, key, observed(refresh))
    }
    return state
  }, { session: session.id, ask: id })
  try {
    await action()
    await probe.evaluate((state) => { state.armed = true })
    await waitFor(`a refresh of ${session.id} that reads the question ${id}`,
      async () => await probe.evaluate((state) => state.matched), 20_000)
  } finally {
    await probe.evaluate((state) => state.restore())
    await probe.dispose()
  }
}

export async function clickSessionPost (page: Page, s: Stand, session: Session,
  suffix: string, button: Locator, timeout?: number): Promise<Response> {
  const [response] = await Promise.all([
    page.waitForResponse((r) =>
      isSessionRequest(r.request(), s, session, 'POST', suffix), { timeout }),
    button.click()
  ])
  assert.ok(response.ok(), `${suffix} for ${session.id}: HTTP ${response.status()}`)
  return response
}

export async function stopByClick (page: Page, s: Stand, session: Session,
  button: Locator, timeout?: number): Promise<void> {
  const response = await clickSessionPost(page, s, session, STOP_WARMING, button, timeout)
  const body: Entry = await response.json()
  assert.equal(body.stopped, true, `stop ${session.id}: ${JSON.stringify(body)}`)
}

export async function forkLast (s: Stand, session: Session): Promise<Session> {
  const run = await s.api('POST', sessionRoute(session, '/commands/run'), {
    cwd: session.cwd, text: '/fork'
  })
  checkReply(run, 'run /fork')
  assert.ok(Boolean(run.body.requestId) && run.body.options?.length > 0, 'fork offers a choice')
  const reply = await s.api('POST', sessionRoute(session, '/commands/respond'), {
    cwd: session.cwd, requestId: run.body.requestId, value: run.body.options.at(-1).value
  })
  assert.equal(reply.status, 200, JSON.stringify(reply.body))
  const id = reply.body.session?.id
  assert.ok(typeof id === 'string' && id !== '' && id !== session.id, 'fork has a new id')
  return { id, cwd: session.cwd }
}

export function askForm (page: Page): Locator {
  return page.locator('ask-user-card article.open-card')
}

export async function askId (s: Stand, session: Session): Promise<string | undefined> {
  const id = (await s.status(session)).pendingAsk?.askId
  return typeof id === 'string' && id !== '' ? id : undefined
}

export async function assertVisibleAsk (page: Page, id: string): Promise<void> {
  await page.locator('pi-web-app').evaluate(async (el) => {
    await (el as HTMLElement & { updateComplete: Promise<boolean> }).updateComplete
  })
  await page.locator('chat-view').first().evaluate(async (el) => {
    await (el as HTMLElement & { updateComplete: Promise<boolean> }).updateComplete
  })
  assert.ok(await askForm(page).isVisible(), 'the open form is visible in the refreshed page')
  const card = page.locator('ask-user-card').filter({ has: page.locator('article.open-card') })
  const actual = await card.evaluate((el) => (el as HTMLElement & { ask?: Entry }).ask?.askId)
  assert.equal(actual, id, 'the visible form has the expected question id')
}

export async function submitAnswer (page: Page, s: Stand, session: Session, id: string,
  label: 'Postgres' | 'MySQL'): Promise<void> {
  const value = label === 'Postgres' ? 'pg' : 'my'
  const answered = `  Answered: selected ${value}`
  const before = s.stub.journal.length
  const card = page.locator('ask-user-card').filter({ has: page.locator('article.open-card') })
  await card.locator('.option-label', { hasText: label }).click()
  const reply = await clickSessionPost(page, s, session, '/ask/submit',
    card.locator('.primary-action'))
  assert.equal(reply.request().postDataJSON().askId, id)
  assert.equal((await reply.json()).result, 'closed')
  await waitFor(`the answer ${label} reaching the model`, () =>
    s.stub.journal.slice(before).some((entry) => {
      const lines = String(entry.lastUser).split('\n')
      const question = lines.indexOf('- q1: Which database?')
      return entry.kind === 'plain' && entry.stream === true && lines[0] === ANSWERS &&
        question > 0 && lines[question + 1] === answered
    }), 20_000)
}
