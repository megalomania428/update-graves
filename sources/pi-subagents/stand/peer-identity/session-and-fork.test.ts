// 20261224-02-peer-sender-identity, scenario 2: requests of a plain session and of its fork
// give cards and events with the verified sender and its parents.
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { test } from 'node:test'
import {
  forkSession, guard, jsonLines, newSession, peerCards, peerEventsOf, plainTurn, providerCalls,
  waitFor, webBoot, writePeerRequest, type Entry
} from '../lib/stand.ts'
import { mark } from '../lib/runs.ts'

void test('the cards name a plain session and its fork', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    // The receiver only reads the cards here, as the provider of the original scenario did.
    mark(s, 'peer-seen')
    await plainTurn(s, s.parentId, s.parentFile, 'STORE#receiver')
    const plain = await newSession(s, 'STORE#sender')
    const fork = await forkSession(s, plain.file)
    assert.ok(fs.existsSync(fork.file), `the fork file exists: ${fork.file}`)
    assert.equal(jsonLines(fork.file)[0].parentSession, plain.file, 'the fork header names the plain session')
    const callsBefore = providerCalls(s)
    writePeerRequest(s, s.parentId, s.parentId, plain.file)
    writePeerRequest(s, s.parentId, s.parentId, fork.file)
    await waitFor('two peer cards', () => peerCards(s.parentFile).length >= 2)
    const cards = peerCards(s.parentFile)
    assert.equal(cards.length, 2, 'exactly two cards')
    const senderOf = (id: string): Entry => {
      const card = cards.find((entry) => entry.details?.peer?.sessionId === id)
      assert.ok(card !== undefined, `a card of the sender ${id}: ${JSON.stringify(cards.map((entry) => entry.details))}`)
      return card.details.peer
    }
    const plainPeer = senderOf(plain.id)
    const forkPeer = senderOf(fork.id)
    assert.equal(plainPeer.sessionFile, plain.file)
    assert.deepEqual(plainPeer.parents, [])
    assert.equal(plainPeer.rootReached, true)
    assert.equal(forkPeer.parents.length, 1)
    assert.equal(forkPeer.parents[0].sessionId, plain.id)
    assert.equal(forkPeer.parents[0].sessionFile, plain.file)
    assert.equal(forkPeer.rootReached, true)
    // A card reaches the file and its event the log on separate ways.
    const events = (): Entry[] => peerEventsOf(s, undefined, 'subagent:peer-request')
    await waitFor('two peer-request events', () => events().length >= 2)
    assert.equal(events().length, 2, `two events: ${JSON.stringify(events())}`)
    assert.deepEqual(events().find((event) => event.sender.sessionId === plain.id)?.sender, plainPeer)
    assert.deepEqual(events().find((event) => event.sender.sessionId === fork.id)?.sender, forkPeer)
    await waitFor('a turn of the receiver for the cards', () => providerCalls(s) > callsBefore)
    await waitFor('the answer of the receiver', () => jsonLines(s.parentFile).some((entry) =>
      entry.type === 'message' && JSON.stringify(entry.message?.content ?? '').includes('PEER_SEEN')))
  })
})
