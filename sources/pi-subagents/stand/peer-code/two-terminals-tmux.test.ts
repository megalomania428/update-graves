// 20261225-01-peer-code-messages, scenario 2: notes and messages between two interactive Pi
// in tmux that share the temp root of pi-subagents.
// cspell:ignore EEXIST
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import { test } from 'node:test'
import {
  answerCount, jsonLines, stopTmux, tmuxPi, tmuxShared, waitFor
} from '../lib/stand.ts'
import { hasHeaderOf } from '../lib/peer.ts'
import { noteEntries } from './helpers.ts'

void test('notes and messages between two interactive Pi in tmux', async () => {
  const shared = tmuxShared()
  try {
    const A = await tmuxPi('a', shared)
    const B = await tmuxPi('b', shared)
    assert.ok(A.id !== B.id, 'two sessions')
    const fileA = A.file
    const fileB = B.file
    assert.ok(fileA !== undefined && fileB !== undefined, 'both sessions have a file')
    assert.ok(!fs.existsSync(fileA) && !fs.existsSync(fileB), 'neither session file is written before the first answer')
    const calls = (): number => jsonLines(shared.audit).filter((line) => line.event === 'call').length
    const noteText = `PEER_NOTE_TEXT ${randomUUID()}`
    const messageText = `PEER_MESSAGE_TEXT ${randomUUID()}`
    const backText = `PEER_BACK_TEXT ${randomUUID()}`
    const callsBefore = calls()
    const replies = [
      await A.rpc('peerNote', { to: B.id, text: noteText, level: 'warning', details: 'stand details' }),
      await A.rpc('peerMessage', { to: B.id, message: messageText, data: { stand: 'S2' } }),
      await B.rpc('peerMessage', { to: A.id, message: backText })
    ]
    for (const reply of replies) {
      const requestId: unknown = reply.data?.requestId
      assert.ok(reply.success === true && typeof requestId === 'string' && requestId !== '',
        `a reply with requestId: ${JSON.stringify(reply)}`)
    }
    await waitFor('the events of B', () => B.events('subagent:peer-message').length >= 2)
    await waitFor('the event of A', () => A.events('subagent:peer-message').length >= 1)
    const eventsB = B.events('subagent:peer-message')
    assert.deepEqual(eventsB.map((event): string => event.kind).sort(), ['message', 'note'])
    for (const event of eventsB) {
      assert.equal(event.sender.sessionId, A.id)
      assert.equal(event.sender.sessionFile, fileA)
    }
    const eventsA = A.events('subagent:peer-message')
    assert.equal(eventsA.length, 1)
    assert.equal(eventsA[0].kind, 'message')
    assert.equal(eventsA[0].message, backText)
    assert.equal(eventsA[0].sender.sessionId, B.id)
    assert.equal(eventsA[0].sender.sessionFile, fileB)
    assert.deepEqual(B.events('subagent:peer-request'), [])
    assert.ok(hasHeaderOf(fileA, A.id) && hasHeaderOf(fileB, B.id), 'both files are written before the first answer')
    assert.equal(answerCount(fileA) + answerCount(fileB), 0, 'no model answer yet')
    // tmux draws the pane after the event, later still on a loaded runner.
    await waitFor('the note on the screen of B', () => {
      const screen = B.pane()
      return screen.includes('✉ Note from peer session') && screen.includes(noteText)
    }).catch((error) => {
      console.log(`PANE b:\n${B.pane()}\nPANE a:\n${A.pane()}`)
      throw error
    })
    assert.equal(calls(), callsBefore, 'no provider call by the delivery')
    const note = eventsB.find((event) => event.kind === 'note')
    const entryId: unknown = note?.entryId
    assert.ok(typeof entryId === 'string' && entryId !== '' && noteEntries(fileB).some((entry) => entry.id === entryId),
      'the entry of the note is in the file of B')
    // First answers after the delivery.
    await B.type('STORE#after-B')
    await waitFor('the answer of B', () => answerCount(fileB) >= 1)
    await A.type('STORE#after-A')
    await waitFor('the answer of A', () => answerCount(fileA) >= 1)
    const callB = jsonLines(shared.audit).find((line) => line.lastUser === 'STORE#after-B' && Array.isArray(line.messages))
    assert.ok(callB !== undefined, 'the call of B is audited')
    assert.ok(!JSON.stringify(callB.messages).includes(noteText), 'the note is not in the model context')
    const logs = [A, B].map((side) => fs.readFileSync(side.rpcFile, 'utf8') + side.pane()).join('\n')
    assert.ok(!logs.includes('EEXIST'), 'no EEXIST')
  } finally {
    stopTmux()
  }
})
