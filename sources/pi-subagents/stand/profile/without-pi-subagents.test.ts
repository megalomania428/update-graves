// The profile without pi-subagents, one scenario with the checks of seven:
// 20261215-01-web-async-children 8, 20261218-01-web-awaited-children 9,
// 20261219-01-web-fork 7, 20261221-01-web-resume 8, 20261222-01-caller-owned-runs 9,
// 20261224-01-peer-open 5 and 20261225-04-peer-closed-wake 2.
// cspell:ignore SPAWNSUB Subsession subsessions
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { test } from 'node:test'
import { guard, plainTurn, sessionStatus, waitFor, webBoot, type Entry } from '../lib/stand.ts'
import { answersOf, answerText, childrenOf, notices, parentAnswers } from '../lib/runs.ts'

// pi-web tells the parent one second after the child stopped working; the bound of the
// original scenario is kept.
const SETTLE_MIN_MS = 800

void test('pi-web works as before without pi-subagents', async () => {
  const s = await webBoot({ subagents: false })
  await guard(s, async () => {
    const settings = JSON.parse(fs.readFileSync(path.join(s.agentDir, 'settings.json'), 'utf8'))
    assert.equal(settings.packages, undefined, 'the profile has no packages')
    const created = await s.web('POST', '/api/sessions', { cwd: s.work })
    assert.equal(created.status, 200, `the browser creates a session: ${JSON.stringify(created.body)}`)
    const id: unknown = created.body.id
    const file: unknown = created.body.path
    assert.ok(typeof id === 'string' && typeof file === 'string', 'the session has an id and a file')
    assert.equal(created.body.persisted, false, 'a new session stays unpersisted until its first message')
    const status = await sessionStatus(s, id)
    assert.ok(typeof status === 'object' && status !== null && status.error === undefined,
      `the created session answers its status: ${JSON.stringify(status)}`)
    await plainTurn(s, id, file, 'STORE# plain prompt')
    const stored = answersOf(s, 'parent')[0]
    assert.ok(stored.content.some((part: Entry) => part.text === 'STORED'), 'the plain prompt is answered')
    assert.equal(stored.tools.includes('subagent'), false, 'the model has no subagent tool')
    assert.equal((await s.prompt(id, 'SPAWNSUB delegate')).status, 200)
    const child = await waitFor('the child of the session', async () => (await childrenOf(s, file))[0])
    const childId = String(child.id)
    const childLine = await waitFor('the answer of the child', () => answersOf(s, 'worker').find((line) =>
      String(line.lastUser).includes('Do the spawn task')))
    await waitFor('the result of spawn_subsession', () => parentAnswers(s, 'PARENT_SPAWNED').find((line) =>
      answerText(line).startsWith('PARENT_SPAWNED')))
    const notice = await waitFor('the notice of the child', () => notices(s)[0])
    assert.match(childId, /^[0-9a-f-]{36}$/)
    assert.equal(answerText(notice),
      `PARENT_NOTIFIED: Subsession ${childId} stopped working (idle).\n` +
      'No other tracked subsessions are working.\n\n' +
      `--- SUBSESSION OUTPUT: ${childId} ---\nWORKER_DONE for Do the spawn task`,
      'the notice has no label and no report')
    const delay = Number(notice.at) - Number(childLine.at)
    assert.ok(delay >= SETTLE_MIN_MS, `the notice waits for the settle delay: ${delay} ms`)
    assert.ok(!fs.readFileSync(file, 'utf8').includes('pi-web.subsession.claim'), 'no claim is written')
    assert.ok(!fs.existsSync(path.join(s.tempRoot, 'supervisor-channels')), 'no channel is made')
  })
})
