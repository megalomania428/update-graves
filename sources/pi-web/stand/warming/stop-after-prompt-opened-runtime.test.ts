// 20261214-01-warming-sessions, check S8.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { boot } from '../lib/stand.ts'
import { containsSession, stopApi, waitWarm } from './helpers.ts'

void test('warming can be stopped as soon as a prompt-opened runtime lists it', async () => {
  const s = await boot(['p1', 'p2'])
  try {
    const A = await s.freshSession('A', 'plain for A')
    const B = await s.freshSession('B', 'plain for B')
    const D = await s.freshSession('D', 'plain for D', 'p2')
    await s.restartDaemon()
    for (const [name, session] of [['B', B], ['A', A], ['D', D]] as const) {
      await s.send(session, `after restart ${name}`)
      await waitWarm(s, session)
      assert.equal(await stopApi(s, session), true, `${name} stops immediately`)
      assert.equal(containsSession(await s.warmList(), session), false, `${name} leaves list`)
    }
    for (let round = 1; round <= 3; round += 1) {
      await s.send(B, `round ${round}`)
      await waitWarm(s, B)
      assert.equal(await stopApi(s, B), true, `B stops on round ${round}`)
    }
  } finally {
    await s.stop()
  }
})
