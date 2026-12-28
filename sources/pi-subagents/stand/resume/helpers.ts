import assert from 'node:assert/strict'
import {
  jsonLines, observe, sessionStatus, waitFor, type Entry, type WebStand
} from '../lib/stand.ts'
import {
  childrenOf, completionsOf, doneLines, launch, ledgerOf, notices, parentCalls
} from '../lib/runs.ts'

// An extra wake of the parent becomes an answer only some time after the event that
// caused it; the window of the settle loop of the original scenarios is kept.
const QUIET_WINDOW_MS = 700

// Waits until the parent is idle at two polls a window apart, with no answer between.
export async function quiet (s: WebStand): Promise<void> {
  let last = -1
  await waitFor('the parent to be quiet', async () => {
    const streaming = (await sessionStatus(s, s.parentId)).isStreaming
    const count = streaming === false ? parentCalls(s) : -1
    const settled = count >= 0 && count === last
    last = count
    if (!settled) await observe(QUIET_WINDOW_MS)
    return settled
  }, 90_000)
}

// Sends a launch of the parent and returns its report of the tool result.
export async function reported (s: WebStand, params: Entry): Promise<Entry> {
  const before = doneLines(s).length
  await s.send(launch(params))
  return await waitFor(`the report of ${JSON.stringify(params)}`, () => doneLines(s)[before])
}

// A first launch of a child of web-open, asynchronous or waiting, up to the end of its
// work period and of the turn of the parent for it.
export async function firstChild (s: WebStand, task: string, wait = false): Promise<Entry> {
  const known = new Set((await childrenOf(s)).map((session) => String(session.id)))
  const noticesBefore = notices(s).length
  await reported(s, { agent: 'web-open', task, ...(wait ? { async: false } : {}) })
  const child = await waitFor('the new child', async () =>
    (await childrenOf(s)).find((session) => !known.has(String(session.id))))
  const id = String(child.id)
  await waitFor('the first run of the child to complete', () =>
    ledgerOf(s, id).lastTurn?.outcome === 'completed')
  // A waiting launch leaves a completion record without a turn of the parent.
  await waitFor('the end of the first work period', () => wait
    ? completionsOf(s.parentFile, id).length > 0
    : notices(s).length > noticesBefore)
  await quiet(s)
  return child
}

export function policyEntries (file: string): Entry[] {
  return jsonLines(file).filter((entry) => entry.type === 'custom' &&
    String(entry.customType).includes('pi-subagents') && String(entry.customType).includes('policy'))
}

// The run id a ledger of a child names; another type must not turn into text.
export function runIdIn (ledger: Entry, id: string): string {
  const runId: unknown = ledger.runId
  assert.ok(typeof runId === 'string' && runId !== '', `the ledger of ${id} names a run: ${JSON.stringify(runId)}`)
  return runId
}

export function ledgerRunId (s: WebStand, id: string): string {
  return runIdIn(ledgerOf(s, id), id)
}

export function labelsOf (s: WebStand, id: string): Entry[] {
  return jsonLines(s.parentFile).filter((entry) => entry.type === 'custom' &&
    entry.customType === 'pi-web.subsession.label' && entry.data?.sessionId === id)
}
