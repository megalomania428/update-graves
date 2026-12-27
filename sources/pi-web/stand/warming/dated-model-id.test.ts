// 20261214-01-warming-sessions, check I1: a dated model id from the provider that the
// registry lacks shows the name of the selected model of the same provider.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  boot, dialogText, openPalette, openSession, waitFor, withBrowser, type Entry
} from '../lib/stand.ts'

void test('a dated model id shows the name of the selected model', async () => {
  const s = await boot()
  await withBrowser(s, async (page) => {
    s.stub.dated = true
    const I = await s.freshSession('I', 'plain for i1')
    const models = s.entries(I).filter((entry) => entry.type === 'message' &&
      entry.message?.role === 'assistant').map((entry) => `${String(entry.message.provider)}/${String(entry.message.model)}`)
    assert.ok(models.length > 0 && models.every((model) => model === 'anthropic/fake-model-20991231'),
      `pi records the dated id in the assistant message: ${JSON.stringify(models)}`)
    await waitFor('I warms', async () => (await s.status(I)).cacheWarming !== undefined)
    const rowOf = async (): Promise<Entry | undefined> =>
      (await s.warmList()).find((item) => item.sessionId === I.id)
    const first = await rowOf()
    assert.ok(first?.model?.id === 'fake-model' && first?.model?.name === 'Fake Claude',
      `the list row shows the selected model with its name: ${JSON.stringify(first?.model)}`)
    await openSession(page, 'p1', 'sess-I')
    await openPalette(page, 'Cache warming')
    await waitFor('the row of I in the window', async () => (await dialogText(page)).includes('sess-I'))
    const text = await dialogText(page)
    assert.ok(text.includes('Fake Claude') && !text.includes('20991231'),
      `the window shows the name of the model, not the dated id: ${text}`)
    // The next refresh answers with the dated id again; the row must keep the name.
    const refreshes = s.warmCount(I)
    await waitFor('the next refresh of I', () => s.warmCount(I) > refreshes)
    const again = await rowOf()
    assert.equal(again?.model?.name, 'Fake Claude', `the row keeps the name: ${JSON.stringify(again?.model)}`)
    await s.api('POST', `/sessions/${encodeURIComponent(I.id)}/cache-warming/stop`, { cwd: I.cwd })
  })
})
