// 20261215-01-web-async-children, scenario 11: the real compact_context of an
// asynchronous child that has earlier turns.
// cspell:ignore REALCOMPACT
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  COMPACT_CONTEXT, guard, jsonLines, observe, sessionStatus, waitFor, webBoot, type Entry
} from '../lib/stand.ts'
import { answersOf, childrenOf, launch, ledgerOf, parentIdle } from '../lib/runs.ts'
import { REAL_AGENTS, stoppedNotices } from './helpers.ts'

// A fifth notice would follow the settle delay of pi-web (1 s) and the continuation
// turn; three settle delays leave room for it.
const FIFTH_NOTICE_WINDOW_MS = 3000

const compactionAt = (entries: Entry[]): number => entries.findIndex((entry) => entry.type === 'compaction')
const continuationAt = (entries: Entry[]): number => entries.findIndex((entry) =>
  entry.type === 'custom_message' && entry.customType === 'compact-context')

void test('the real compact_context of a child belongs to the request of its turn', async () => {
  const s = await webBoot({ compaction: 100, extensions: [COMPACT_CONTEXT], agents: REAL_AGENTS })
  await guard(s, async () => {
    await s.send(launch({ agent: 'web-real', task: 'REAL#0 first task' }))
    await waitFor('the first notice', () => stoppedNotices(s)[0])
    const child = (await childrenOf(s))[0]
    const childId = String(child.id)
    const childFile = String(child.path)
    assert.match(String(stoppedNotices(s)[0].lastUser), /--- SUBSESSION REPORT:/)
    const turn = async (message: string, count: number): Promise<void> => {
      await parentIdle(s)
      await s.send(`CONTINUE#${childId} ${message}`)
      await waitFor(`notice ${count}`, () => stoppedNotices(s).length >= count)
    }
    await turn('second turn', 2)
    await turn('third turn', 3)
    await turn('REALCOMPACT compact the context now', 4)
    // The continuation turn has ended once its report follows the continuation message
    // and the child is idle.
    await waitFor('the continuation turn of the child to end', async () => {
      const entries = jsonLines(childFile)
      const continuation = continuationAt(entries)
      const last = entries.map((entry, index) => ({ entry, index }))
        .filter(({ entry }) => entry.customType === 'pi-web.subsession.report').at(-1)
      return continuation > 0 && last !== undefined && last.index > continuation &&
        (await sessionStatus(s, childId)).isStreaming === false
    })
    await observe(FIFTH_NOTICE_WINDOW_MS)
    const all = stoppedNotices(s)
    assert.equal(all.length, 4, `one notice for the request that carried the compaction: ${all.length}`)
    const last = String(all[3].lastUser)
    assert.match(last, /--- SUBSESSION REPORT: [0-9a-f-]+ ---\npi-subagents run [^ ]+: web-real completed/)
    assert.match(last, /WORKER_DONE for Context compaction requested via compact_context has finished/,
      'the notice carries the output of the continuation turn')
    const entries = jsonLines(childFile)
    const compaction = compactionAt(entries)
    assert.ok(compaction > 0, 'Pi compacted the child session')
    const continuation = continuationAt(entries)
    assert.ok(continuation > compaction, 'the continuation message follows the compaction')
    const reports = entries.map((entry, index) => ({ entry, index }))
      .filter(({ entry }) => entry.customType === 'pi-web.subsession.report')
    assert.ok((reports.at(-1)?.index ?? -1) > continuation,
      'the last report was written after the continuation turn')
    const ledger = ledgerOf(s, childId)
    assert.equal(ledger.lastTurn.outcome, 'completed')
    assert.equal(ledger.lastTurn.requestIds.length, 1, 'the continuation turn belongs to the request')
    const workerCalls = answersOf(s, 'worker')
    assert.ok(workerCalls.some((line) => Array.isArray(line.content) && line.content.some((part: Entry) =>
      part.type === 'toolCall' && part.name === 'compact_context')), 'the child called the real compact_context')
    assert.ok(workerCalls.some((line) =>
      String(line.lastUser).includes('Context compaction requested via compact_context has finished')),
    'the continuation turn ran')
  })
})
