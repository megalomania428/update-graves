// 20261221-01-web-resume, scenario 6: children.list tells for an idle, a working, a stopped
// child and for one without its session file whether resume takes it.
// cspell:ignore resumability
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { test } from 'node:test'
import { guard, webBoot } from '../lib/stand.ts'
import { answerText, release, stopRuntime, waitForHold } from '../lib/runs.ts'
import { firstChild, quiet, reported } from './helpers.ts'

void test('children.list marks the children resume takes', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    const idle = await firstChild(s, 'idle child')
    const stopped = await firstChild(s, 'stopped child')
    const gone = await firstChild(s, 'gone child')
    const running = await firstChild(s, 'running child')
    await quiet(s)
    await reported(s, { action: 'stop', id: String(stopped.id) })
    await quiet(s)
    await stopRuntime(s, String(gone.id))
    fs.unlinkSync(String(gone.path))
    assert.equal((await s.prompt(String(running.id), 'HOLD#c6 working turn')).status, 200)
    await waitForHold(s, 'c6')
    const text = answerText(await reported(s, { action: 'children.list' }))
    const lines = text.split('\n')
    // The rows of one child: its line and the two after it, never the line of the next one.
    const block = (id: string): string => {
      const start = lines.findIndex((line) => line.includes(`- ${id} |`))
      assert.ok(start >= 0, `the row of ${id} is listed: ${text}`)
      const length = lines.slice(start + 1).findIndex((line) => line.startsWith('- '))
      return lines.slice(start, start + (length < 0 ? 3 : Math.min(3, 1 + length))).join('\n')
    }
    assert.match(block(String(idle.id)), /resumability: resumable/)
    assert.match(block(String(running.id)), /not resumable \(running – use steer\)/)
    assert.match(block(String(stopped.id)), /not resumable/)
    assert.match(block(String(gone.id)), /not resumable/)
    release(s, 'c6')
  })
})
