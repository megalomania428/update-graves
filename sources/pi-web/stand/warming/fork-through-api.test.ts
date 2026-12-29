// 20261214-01-warming-sessions, check S9.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { boot } from '../lib/stand.ts'
import { containsSession, forkLast, stopApi, waitWarm } from './helpers.ts'

void test('a fork warms after its own prompt and can be stopped through the API', async () => {
  const s = await boot()
  try {
    const A = await s.freshSession('A', 'before fork')
    await waitWarm(s, A)
    const fork = await forkLast(s, A)
    await s.send(fork, 'fork question')
    await waitWarm(s, fork)
    assert.equal(await stopApi(s, fork), true, 'the fork stops')
    if (containsSession(await s.warmList(), A)) {
      assert.equal(await stopApi(s, A), true, 'the original stops if it still warms')
    }
  } finally {
    await s.stop()
  }
})
