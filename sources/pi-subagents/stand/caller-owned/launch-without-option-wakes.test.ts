// 20261222-01-caller-owned-runs, scenario 8: a run without callerOwned wakes the parent
// as before, in pi-web and in a terminal Pi.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bothModes, eventsOf, waitFor, type Entry } from '../lib/stand.ts'

void test('a run without callerOwned wakes the parent', async () => {
  await bothModes('launch without the option', async (s) => {
    const callsBefore = s.answers('parent').length
    // pi-web runs a launch without `async` in the background, a terminal Pi needs it.
    await s.send(`LAUNCH ${JSON.stringify({
      agent: 'web-open',
      task: 'ordinary task',
      ...(s.mode === 'terminal' ? { async: true } : {})
    })}`)
    // The wake may come before the receipt is counted, so calls count from the launch.
    const sinceLaunch = (): Entry[] => s.answers('parent').slice(callsBefore)
    const receiptAt = (): number => sinceLaunch().findIndex((line) =>
      JSON.stringify(line.content).includes('PARENT_DONE'))
    await waitFor('the receipt', () => receiptAt() >= 0)
    await waitFor('a model call of the parent after the receipt', () =>
      sinceLaunch().length > receiptAt() + 1)
    assert.equal(eventsOf(s, 'subagent:async-complete').filter((data) =>
      data.callerOwned === true).length, 0, 'no caller-owned event')
  })
})
