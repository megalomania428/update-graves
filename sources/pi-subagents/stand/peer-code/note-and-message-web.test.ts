// 20261225-01-peer-code-messages, scenario 1: peerNote and peerMessage between two sessions
// of pi-web that have no model answer yet.
// cspell:ignore EEXIST
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import { test } from 'node:test'
import {
  answerCount, createSession, guard, jsonLines, peerEventsOf, plainTurn, providerCalls, rpcOf,
  waitFor, webBoot, type Entry
} from '../lib/stand.ts'
import { hasHeaderOf, historyOf, openLive } from '../lib/peer.ts'
import { noteEntries } from './helpers.ts'

void test('a note and a message reach a session of pi-web without a model turn', async () => {
  const s = await webBoot()
  await guard(s, async () => {
    const A = await createSession(s)
    const B = await createSession(s)
    assert.notEqual(A.id, B.id, 'two sessions')
    assert.ok(!fs.existsSync(A.file) && !fs.existsSync(B.file), 'neither session file is written before the first answer')
    const live = await openLive(s, B.id)
    const appended = (text: string): Entry | undefined => live.events.find((event) =>
      event.type === 'message.append' && JSON.stringify(event.message).includes(text))
    const noteText = `PEER_NOTE_TEXT ${randomUUID()}`
    const messageText = `PEER_MESSAGE_TEXT ${randomUUID()}`
    const detailsText = `PEER_DETAILS_TEXT ${randomUUID()}`
    const callsBefore = providerCalls(s)
    const noteReply = await rpcOf(s, A.id, 'peerNote', {
      to: B.id, text: noteText, level: 'warning', details: detailsText
    })
    const messageReply = await rpcOf(s, A.id, 'peerMessage', {
      to: B.id, message: messageText, data: { stand: 'S1', n: 1 }
    })
    assert.equal(noteReply.success, true, `peerNote succeeds: ${JSON.stringify(noteReply)}`)
    assert.equal(messageReply.success, true, `peerMessage succeeds: ${JSON.stringify(messageReply)}`)
    assert.ok(noteReply.data?.requestId, 'peerNote answers a requestId')
    assert.ok(messageReply.data?.requestId, 'peerMessage answers a requestId')
    assert.ok(hasHeaderOf(A.file, A.id), 'the file of the sender A is written with its header')
    await waitFor('the peer note in the file of B', () => hasHeaderOf(B.file, B.id) && noteEntries(B.file).length >= 1)
    const entries = noteEntries(B.file)
    assert.equal(entries.length, 1, 'exactly one peer-note entry in the file of B')
    const entry = entries[0]
    assert.equal(entry.data.version, 1)
    assert.equal(entry.data.notice.text, noteText)
    assert.equal(entry.data.notice.level, 'warning')
    assert.ok(entry.data.notice.details.endsWith(detailsText), 'the details end with the text of the call')
    assert.ok(entry.data.notice.details.startsWith('Sender session:'), 'the details start with the sender lines')
    assert.equal(entry.data.sender.sessionId, A.id)
    const messageEvents = (id?: string): Entry[] => peerEventsOf(s, id, 'subagent:peer-message')
    await waitFor('two peer-message events of B', () => messageEvents(B.id).length >= 2)
    assert.equal(messageEvents().length, 2, `two peer-message events: ${JSON.stringify(messageEvents())}`)
    const noteEvent = messageEvents(B.id).find((event) => event.kind === 'note')
    const messageEvent = messageEvents(B.id).find((event) => event.kind === 'message')
    assert.ok(noteEvent !== undefined && messageEvent !== undefined, 'one event per kind')
    assert.equal(noteEvent.message, noteText)
    assert.equal(noteEvent.entryId, entry.id, 'the note event names the entry of the file')
    assert.equal(noteEvent.sender.sessionId, A.id)
    assert.equal(messageEvent.message, messageText)
    assert.deepEqual(messageEvent.data, { stand: 'S1', n: 1 })
    assert.equal(messageEvent.entryId, undefined, 'a message has no entry')
    assert.equal(messageEvent.sender.sessionId, A.id)
    assert.equal(messageEvent.sender.sessionFile, A.file)
    assert.deepEqual(peerEventsOf(s, undefined, 'subagent:peer-request'), [], 'no peer-request event')
    assert.ok(!jsonLines(B.file).some((line) => line.type === 'custom_message'), 'no card in the file of B')
    assert.equal(answerCount(B.file), 0, 'no model answer of B')
    const { message: notice } = await waitFor('the live notice of B', () => appended(noteText)).catch((error) => {
      console.log('LIVE EVENTS:', JSON.stringify(live.events).slice(0, 4000))
      throw error
    })
    assert.equal(notice.role, 'notice')
    assert.equal(notice.text, noteText)
    assert.equal(notice.level, 'warning')
    assert.equal(notice.customType, 'pi-subagents.peer-note')
    assert.ok(notice.details.includes(detailsText))
    assert.equal(appended(messageText), undefined, 'a message gives no live card')
    const history = (await historyOf(s, B.id)).filter((message) => message.role === 'notice')
    assert.equal(history.length, 1, `one notice in the history: ${JSON.stringify(history).slice(0, 600)}`)
    assert.equal(history[0].text, noteText)
    assert.equal(history[0].entryId, entry.id)
    assert.equal(providerCalls(s), callsBefore, 'the delivery calls no provider')
    // The first model answers of both sessions after the delivery.
    await plainTurn(s, B.id, B.file, 'STORE#after-B')
    await plainTurn(s, A.id, A.file, 'STORE#after-A')
    // The events of the turn of B follow the message on the same socket.
    assert.equal(appended(messageText), undefined, 'still no live card of the message')
    live.close()
    assert.ok(hasHeaderOf(A.file, A.id) && hasHeaderOf(B.file, B.id), 'both files keep their headers')
    assert.equal(noteEntries(B.file).length, 1, 'the note entry stays once')
    assert.ok(!`${s.logText()}\n${fs.readFileSync(s.rpcFile, 'utf8')}`.includes('EEXIST'), 'no EEXIST in the logs')
    const callB = s.auditLines().find((line) => line.model === 'parent' &&
      line.lastUser === 'STORE#after-B' && Array.isArray(line.messages))
    assert.ok(callB !== undefined, 'the provider call of B is audited')
    const context = JSON.stringify(callB.messages)
    for (const text of [noteText, detailsText, messageText, 'Sender session:']) {
      assert.ok(!context.includes(text), `the context of B has no ${text}`)
    }
    assert.ok(!/peer note/i.test(s.logText()), 'no error about a peer note in the log of pi-web')
  })
})
