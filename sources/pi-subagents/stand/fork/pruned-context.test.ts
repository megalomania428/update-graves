// 20261219-01-web-fork, scenario 3: forkContext pruned: the file of the child is pruned
// and its recovery is private and no session; a failing summary model refuses the
// launch before any child exists.
// cspell:ignore sessiond
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { test } from 'node:test'
import { guard, waitFor, type WebStand } from '../lib/stand.ts'
import {
  answersOf, childrenOf, doneLines, launch, ledgerDir, mark, sessionsOf
} from '../lib/runs.ts'
import {
  FACT, PRUNED_CONFIG, childFileOf, forkBoot, noForks, recoveryFiles, sessionFiles,
  startSummaryServer, store, summaryModels
} from './helpers.ts'

// The filler makes the history too big for a fork; the pruned file of the child stays
// well under this size.
const FILLER = `STORE# FILLER ${'x'.repeat(80000)}`
const PRUNED_FILE_LIMIT = 70_000

const listed = async (s: WebStand): Promise<string[]> =>
  (await sessionsOf(s)).map((session) => String(session.id)).sort()

void test('a pruned fork keeps its recovery private and a failing summary refuses the launch', async () => {
  const summary = await startSummaryServer()
  try {
    const s = await forkBoot({ models: summaryModels(summary.port), subagentConfig: PRUNED_CONFIG })
    summary.attach(s.audit)
    await guard(s, async () => {
      await store(s, FACT)
      await store(s, FILLER)
      await s.send(launch({ async: false, agent: 'web-fork', task: 'RECALL the stored fact', context: 'fork' }))
      const done = await waitFor('the parent to report the result', () => doneLines(s)[0])
      assert.match(JSON.stringify(done.content), /RECALLED PINEAPPLE/)
      assert.ok(answersOf(s, 'summary').length >= 1, 'the pruning model was asked')
      const child = await waitFor('the child under the parent', async () => (await childrenOf(s))[0])
      const childId = String(child.id)
      const file = childFileOf(s, childId)
      const text = fs.readFileSync(file, 'utf8')
      const size = Buffer.byteLength(text, 'utf8')
      assert.ok(size < PRUNED_FILE_LIMIT, `the file of the child is pruned (${size} bytes)`)
      assert.ok(text.includes('Recovery ref'), 'the pruned items point to the recovery')
      assert.ok(!text.includes('x'.repeat(1000)), 'the filler is gone from the file of the child')
      const recovery = `${file}.pruned-recovery.json`
      assert.equal(fs.statSync(recovery).mode & 0o777, 0o600)
      assert.ok(JSON.parse(fs.readFileSync(recovery, 'utf8')).records.length >= 1)
      noForks(s, '3')
      assert.deepEqual(recoveryFiles(s), [path.basename(recovery)], 'only the recovery of the child is left')
      const both = [s.parentId, childId].sort()
      assert.deepEqual(await listed(s), both, 'the recovery file is no session')
      await s.restart()
      assert.deepEqual(await listed(s), both, 'after a restart the recovery file is still no session')
      const daemonRefusal = await s.sessiond('POST', '/sessions',
        { cwd: s.work, sessionFile: recovery, tracked: true, label: 'recovery' })
      const browserRefusal = await s.web('POST', '/api/sessions', { cwd: s.work, sessionFile: recovery })
      console.log('recovery as sessionFile: daemon', daemonRefusal.status,
        JSON.stringify(daemonRefusal.body).slice(0, 300), '| browser api', browserRefusal.status,
        JSON.stringify(browserRefusal.body).slice(0, 300))
      assert.ok(daemonRefusal.status >= 400,
        `the daemon refuses the recovery file as a session (got ${daemonRefusal.status})`)
      assert.deepEqual(await listed(s), both, 'the refused request created no session')
    })
    const f = await forkBoot({ models: summaryModels(summary.port), subagentConfig: PRUNED_CONFIG })
    summary.attach(f.audit)
    await guard(f, async () => {
      await store(f, FACT)
      await store(f, FILLER)
      mark(f, 'summary-bad')
      await f.send(launch({ async: false, agent: 'web-fork', task: 'RECALL the stored fact', context: 'fork' }))
      const done = await waitFor('the parent to report the tool error', () => doneLines(f)[0])
      assert.match(JSON.stringify(done.content), /Pruned fork summarization returned invalid JSON/)
      assert.deepEqual((await sessionsOf(f)).map((session) => String(session.id)), [f.parentId],
        'no child session was created')
      assert.equal(sessionFiles(f).length, 1)
      const ledgers = ledgerDir(f)
      assert.deepEqual(fs.existsSync(ledgers) ? fs.readdirSync(ledgers) : [], [], 'no ledger of a child')
      assert.deepEqual(recoveryFiles(f), [])
      noForks(f, '3 failure')
    })
  } finally {
    summary.close()
  }
})
