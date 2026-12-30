// Source: 20261214-01-warming-sessions, H1.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  boot, dialogText, observe, openSession, sessionRoute, waitFor, withBrowser, type Entry
} from '../lib/stand.ts'
import { waitWarmStatus } from './activity.ts'
import { openWarming, warmRow } from './helpers.ts'

const OLD_MODEL_WINDOW_MS = 20_000
const MODEL_SAMPLE_MS = 500
const WINDOW_SETTLE_MS = 3_000
// A row that lists M later than this after the new status is too late.
const NEW_ROW_SETTLE_MS = 1_500
const WINDOW_B_MS = 30_000
const NEW_PROMPT = 'new request on B'

void test('the list and open window describe the model of the warming request', async () => {
  const s = await boot()
  await withBrowser(s, async (page) => {
    const m = await s.freshSession('M', 'plain for h1', 'p1', 20_000)
    const rowOf = async (): Promise<Entry | undefined> =>
      (await s.warmList()).find((entry) => entry.sessionId === m.id)
    await waitWarmStatus(s, m)
    assert.equal((await rowOf())?.model?.id, 'fake-model', 'the list first shows model A')
    await openSession(page, 'p1', 'sess-M')
    await openWarming(page)
    await warmRow(page, 'sess-M').getByText('p1 · Fake Claude', { exact: true })
      .waitFor({ timeout: 15_000 })
    assert.ok(!(await dialogText(page)).includes('Fake Claude B'), 'the window first shows A')
    const changed = await s.api('POST', sessionRoute(m, '/model'), {
      cwd: m.cwd, provider: 'anthropic', modelId: 'fake-model-b'
    })
    assert.equal(changed.status, 200, JSON.stringify(changed.body))
    assert.equal((await s.status(m)).model?.id, 'fake-model-b', 'B selected without a prompt')
    const seen: Array<string | undefined> = []
    const end = performance.now() + OLD_MODEL_WINDOW_MS
    do {
      const entry = await rowOf()
      seen.push(entry === undefined ? 'none' : entry.model?.id)
      await observe(MODEL_SAMPLE_MS)
    } while (performance.now() < end)
    assert.ok(!seen.includes('fake-model-b'), 'no old-period sample names B')
    assert.ok(seen.every((model) => model === 'fake-model' || model === 'none'),
      `the old list shows A or omits M: ${JSON.stringify(seen)}`)
    await observe(WINDOW_SETTLE_MS)
    assert.ok(!(await dialogText(page)).includes('Fake Claude B'), 'the old window does not show B before the new prompt')

    const answers = (): number => s.entries(m).filter((entry) =>
      entry.type === 'message' && entry.message?.role === 'assistant').length
    const beforeAnswers = answers()
    const beforeRequests = s.stub.journal.length
    s.stub.holdReplyTo = NEW_PROMPT
    await s.send(m, NEW_PROMPT)
    const deadline = performance.now() + 60_000
    const remaining = (): number => Math.max(0, deadline - performance.now())
    const release = await waitFor('M is streaming on B and absent from the list', async () => {
      const finish = s.stub.releaseReply
      if (finish === undefined || (await s.status(m)).isStreaming !== true) return false
      return (await rowOf()) === undefined ? finish : false
    }, remaining())
    const request = s.stub.journal.slice(beforeRequests).find((entry) =>
      entry.kind === 'plain' && entry.stream === true && entry.lastUser === NEW_PROMPT)
    assert.equal(request?.model, 'fake-model-b')
    const assertRowB = (entry: Entry | undefined): void => {
      assert.equal(entry?.model?.id, 'fake-model-b')
      assert.equal(entry?.model?.name, 'Fake Claude B')
    }
    // Observe the list across release: the first listed row must already name B.
    const firstRow = waitFor('the first listed row after M disappeared', rowOf, remaining())
      .then(assertRowB)
    release()
    const settledRow = waitFor('M finishes the B turn and is warming', async () => {
      const status = await s.status(m)
      return answers() > beforeAnswers && status.isStreaming === false &&
        status.cacheWarming !== undefined
    }, remaining()).then(async () => {
      await observe(NEW_ROW_SETTLE_MS)
      assertRowB(await rowOf())
    })
    await Promise.all([firstRow, settledRow])
    await warmRow(page, 'sess-M').getByText('p1 · Fake Claude B', { exact: true })
      .waitFor({ timeout: WINDOW_B_MS })
  })
})
