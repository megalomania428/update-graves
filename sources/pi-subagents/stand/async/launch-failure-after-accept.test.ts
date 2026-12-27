// cspell:ignore subsessions
// 20261215-01-web-async-children, scenario 10: an asynchronous launch that fails after
// PI WEB accepted the child.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { COMPACT_CONTEXT, guard, waitFor, webBoot } from '../lib/stand.ts'
import {
  childrenOf, completionsOf, doneLines, launch, linksOf, parentIdle, waitingOf
} from '../lib/runs.ts'
import { NOT_WARM_LIMIT_MS, REAL_AGENTS, stoppedNotices, waitForNotWarm } from './helpers.ts'

void test('a launch that fails after the acceptance tells the parent once', async () => {
  const s = await webBoot({
    warming: true, compaction: 100, extensions: [COMPACT_CONTEXT], agents: REAL_AGENTS
  })
  await guard(s, async () => {
    await s.send(launch({ agent: 'web-bad', task: 'REAL#0 first task' }))
    const launched = await waitFor('the parent to report the failed launch', () => doneLines(s)[0])
    const toolText = String(launched.content[0].text)
    assert.match(toolText, /PI WEB hosting: the child refused to start: the agent requires tools this PI WEB profile does not provide: no_such_tool_of_this_profile/)
    const child = await waitFor('the failed child in the session list', async () => (await childrenOf(s))[0])
    assert.ok(child.id)
    const notice = await waitFor('the notice that the child never started', () => stoppedNotices(s)[0])
    const text = String(notice.lastUser)
    assert.match(text, new RegExp(`Subsession ${String(child.id)} \\(web-bad, pi-subagents run [^)]*\\) was stopped before it started working \\(stopped\\)\\.\nNo other tracked subsessions are working\\.`))
    assert.equal(stoppedNotices(s).length, 1, 'exactly one notice')
    assert.ok(!text.includes('stopped working (idle)'), 'no false success')
    await parentIdle(s)
    assert.equal(linksOf(s.parentFile).length, 1, 'the link of the failed child is in the parent')
    assert.equal(completionsOf(s.parentFile, String(child.id)).length, 1, 'its completion is in the parent')
    assert.notEqual(waitingOf(s), 'subsessions', 'classify no longer counts the parent as waiting')
    await waitForNotWarm(s, 'the parent not to be kept warm', NOT_WARM_LIMIT_MS)
    const stops = await s.web('GET', `/api/sessions/${String(child.id)}/status?cwd=${encodeURIComponent(s.work)}`)
    assert.ok(stops.status === 200 || stops.status === 404 || stops.status === 400,
      `status of the stopped child: ${stops.status}`)
  })
})
