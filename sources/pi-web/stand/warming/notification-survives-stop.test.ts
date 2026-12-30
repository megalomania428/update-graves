// Source: 20261214-01-warming-sessions, E1.
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  boot, checkReply, observe, openSession, sessionRoute, waitFor, withBrowser,
  type Entry, type Session, type Stand
} from '../lib/stand.ts'
import { promptStop, waitWarmStatus } from './activity.ts'
import { STOP_WARMING, stopApi, stopByClick, waitWarm, withRefreshedStatus } from './helpers.ts'

const NOTICE_SAMPLES = 14
const NOTICE_SAMPLE_MS = 1_000
const NOTICE = 'stand notice'

async function inbox (s: Stand, session: Session): Promise<Entry> {
  const reply = await s.api('GET', sessionRoute(session,
    `/notifications?cwd=${encodeURIComponent(session.cwd)}`))
  checkReply(reply, `read inbox of ${session.id}`)
  assert.ok(Array.isArray(reply.body.notifications))
  return reply.body
}

function findNotice (received: Entry): Entry | undefined {
  return (received.notifications as Entry[]).find((entry) => entry.message === NOTICE)
}

async function sendNotice (s: Stand, session: Session): Promise<void> {
  const reply = await s.api('POST', sessionRoute(session, '/commands/run'), {
    cwd: session.cwd, text: '/stand-notify'
  })
  checkReply(reply, `run the notice command in ${session.id}`)
  await waitFor('the extension notice enters the inbox', async () =>
    findNotice(await inbox(s, session)), 10_000)
}

void test('an extension notice survives stopping and reopening each runtime', async () => {
  const s = await boot(['p1'], (root) => {
    const dir = join(root, 'agent', 'extensions')
    mkdirSync(dir)
    copyFileSync(new URL('../extensions/stand-notify.ts', import.meta.url),
      join(dir, 'stand-notify.ts'))
    return {}
  })
  await withBrowser(s, async (page) => {
    const n = await s.freshSession('N', 'plain for e1', 'p1', 20_000)
    await waitWarmStatus(s, n)
    await openSession(page, 'p1', 'sess-N')
    await sendNotice(s, n)
    await withRefreshedStatus(page, s, n,
      (state) => state.sessionId === n.id && state.cacheWarming === undefined, async () => {
        const warmingStop = promptStop(page).and(page.locator('.cache-warming'))
        await warmingStop.waitFor({ timeout: 30_000 })
        await stopByClick(page, s, n, warmingStop, 10_000)
        for (let sample = 1; sample <= NOTICE_SAMPLES; sample += 1) {
          await observe(NOTICE_SAMPLE_MS)
          assert.ok(findNotice(await inbox(s, n)), `N retains the notice at sample ${sample}`)
        }
      }, STOP_WARMING)
    const state = await s.status(n)
    assert.equal(state.sessionId, n.id)
    assert.equal(state.cacheWarming, undefined, 'N is open again without warming')
    const received = await inbox(s, n)
    const notice = findNotice(received)
    assert.ok(typeof notice?.id === 'string' && notice.id !== '')
    assert.ok(typeof received.daemonInstanceId === 'string' && received.daemonInstanceId !== '')
    const dismissed = await s.api('POST', sessionRoute(n, '/notifications/dismiss'), {
      cwd: n.cwd, daemonInstanceId: received.daemonInstanceId, notificationId: notice.id
    })
    assert.equal(dismissed.status, 200, JSON.stringify(dismissed.body))
    assert.equal(findNotice(await inbox(s, n)), undefined, 'the notice was dismissed normally')

    const m = await s.freshSession('M', 'plain for e1b', 'p1', 20_000)
    await waitWarmStatus(s, m)
    await sendNotice(s, m)
    await waitWarm(s, m, 60_000)
    assert.equal(await stopApi(s, m), true, 'stop M through the list API')
    assert.ok(findNotice(await inbox(s, m)), 'M retains the notice immediately after stop')
    assert.equal((await s.status(m)).sessionId, m.id, 'status opens M again')
    assert.ok(findNotice(await inbox(s, m)), 'M retains the notice after reopening')
  })
})
