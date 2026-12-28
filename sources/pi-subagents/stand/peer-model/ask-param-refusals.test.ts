// 20261225-02-peer-model-questions, scenario 5: peerAsk with wrong parameters queues
// nothing; a control question queues one file.
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { test } from 'node:test'
import {
  guard, newSession, observe, peerCards, peerEventsOf, rpcOf, webBoot, type Entry
} from '../lib/stand.ts'
import { mark, release } from '../lib/runs.ts'
import { channelDir, hasHeaderOf, openLive } from '../lib/peer.ts'

// The refusal comes before the request is written; a request written by mistake would give
// the idle receiver a card within moments. The window of the original scenario is kept.
const REFUSED_REQUEST_WINDOW_MS = 1500

void test('peerAsk refuses wrong parameters and queues nothing', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    const A = await newSession(s, 'hello A')
    const B = await newSession(s, 'hello B')
    assert.ok(hasHeaderOf(A.file, A.id), 'the session file of A exists')
    const live = await openLive(s, B.id)
    const requests = (): string[] => {
      const dir = channelDir(s, B.id, 'requests')
      return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []
    }
    const traces = (): Entry => ({
      requests: requests(),
      cards: peerCards(B.file).length,
      events: peerEventsOf(s, B.id, 'subagent:peer-request').length
    })
    const good = { to: B.id, reason: 'need_decision', message: 'x' }
    const refused: Array<[string, Entry]> = [
      ['progress_update', { ...good, reason: 'progress_update' }],
      ['reason missing', { to: B.id, message: 'x' }],
      ['message: 42', { ...good, message: 42 }],
      ['need_decision, message: ""', { ...good, message: '' }],
      ['need_decision, no message', { to: B.id, reason: 'need_decision' }],
      ['interview: "text"', { ...good, interview: 'text' }],
      ['interview: [1]', { ...good, interview: [1] }],
      ['message of 70000 chars', { ...good, message: 'm'.repeat(70_000) }],
      ['to: ""', { ...good, to: '' }],
      ['to with a leading space', { ...good, to: ` ${B.id}` }]
    ]
    for (const [name, params] of refused) {
      const before = traces()
      const reply = await rpcOf(s, A.id, 'peerAsk', params)
      await observe(REFUSED_REQUEST_WINDOW_MS)
      assert.equal(reply.success, false, `${name}: ${JSON.stringify(reply).slice(0, 400)}`)
      assert.equal(reply.error?.code, 'invalid_params', name)
      assert.deepEqual(traces(), before, `${name}: nothing is queued or shown`)
      assert.ok(!live.events.some((event) => JSON.stringify(event).includes('Sender session:')), `${name}: no live card`)
    }
    // The receiver removes the request file with its reply, so it holds while it is read.
    mark(s, 'hold-peer')
    assert.deepEqual(requests(), [], 'no request before the control')
    const control = await rpcOf(s, A.id, 'peerAsk', {
      to: B.id, reason: 'interview_request', interview: { questions: [] }
    })
    assert.equal(control.success, true, JSON.stringify(control))
    const requestId: unknown = control.data?.requestId
    assert.ok(typeof requestId === 'string' && requestId !== '', 'the control question answers a requestId')
    assert.deepEqual(requests(), [`${requestId}.json`], 'the control question queues one file')
    release(s, 'peer')
    live.close()
  })
})
