// cspell:ignore subsession subsessions
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { boot, observe, type Entry } from '../lib/stand.ts'
import { answered, callTool, finishChild, guard, runCommand, spawnHeldChild } from './calls.ts'

const WORK = 'stand work'
const NAMED = `background work "${WORK}"`
const ENDING = 'Ending this run; completion notices will wake you.'
const DONE = 'The stand work is done.'
const WORKS = [{ id: 'stand-work', label: WORK }]
// A notice of pi-web about the finished work would come like the one of a child:
// after its settle delay of 1 s and with a turn of its own.
const NO_NOTICE_OF_PI_WEB_MS = 5000

// The details of a call with each child cut down to its id and status.
function seen ({ details }: { details: Entry }): Entry {
  return {
    ...details,
    subsessions: details.subsessions.map(({ sessionId, status }: Entry) => ({ sessionId, status }))
  }
}

void test('background work of an extension counts as running until it is finished', async () => {
  const s = await boot(['p1'], (root) => {
    const dir = join(root, 'agent', 'extensions')
    mkdirSync(dir)
    copyFileSync(new URL('../extensions/stand-background.ts', import.meta.url),
      join(dir, 'stand-background.ts'))
    return {}
  })
  await guard(s, async () => {
    const parent = await s.freshSession('parent', 'plain parent')
    await runCommand(s, parent, `/stand-work-start ${WORK}`)

    const listed = await callTool(s, parent, 'list_subsessions')
    assert.equal(listed.text, `No tracked subsessions.\nBackground work:\n- ${WORK} [working]`)
    assert.deepEqual(listed.details,
      { subsessions: [], backgroundWork: [{ id: 'stand-work', label: WORK }] })
    assert.equal(listed.continued, true, 'the list does not end the run')

    const alone = await callTool(s, parent, 'yield_to_subsessions')
    assert.equal(alone.text, `Working: ${NAMED}. ${ENDING}`)
    assert.equal(alone.continued, false, 'the yield ends the run without a working child')
    assert.deepEqual(seen(alone), { subsessions: [], backgroundWork: WORKS })

    const child = await spawnHeldChild(s, parent)
    const pair = await callTool(s, parent, 'list_subsessions')
    assert.equal(pair.text, `Tracked subsessions:\n- ${child} [working] in ${parent.cwd}\n` +
      `Background work:\n- ${WORK} [working]`)
    assert.deepEqual(pair.details, {
      subsessions: [{ sessionId: child, cwd: parent.cwd, status: 'working' }],
      backgroundWork: WORKS
    })
    const both = await callTool(s, parent, 'yield_to_subsessions')
    assert.equal(both.text, `Working: ${child}, ${NAMED}. ${ENDING}`)
    assert.equal(both.continued, false, 'the yield ends the run')
    assert.deepEqual(seen(both),
      { subsessions: [{ sessionId: child, status: 'working' }], backgroundWork: WORKS })
    assert.equal(await finishChild(s, parent, child),
      `Subsession ${child} stopped working (idle).\n` +
      `Still working: ${NAMED}. Continue working, or call yield_to_subsessions alone and last ` +
      'at the next join point. Further completion notices arrive automatically; do not poll.\n\n' +
      `--- SUBSESSION OUTPUT: ${child} ---\nDone.`)

    const again = await callTool(s, parent, 'yield_to_subsessions')
    assert.equal(again.text, `Working: ${NAMED}. ${ENDING}`)
    assert.equal(again.continued, false, 'the yield ends the run after the last child')
    assert.deepEqual(seen(again),
      { subsessions: [{ sessionId: child, status: 'idle' }], backgroundWork: WORKS })
    const asked = s.stub.journal.length
    const written = s.entries(parent).length
    await runCommand(s, parent, `/stand-work-finish ${DONE}`)
    await answered(s, parent, DONE)
    await observe(NO_NOTICE_OF_PI_WEB_MS)
    assert.equal(s.stub.journal.slice(asked)
      .filter((entry) => entry.stream === true && entry.kind !== 'warm').length, 1,
    'the message of the extension is the only turn of the model')
    assert.deepEqual(s.entries(parent).slice(written)
      .filter((entry) => entry.type === 'custom_message' || entry.message?.role === 'user')
      .map((entry) => [entry.customType, entry.content]), [['stand-work', DONE]],
    'the message of the extension is the only one the parent got')

    const idle = await callTool(s, parent, 'yield_to_subsessions')
    assert.equal(idle.text, 'No tracked subsessions are working; continuing.')
    assert.equal(idle.continued, true, 'the yield goes on after the work is finished')
    assert.deepEqual(seen(idle), { subsessions: [{ sessionId: child, status: 'idle' }] })
    const last = await callTool(s, parent, 'list_subsessions')
    assert.equal(last.text, `Tracked subsessions:\n- ${child} [idle] in ${parent.cwd}`)
    assert.deepEqual(Object.keys(last.details), ['subsessions'])
  })
})
