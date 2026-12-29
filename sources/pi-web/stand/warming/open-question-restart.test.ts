// 20261214-01-warming-sessions, check S7.
// cspell:ignore askid
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  boot, checkReply, openSession, row, sessionRoute, waitFor, withBrowser, type Entry
} from '../lib/stand.ts'
import {
  askForm, askId, assertVisibleAsk, clickSessionPost, submitAnswer, withRefreshedStatus,
  withSelectedRefresh
} from './helpers.ts'

interface Selection {
  selectionSeq: number
  lastAppliedSelectedRefresh?: { selectionSeq: number }
}

void test('open questions survive reloads and restarts, then resolve in three ways', async () => {
  const s = await boot()
  await withBrowser(s, async (page) => {
    const C = await s.freshQuestion('C', 'ASK me something')
    await openSession(page, 'p1', 'sess-C')
    const form = askForm(page)
    await form.waitFor()
    const first = await askId(s, C)
    assert.ok(first)
    await submitAnswer(page, s, C, first, 'Postgres')
    const closed = async (): Promise<boolean> => {
      const state = await s.status(C)
      return state.pendingAsk === undefined && state.isStreaming === false
    }
    await waitFor('the first answer has finished', closed)
    const next = async (text: string, previous: string): Promise<string> => {
      await s.send(C, text)
      return await waitFor(`a new question after ${text}`, async () => {
        const state = await s.status(C)
        const id = state.pendingAsk?.askId
        return state.isStreaming === false && typeof id === 'string' && id !== previous
          ? id
          : undefined
      })
    }
    const second = await next('ASK again', first)
    await form.waitFor()
    const sameAsk = (state: Entry): boolean =>
      state.pendingAsk?.askId === second
    // A cached card is not enough: the page must refresh C after the ACK.
    await withSelectedRefresh(page, C, second, async () => {
      const reload = await s.api('POST', sessionRoute(C, '/commands/run'), {
        cwd: C.cwd, text: '/reload'
      })
      checkReply(reload, 'run /reload')
      assert.equal(reload.body.type, 'done', JSON.stringify(reload.body))
    })
    await assertVisibleAsk(page, second)
    const app = page.locator('pi-web-app')
    const before = await app.evaluate((el) => (el as HTMLElement & {
      sessions: Selection
    }).sessions.selectionSeq)
    await row(page, 'sess-C').locator('.action-menu-toggle').click()
    await withRefreshedStatus(page, s, C, sameAsk, async () => {
      const reload = await clickSessionPost(page, s, C, '/reload',
        page.locator('button[title^="Reload session from disk"]').first())
      assert.equal((await reload.json()).reloaded, true)
    }, '/reload')
    // The disk reload first paints cached data, then applies the new selection's join.
    await page.waitForFunction((previous) => {
      const app = document.querySelector<HTMLElement & { sessions: Selection }>('pi-web-app')
      if (app === null) return false
      const selection = app.sessions
      return selection.selectionSeq > previous &&
        selection.lastAppliedSelectedRefresh?.selectionSeq === selection.selectionSeq
    }, before)
    await assertVisibleAsk(page, second)
    const restored = async (id: string): Promise<void> => {
      await waitFor(`restored question ${id}`, async () => await askId(s, C) === id)
    }
    await s.restartDaemon()
    await restored(second)
    await page.reload()
    await openSession(page, 'p1', 'sess-C')
    await form.waitFor()
    await submitAnswer(page, s, C, second, 'MySQL')
    await waitFor('the second answer has finished', closed)

    const third = await next('ASK third', second)
    await s.restartDaemon()
    await restored(third)
    const cancel = await s.api('POST', sessionRoute(C, '/ask/cancel'), {
      cwd: C.cwd, askId: third
    })
    assert.equal(cancel.status, 200, JSON.stringify(cancel.body))
    await waitFor('the cancelled question has closed', closed)

    const fourth = await next('ASK fourth', third)
    await s.restartDaemon()
    await restored(fourth)
    await s.turn(C, 'never mind, use sqlite')
    assert.equal(Boolean((await s.status(C)).pendingAsk), false,
      'a normal message closes the restored question')
  })
})
