// 20261223-01-run-activity, scenario 1: the status names the open tool of a running child
// and none after it, in pi-web and in a terminal Pi; in pi-web also with the parent closed
// and with the child closed.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bothModes, observe, rpc, waitFor, type Entry, type WebStand } from '../lib/stand.ts'
import {
  awaitEvent, ledgerOf, release, spawnOwned, stopRuntime, type OwnedChild
} from '../lib/runs.ts'
import { RUN_END_LIMIT_MS, details, readActivity, resumeOwned } from './helpers.ts'

// A close of the parent that reached the tool of the child would end it at once, and the
// file is written at the end of a tool; the window of the original scenario is kept.
const CLOSED_PARENT_WINDOW_MS = 1000

const hasBash = (record: Entry): boolean => record.openToolCalls.some((call: Entry) => call.name === 'bash')

async function closedRuntimes (s: WebStand, first: OwnedChild): Promise<void> {
  const child = await resumeOwned(s, first, 'BASH_SLEEP#t2 second')
  await waitFor('the open bash in the activity file', () => {
    const record = readActivity(s, child.ref)
    return record !== undefined && record.runId === ledgerOf(s, child.ref).runId &&
      record.runId === child.runId && hasBash(record)
  })
  await stopRuntime(s)
  await observe(CLOSED_PARENT_WINDOW_MS)
  const closedParent = readActivity(s, child.ref)
  assert.ok(closedParent !== undefined && hasBash(closedParent), 'the file shows the open bash while the parent is closed')
  const turnsWhileOpen = closedParent.turnCount
  release(s, 't2')
  const ended = await waitFor('the end of the command in the file', () => {
    const record = readActivity(s, child.ref)
    return record !== undefined && record.openToolCalls.length === 0 &&
      record.turnCount > turnsWhileOpen && record
  }, RUN_END_LIMIT_MS)
  assert.ok(ended.toolCount >= 1)
  await s.send('STORE# reopen')
  await awaitEvent(s, child.runId, RUN_END_LIMIT_MS)
  const { activity } = await details(s, child.ref)
  const file = readActivity(s, child.ref)
  assert.ok(file !== undefined, 'the activity file is kept')
  assert.equal(activity.turnCount, file.turnCount)
  assert.equal(activity.toolCount, file.toolCount)
  assert.equal(activity.openTools, file.openToolCalls.length)
  assert.equal(activity.lastActivityAt, new Date(file.lastActivityAt).toISOString())
  assert.deepEqual(activity.tokens, file.tokens)
  assert.equal(activity.currentTool, undefined)
  await stopRuntime(s, child.ref)
  const activeClosed = await s.active()
  const closed = await details(s, child.ref)
  assert.equal(closed.activity.session, 'closed')
  assert.equal(closed.activity.currentTool, undefined)
  assert.equal(await s.active(), activeClosed, 'status did not open the closed child')
}

void test('the status names the open tool of a running child', async () => {
  await bothModes('current tool', async (s) => {
    const child = await spawnOwned(s, 'BASH_SLEEP#t1 first')
    const { activity: during } = await waitFor('the open bash in the activity', async () => {
      const found = await details(s, child.ref)
      return found.activity?.currentTool === 'bash' && found
    })
    assert.equal(during.currentTool, 'bash')
    assert.ok(during.currentToolStartedAt, 'the start of the tool is given')
    assert.ok(during.lastActivityAt, 'the last activity is given')
    assert.ok(Date.parse(during.lastActivityAt) >= Date.parse(during.currentToolStartedAt),
      'the last activity is not before the start of the tool')
    assert.ok(during.openTools >= 1)
    assert.ok(during.tokens.cacheRead > 0 && during.tokens.cacheWrite > 0,
      'the live activity counts the cache tokens of the provider')
    if (s.mode === 'web') assert.equal(during.session, 'running')
    const status = await rpc(s, 'status', { id: child.ref })
    assert.equal(typeof status.data.text, 'string', 'the status has a text')
    release(s, 't1')
    await awaitEvent(s, child.runId, RUN_END_LIMIT_MS)
    const { activity: after } = await details(s, child.ref)
    assert.equal(after.currentTool, undefined)
    assert.equal(after.currentToolStartedAt, undefined)
    assert.ok(after.toolCount >= 1, `toolCount ${String(after.toolCount)}`)
    assert.ok(after.turnCount >= 1, `turnCount ${String(after.turnCount)}`)
    const { input, output } = after.tokens
    assert.ok(typeof input === 'number' && typeof output === 'number', `numbers of tokens: ${String(input)}, ${String(output)}`)
    assert.equal(after.tokens.total, input + output)
    assert.ok(after.tokens.cacheRead >= during.tokens.cacheRead, 'cacheRead does not go down')
    assert.ok(after.tokens.cacheWrite >= during.tokens.cacheWrite, 'cacheWrite does not go down')
    if (s.mode === 'web') await closedRuntimes(s, child)
  })
})
