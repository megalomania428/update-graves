// 20261218-01-web-awaited-children, scenario 5: a tool call of the child that hangs is
// aborted by toolTimeoutMs; contact_supervisor waits longer and is not aborted by it.
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { test } from 'node:test'
import { guard, observe, sessionStatus, waitFor } from '../lib/stand.ts'
import { childrenOf, doneLines, launch, ledgerOf, release } from '../lib/runs.ts'
import { awaitedBoot } from './helpers.ts'

// The tool limit of both launches, named in the reason of the abort.
const TOOL_TIMEOUT_MS = 1500
// contact_supervisor must outlive three tool limits.
const SUPERVISOR_WAIT_WINDOW_MS = 3 * TOOL_TIMEOUT_MS

void test('toolTimeoutMs aborts a hanging tool and spares contact_supervisor', async () => {
  const s = await awaitedBoot()
  await guard(s, async () => {
    await s.send(launch({
      async: false, agent: 'web-bash', task: 'BASH_SLEEP hold in bash', toolTimeoutMs: TOOL_TIMEOUT_MS
    }))
    const reported = await waitFor('the tool result of the waiting call', () => doneLines(s)[0])
    assert.match(JSON.stringify(reported.content), /Tool 'bash' exceeded its timeout of 1500ms\./)
    // The bash hold of the provider ends with its release; the abort already ended the tool.
    release(s, 'bash')
    const known = new Set((await childrenOf(s)).map((session) => String(session.id)))
    await s.send(launch({
      async: false, agent: 'web-worker', task: 'CONTACT# ask the supervisor', toolTimeoutMs: TOOL_TIMEOUT_MS
    }))
    const asker = await waitFor('the child that waits for the supervisor', async () => {
      const child = (await childrenOf(s)).find((session) => !known.has(String(session.id)))
      return child !== undefined && fs.readFileSync(String(child.path), 'utf8').includes('"name":"contact_supervisor"')
        ? child
        : undefined
    }, 60_000)
    const askerId = String(asker.id)
    await observe(SUPERVISOR_WAIT_WINDOW_MS)
    assert.equal((await sessionStatus(s, askerId)).isStreaming, true,
      'the child still waits for the supervisor three times toolTimeoutMs later')
    assert.doesNotMatch(fs.readFileSync(String(asker.path), 'utf8'), /exceeded its timeout/)
    const state = ledgerOf(s, askerId).state
    assert.ok(!['aborted', 'failed', 'stopped'].includes(String(state)), `the state of the child is ${String(state)}`)
    assert.equal(ledgerOf(s, askerId).launchResult, undefined, 'the request of the child is still open')
  })
})
