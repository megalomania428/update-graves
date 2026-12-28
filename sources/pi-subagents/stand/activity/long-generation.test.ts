// 20261223-01-run-activity, scenario 2: a long generation that writes nothing to the
// session file keeps the last activity fresh, in pi-web and in a terminal Pi.
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { test } from 'node:test'
import { bothModes, observe, rpc, rpcLines, waitFor } from '../lib/stand.ts'
import { awaitEvent, release, spawnOwned } from '../lib/runs.ts'
import { RUN_END_LIMIT_MS, resumeOwned, sessionFileOf } from './helpers.ts'

// The status is taken this long after the start of the reply, past the 5 s between two
// writes of the activity file.
const STATUS_AFTER_MS = 12_000
// The last activity must be younger than this while the reply streams.
const FRESH_MS = 6000

void test('a long generation keeps the last activity fresh', async () => {
  await bothModes('long generation', async (s) => {
    const first = await spawnOwned(s, 'first quick task')
    await awaitEvent(s, first.runId)
    const file = sessionFileOf(s, first)
    assert.ok(fs.existsSync(file), `the session file exists: ${file}`)
    const child = await resumeOwned(s, first, 'STREAM_SLOW#20 slow answer')
    const started = await waitFor('the start of the slow reply', () =>
      s.auditLines().find((line) => line.event === 'stream-start'))
    const mtimeAtStart = fs.statSync(file).mtimeMs
    await observe(Math.max(0, Number(started.at) + STATUS_AFTER_MS - Date.now()))
    const reply = await rpc(s, 'status', { id: child.ref })
    const at = Number(rpcLines(s, s.parentId, 'status').at(-1)?.at)
    assert.equal(reply.success, true)
    const activity = reply.data.details.activity
    assert.ok(at - Number(started.at) >= STATUS_AFTER_MS, 'the status was taken after 12 s of the reply')
    const age = at - Date.parse(activity.lastActivityAt)
    assert.ok(age < FRESH_MS, `the last activity is ${age} ms old`)
    assert.equal(fs.statSync(file).mtimeMs, mtimeAtStart, 'the session file did not change during the reply')
    assert.equal(activity.currentTool, undefined)
    release(s, '20')
    await awaitEvent(s, child.runId, RUN_END_LIMIT_MS)
  })
})
