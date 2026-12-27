// 20261224-02-peer-sender-identity, scenario 1: a request addressed to a foreign session
// id stays untouched.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import { test } from 'node:test'
import {
  guard, newSession, observe, peerCards, peerEventsOf, plainTurn, providerCalls, webBoot,
  writePeerRequest
} from '../lib/stand.ts'

// A request the receiver took would turn into a card, an event and a model turn within
// a few seconds; the window of the original scenario is kept.
const FOREIGN_REQUEST_WINDOW_MS = 15_000

void test('a request for a foreign session id stays untouched', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    await plainTurn(s, s.parentId, s.parentFile, 'STORE#receiver')
    const sender = await newSession(s, 'STORE#sender')
    const callsBefore = providerCalls(s)
    const request = writePeerRequest(s, s.parentId, randomUUID(), sender.file)
    await observe(FOREIGN_REQUEST_WINDOW_MS)
    assert.ok(fs.existsSync(request.file), 'the request file of a foreign addressee stays in place')
    assert.deepEqual(fs.readdirSync(request.repliesDir), [], 'no reply is written')
    assert.deepEqual(peerCards(s.parentFile), [], 'the receiver has no peer card')
    assert.deepEqual(peerEventsOf(s, undefined, 'subagent:peer-request'), [], 'no peer-request event')
    assert.equal(providerCalls(s), callsBefore, 'no model turn follows the request')
  })
})
