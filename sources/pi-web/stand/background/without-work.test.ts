// cspell:ignore subsession subsessions
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { boot } from '../lib/stand.ts'
import { callTool, finishChild, guard, spawnHeldChild } from './calls.ts'

void test('without background work the tools and the notice answer as before', async () => {
  const s = await boot()
  await guard(s, async () => {
    const parent = await s.freshSession('parent', 'plain parent')
    const empty = await callTool(s, parent, 'list_subsessions')
    assert.equal(empty.text, 'No tracked subsessions.')
    assert.deepEqual(empty.details, { subsessions: [] })
    const nothing = await callTool(s, parent, 'yield_to_subsessions')
    assert.equal(nothing.text, 'No tracked subsessions are working; continuing.')
    assert.deepEqual(nothing.details, { subsessions: [] })
    assert.equal(nothing.continued, true, 'the yield goes on without children')

    const child = await spawnHeldChild(s, parent)
    const working = { sessionId: child, cwd: parent.cwd, status: 'working' }
    const listed = await callTool(s, parent, 'list_subsessions')
    assert.equal(listed.text, `Tracked subsessions:\n- ${child} [working] in ${parent.cwd}`)
    assert.deepEqual(listed.details, { subsessions: [working] })
    const yielded = await callTool(s, parent, 'yield_to_subsessions')
    assert.equal(yielded.text,
      `Working: ${child}. Ending this run; completion notices will wake you.`)
    assert.deepEqual(yielded.details, { subsessions: [working] })
    assert.equal(yielded.continued, false, 'the yield ends the run')
    assert.equal(await finishChild(s, parent, child),
      `Subsession ${child} stopped working (idle).\nNo other tracked subsessions are working.\n\n` +
      `--- SUBSESSION OUTPUT: ${child} ---\nDone.`)
  })
})
