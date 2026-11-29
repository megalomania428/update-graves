import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  convertSession, NO_PARENT, ROOT_MESSAGE_ID, sessionTitle, toolName
} from '../src/convert.ts'
import type { LibreChatFile, LibreChatMessage } from '../src/convert.ts'
import {
  AS_IS_HEADER, formatArgs, imageSize, jsonCard, plainOutput, TOOL_ERROR_PREFIX
} from '../src/parts.ts'
import { parseSession } from '../src/session.ts'
import { version } from '../src/version.ts'
import {
  assistant, bsonBytes, card, entry, header, jsonl, message, png, PNG, SESSION_ID,
  toolResult, tools, types, user, type Line
} from './helpers.ts'
process.env.TZ = 'UTC'
function convert (lines: Line[]): LibreChatFile {
  return convertSession(parseSession('/s/2026_x.jsonl', jsonl(lines)))
}
function byId (document: LibreChatFile, id: string): LibreChatMessage {
  const found = document.messages.find((item) => item.messageId === id)
  if (found === undefined) {
    throw new Error(`no message ${id}`)
  }
  return found
}
function entries (item: LibreChatMessage): Line[] {
  return (card(item, 'pi_entries') as { entries: Line[] }).entries
}
function assertParentsFirst (document: LibreChatFile): void {
  const seen = new Set([NO_PARENT])
  for (const item of document.messages) {
    assert.ok(seen.has(item.parentMessageId), `${item.messageId} comes before its parent`)
    seen.add(item.messageId)
  }
}
const linear = [
  header(),
  entry('model_change', 'e1', null, 1, { provider: 'anthropic', modelId: 'claude-x' }),
  entry('thinking_level_change', 'e2', 'e1', 2, { thinkingLevel: 'high' }),
  user('u1', 'e2', 3, [
    { type: 'text', text: 'hello', textSignature: 'user-sig' },
    { type: 'image', mimeType: 'image/png', data: PNG }
  ]),
  assistant('a1', 'u1', 4, [
    { type: 'thinking', thinking: 'plan', thinkingSignature: 'sig' },
    { type: 'text', text: 'calling' },
    { type: 'toolCall', id: 'call-1', name: 'read', arguments: { path: 'a.txt' } }
  ], { stopReason: 'toolUse' }),
  toolResult('r1', 'a1', 5, 'call-1', [
    { type: 'text', text: 'file body' },
    { type: 'image', mimeType: 'image/png', data: PNG }
  ], { details: { diff: '-a\n+b' } }),
  assistant('a2', 'r1', 6, [{ type: 'text', text: 'done' }]),
  entry('session_info', 's1', 'a2', 7, { name: 'My session' })
]
void test('a linear session keeps every entry in parent-first messages', () => {
  const document = convert(linear)
  assert.equal(document.conversationId, SESSION_ID)
  assert.equal(document.title, 'My session')
  assert.equal(document.endpoint, 'agents')
  assert.deepEqual(document.options, { endpoint: 'agents', model: 'claude-x' })
  assert.deepEqual(document.messages.map((item) => item.messageId),
    [ROOT_MESSAGE_ID, 'pi-u1', 'pi-a1'])
  assertParentsFirst(document)
  const root = byId(document, ROOT_MESSAGE_ID)
  assert.equal(root.parentMessageId, NO_PARENT)
  assert.deepEqual(types(root), ['tool_call:pi_session', 'tool_call:pi_model_change',
    'tool_call:pi_thinking_level_change', 'tool_call:pi_entries'])
  assert.deepEqual(card(root, 'pi_session'), {
    pi2lc: { version, source: '2026_x.jsonl' }, header: header()
  })
  assert.deepEqual(root.metadata.pi2lc.entryIds, ['e1', 'e2'])
  const question = byId(document, 'pi-u1')
  assert.equal(question.isCreatedByUser, true)
  assert.equal(question.text, 'hello')
  assert.deepEqual(types(question), ['text', 'image_file', 'tool_call:pi_entries'])
  const image = question.content[1]
  assert.ok(image.type === 'image_file')
  assert.equal(image.image_file.filepath, `data:image/png;base64,${PNG}`)
  assert.equal(image.image_file.width, 1)
  assert.equal(image.image_file.height, 1)
  const asked = entries(question)[0].message as Line
  assert.deepEqual(asked.content, [
    { type: 'text', text: '[shown above]', textSignature: 'user-sig' },
    { type: 'image', mimeType: 'image/png', data: '[shown above]' }
  ])
  assert.equal(asked.timestamp, 0)
  const answer = byId(document, 'pi-a1')
  assert.equal(answer.parentMessageId, 'pi-u1')
  assert.equal(answer.sender, 'claude-x')
  assert.equal(answer.createdAt, '2026-10-22T14:05:35.000Z')
  assert.deepEqual(types(answer), ['think', 'text', 'tool_call:read', 'image_file',
    'text', 'text', 'text', 'tool_call:pi_session_info', 'tool_call:pi_entries'])
  const call = tools(answer)[0].tool_call
  assert.equal(call.id, 'call-1')
  assert.equal(call.args, '{"path":"a.txt"}')
  assert.equal(call.progress, 1)
  assert.equal(call.output, 'file body\n\n----- pi -----\ndetails.diff:\n-a\n+b')
  const meta = answer.content[4]
  assert.ok(meta.type === 'text')
  assert.equal(meta.text, '`anthropic/claude-x · stop toolUse · tokens in 10 out 5 ' +
    'cache read 1 write 2 total 18 · cost $0.3`')
  const listed = entries(answer)
  assert.deepEqual(listed.map((item) => item.id), ['a1', 'r1', 'a2', 's1'])
  assert.equal(JSON.stringify(listed).includes('file body'), false)
  assert.equal(JSON.stringify(listed).includes('"sig"'), true)
})
void test('a title falls back to the local creation time', () => {
  const plain = parseSession('x.jsonl', jsonl([header()]))
  assert.equal(sessionTitle(plain), '2026-10-22 14:05:31')
  const cleared = [header(), entry('session_info', 's1', null, 1, { name: 'old' }),
    entry('session_info', 's2', 's1', 2, { name: ' ' })]
  const named = parseSession('x.jsonl', jsonl(cleared))
  assert.equal(sessionTitle(named), '2026-10-22 14:05:31')
})
void test('replies rewritten at a user message become siblings', () => {
  const document = convert([
    header(),
    user('u1', null, 1, 'question'),
    assistant('a1', 'u1', 2, [{ type: 'text', text: 'answer' }]),
    user('u2', 'a1', 3, 'follow A'),
    user('u3', 'a1', 4, 'follow B'),
    assistant('a2', 'u3', 5, [{ type: 'text', text: 'reply B' }])
  ])
  assert.deepEqual(document.messages.map((item) => item.messageId),
    [ROOT_MESSAGE_ID, 'pi-u1', 'pi-a1', 'pi-u2', 'pi-u3', 'pi-a2'])
  assert.equal(byId(document, 'pi-u2').parentMessageId, 'pi-a1')
  assert.equal(byId(document, 'pi-u3').parentMessageId, 'pi-a1')
  assert.deepEqual(types(byId(document, ROOT_MESSAGE_ID)), ['tool_call:pi_session'])
  assertParentsFirst(document)
})
void test('a branch inside a turn splits it into consecutive assistant messages', () => {
  const document = convert([
    header(),
    user('u1', null, 1, 'question'),
    assistant('a1', 'u1', 2,
      [{ type: 'toolCall', id: 'call-1', name: 'read', arguments: { path: 'a' } }],
      { stopReason: 'toolUse' }),
    toolResult('r1', 'a1', 3, 'call-1', [{ type: 'text', text: 'one' }]),
    toolResult('r2', 'a1', 4, 'call-1', [{ type: 'text', text: 'two' }]),
    assistant('a2', 'r1', 5, [{ type: 'text', text: 'first' }]),
    assistant('a3', 'r2', 6, [{ type: 'text', text: 'second' }])
  ])
  assert.deepEqual(document.messages.map((item) => item.messageId),
    [ROOT_MESSAGE_ID, 'pi-u1', 'pi-a1', 'pi-r1', 'pi-r2'])
  assert.equal(tools(byId(document, 'pi-a1'))[0].tool_call.output,
    '----- pi -----\nthe result is in a later message')
  for (const [id, output] of [['pi-r1', 'one'], ['pi-r2', 'two']]) {
    const branch = byId(document, id)
    assert.equal(branch.parentMessageId, 'pi-a1')
    assert.equal(branch.isCreatedByUser, false)
    const call = tools(branch)[0].tool_call
    assert.deepEqual([call.id, call.name, call.args, call.output],
      ['call-1', 'read', '{"path":"a"}', output])
  }
  assert.deepEqual(byId(document, 'pi-r1').metadata.pi2lc.entryIds, ['r1', 'a2'])
})
void test('a turn too large for one LibreChat message continues in the next one', () => {
  const text = 'x'.repeat(10000)
  const lines = [
    header(),
    user('u1', null, 1, 'question'),
    assistant('a1', 'u1', 2, [{ type: 'text', text }]),
    assistant('a2', 'a1', 3, [
      { type: 'text', text },
      { type: 'toolCall', id: 'call-9', name: 'read', arguments: { path: 'b' } }
    ]),
    toolResult('r3', 'a2', 4, 'call-9', [{ type: 'text', text }])
  ]
  const session = parseSession('big.jsonl', jsonl(lines))
  const document = convertSession(session,
    { splitBytes: 50000, maxMessageBytes: 1000000 })
  assert.deepEqual(document.messages.map((item) => item.messageId),
    [ROOT_MESSAGE_ID, 'pi-u1', 'pi-a1', 'pi-r3'])
  assert.deepEqual(byId(document, 'pi-a1').metadata.pi2lc.entryIds, ['a1', 'a2'])
  assert.equal(tools(byId(document, 'pi-a1'))[0].tool_call.output,
    '----- pi -----\nthe result is in a later message')
  const rest = byId(document, 'pi-r3')
  assert.equal(rest.parentMessageId, 'pi-a1')
  const call = tools(rest)[0].tool_call
  assert.deepEqual([call.id, call.name, call.args, call.output],
    ['call-9', 'read', '{"path":"b"}', text])
  const huge = parseSession('huge.jsonl',
    jsonl([header(), user('u1', null, 1, 'y'.repeat(20000))]))
  assert.throws(() => convertSession(huge, { splitBytes: 50000, maxMessageBytes: 30000 }),
    /^Error: huge\.jsonl:2: the LibreChat message of entry u1 takes 0\.0 MiB, more than/)
})
void test('every entry and message type stays visible', () => {
  const document = convert([
    header(),
    user('u1', null, 1, 'question'),
    entry('compaction', 'c1', 'u1', 2,
      { summary: 'compacted', firstKeptEntryId: 'u1', tokensBefore: 100 }),
    entry('branch_summary', 'b1', 'c1', 3, { fromId: 'u1', summary: 'branch' }),
    entry('custom_message', 'm1', 'b1', 4,
      { customType: 'note', content: 'hello note', display: false, details: { x: 1 } }),
    entry('custom', 'k1', 'm1', 5, { customType: 'state', data: { y: 2 } }),
    entry('label', 'l1', 'k1', 6, { targetId: 'u1', label: 'start' }),
    message('x1', 'l1', 7, {
      role: 'bashExecution',
      command: 'ls',
      output: 'a.txt',
      exitCode: 0,
      cancelled: false,
      truncated: false
    }),
    message('x2', 'x1', 8, {
      role: 'custom',
      customType: 'hint',
      content: [{ type: 'text', text: 'hint text' }],
      display: true
    }),
    message('x3', 'x2', 9, { role: 'compactionSummary', summary: 'cs', tokensBefore: 5 }),
    message('x4', 'x3', 10, { role: 'branchSummary', summary: 'bs', fromId: null }),
    entry('future_type', 'z1', 'x4', 11, { foo: 1 }),
    message('z2', 'z1', 12, { role: 'futureRole', foo: 2 }),
    assistant('a1', 'z2', 13, [], { stopReason: 'error', errorMessage: 'boom' })
  ])
  const question = byId(document, 'pi-u1')
  assert.deepEqual(question.content[0], { type: 'text', text: '🏷️ start' })
  const signed = convert([header(), user('u1', null, 1, 'q'),
    entry('custom_message', 'm1', 'u1', 2, {
      customType: 'note',
      content: [{ type: 'text', text: 'body', textSignature: 'note-sig', data: 'kept' }],
      display: true,
      output: 'kept'
    })])
  const listed = entries(byId(signed, 'pi-m1'))[0]
  assert.deepEqual(listed.content,
    [{ type: 'text', text: '[shown above]', textSignature: 'note-sig', data: 'kept' }])
  assert.equal(listed.output, 'kept')
  const rest = byId(document, 'pi-c1')
  assert.deepEqual(types(rest), [
    'summary', 'tool_call:pi_compaction',
    'summary', 'tool_call:pi_branch_summary',
    'text', 'text', 'tool_call:pi_custom_message_details',
    'tool_call:pi_custom',
    'tool_call:pi_label',
    'tool_call:bash_execution',
    'text', 'text',
    'summary', 'tool_call:pi_compactionSummary',
    'summary', 'tool_call:pi_branchSummary',
    'tool_call:pi_future_type',
    'tool_call:pi_message_futureRole',
    'text', 'error',
    'tool_call:pi_entries'
  ])
  assert.deepEqual(rest.content[0],
    { type: 'summary', content: [{ type: 'text', text: 'compacted' }] })
  assert.equal((card(rest, 'pi_compaction') as Line).tokensBefore, 100)
  assert.deepEqual(rest.content[4],
    { type: 'text', text: '**custom message** `note` · display: false' })
  assert.deepEqual(rest.content[5], { type: 'text', text: 'hello note' })
  assert.deepEqual(card(rest, 'pi_custom_message_details'), { x: 1 })
  assert.deepEqual((card(rest, 'pi_custom') as Line).data, { y: 2 })
  const bash = tools(rest).find((item) => item.tool_call.name === 'bash_execution')
  assert.equal(bash?.tool_call.args, '"ls"')
  assert.equal(bash?.tool_call.output,
    'a.txt\n\n----- pi -----\nexitCode: 0\ncancelled: false\ntruncated: false')
  assert.deepEqual(rest.content.at(-2), { type: 'error', error: 'boom' })
  assert.equal(rest.sender, 'claude-x')
})
void test('tool outputs stay whole in LibreChat', () => {
  const array = '[{"text":"hello","secret":"value"}]'
  const document = convert([
    header(),
    user('u1', null, 1, 'question'),
    assistant('a1', 'u1', 2, [
      { type: 'toolCall', id: 'call-1', name: 'web_search', arguments: { q: 'x' } },
      { type: 'toolCall', id: 'call-2', name: 'read', arguments: { path: 'a' } }
    ]),
    toolResult('r1', 'a1', 3, 'call-1', [{ type: 'text', text: 'denied' }],
      { isError: true }),
    toolResult('r2', 'r1', 4, 'call-2', [{ type: 'text', text: array }]),
    assistant('a2', 'r2', 5, [
      { type: 'toolCall', id: 'call-3', name: 'read', arguments: { path: 'b' } }
    ]),
    toolResult('r3', 'a2', 6, 'call-3',
      [{ type: 'text', text: 'Error: tool call failed: nope' }])
  ])
  const [denied, listed, marked] = tools(byId(document, 'pi-a1'))
    .map((item) => item.tool_call)
  assert.equal(denied.name, 'pi-web_search')
  assert.equal(denied.output,
    `${TOOL_ERROR_PREFIX}denied\n\n----- pi -----\nisError: true`)
  assert.equal(listed.output, `${AS_IS_HEADER}\n${array}`)
  assert.equal(marked.output, `${AS_IS_HEADER}\nError: tool call failed: nope`)
  const pretty = JSON.stringify({ a: [1, 2] }, null, 2)
  for (const [raw, shown] of [
    ['  indented\nlines', `${AS_IS_HEADER}\n  indented\nlines`],
    ['{"a":1}', `${AS_IS_HEADER}\n{"a":1}`],
    ['{"id":12345678901234567890}', `${AS_IS_HEADER}\n{"id":12345678901234567890}`],
    [pretty, pretty],
    ['plain\n', 'plain\n'],
    ['', '']
  ]) {
    assert.equal(plainOutput(raw, false), shown)
    assert.equal(plainOutput(raw, true), raw)
  }
  const plain = convert([
    header(),
    user('u1', null, 1, 'question'),
    assistant('a1', 'u1', 2, [
      { type: 'toolCall', id: 'c1', name: 'read', arguments: {} },
      { type: 'toolCall', id: 'c2', name: 'read', arguments: {} }
    ]),
    toolResult('r1', 'a1', 3, 'c1', [{ type: 'text', text: '  body\n' }],
      { details: {} }),
    toolResult('r2', 'r1', 4, 'c2', [{ type: 'text', text: 'x' }],
      { details: { key: 'tail ' } })
  ])
  const answer = byId(plain, 'pi-a1')
  const [first, second] = tools(answer).map((item) => item.tool_call.output)
  assert.equal(first, `${AS_IS_HEADER}\n  body\n\n\n----- pi -----\ndetails: {}`)
  assert.equal(second, 'x\n\n----- pi -----\ndetails.key: tail ')
  const [, body, tail] = entries(answer).map((item) => item.message as Line)
  assert.deepEqual(body.content, [{ type: 'text', text: '  [shown above]\n' }])
  assert.equal(body.details, '[shown above]')
  assert.deepEqual(tail.content, [{ type: 'text', text: '[shown above]' }])
  assert.deepEqual(tail.details, { key: 'tail ' })
  assert.equal(jsonCard('x', 'n', [{ text: 'a' }]).tool_call.output,
    JSON.stringify({ items: [{ text: 'a' }] }, null, 2))
})
void test('an old session is migrated like pi does it', () => {
  const session = parseSession('old.jsonl', jsonl([
    {
      type: 'session',
      version: 1,
      id: 'old',
      timestamp: '2026-01-01T00:00:00.000Z',
      cwd: '/'
    },
    {
      type: 'message',
      timestamp: '2026-01-01T00:00:01.000Z',
      message: { role: 'user', content: 'hi', timestamp: 1 }
    },
    {
      type: 'message',
      timestamp: '2026-01-01T00:00:02.000Z',
      message: { role: 'hookMessage', customType: 'h', content: 'hook', display: true }
    },
    {
      type: 'compaction',
      timestamp: '2026-01-01T00:00:03.000Z',
      summary: 's',
      firstKeptEntryIndex: 1,
      tokensBefore: 1
    }
  ]))
  assert.deepEqual(session.entries.map((item) => [item.id, item.parentId]),
    [['v1-1', null], ['v1-2', 'v1-1'], ['v1-3', 'v1-2']])
  assert.equal((session.entries[1].message as Line).role, 'custom')
  assert.equal(session.entries[2].firstKeptEntryId, 'v1-1')
  assert.equal('firstKeptEntryIndex' in session.entries[2], false)
  assert.equal(convertSession(session).messages.length, 3)
  const hook = { role: 'hookMessage' }
  const headless = parseSession('headless.jsonl', jsonl([
    { type: 'message', timestamp: '2026-01-01T00:00:01.000Z', message: hook }
  ]))
  assert.equal((headless.entries[0].message as Line).role, 'custom')
  const numbered = parseSession('numbered.jsonl', jsonl([
    { type: 'message', id: 'h1', parentId: null, timestamp: '', message: hook },
    { type: 'message', id: 'h2', parentId: 'h1', timestamp: '', message: hook }
  ]))
  assert.deepEqual(numbered.entries.map((item) => [item.id, item.parentId]),
    [['h1', null], ['h2', 'h1']])
  assert.equal((numbered.entries[1].message as Line).role, 'custom')
  assert.throws(() => parseSession('partly.jsonl', jsonl([
    { type: 'message', id: 'h1', parentId: null, timestamp: '', message: hook },
    { type: 'message', timestamp: '', message: hook }
  ])), /partly\.jsonl:2: an entry has no id/)
})
void test('broken sessions fail with a clear error', () => {
  assert.throws(() => parseSession('f.jsonl', '{"type":"session","id":"x"}\n{bad\n'),
    /f\.jsonl:2: invalid JSON/)
  assert.throws(() => parseSession('f.jsonl', jsonl([header(), user('u1', null, 1, 'a'),
    user('u1', null, 2, 'b')])), /f\.jsonl:3: id u1 repeats line 2/)
  const cycle = [header(), user('c1', 'u1', 1, 'child'), user('u1', 'u2', 2, 'a'),
    user('u2', 'u1', 3, 'b')]
  assert.throws(() => convert(cycle),
    /3 entries are not reachable .*: line 3 \(u1\), line 4 \(u2\)$/)
})
void test('arguments and names stay readable in LibreChat', () => {
  assert.equal(formatArgs(undefined), '')
  assert.equal(formatArgs('ls -la'), '"ls -la"')
  assert.equal(formatArgs({ path: 'a', limit: 3 }), '{"path":"a","limit":3}')
  const value = { edits: [{ oldText: 'a', newText: 'b' }] }
  const nested = JSON.parse(formatArgs(value)) as string
  assert.equal(nested, JSON.stringify(value, null, 2))
  assert.equal(toolName('server_mcp_tool'), 'server_mcp-tool')
  assert.equal(toolName('lc_transfer_to_x'), 'pi-lc_transfer_to_x')
  assert.equal(toolName(''), '(no name)')
  assert.deepEqual(imageSize(PNG), { width: 1, height: 1 })
  assert.deepEqual(imageSize(png(48, 32)), { width: 48, height: 32 })
  assert.equal(imageSize('AAAA'), undefined)
})
void test('a result takes the call of its own branch when ids repeat', () => {
  const call = (name: string, arg: string): Line[] => [{
    type: 'toolCall', id: 'call_0', name, arguments: { [arg]: name }
  }]
  const bare = { toolName: undefined }
  const document = convert([
    header(),
    user('u1', null, 1, 'question'),
    assistant('aX', 'u1', 2, call('read', 'path'), { stopReason: 'toolUse' }),
    assistant('aY', 'u1', 3, call('bash', 'command'), { stopReason: 'toolUse' }),
    toolResult('rX1', 'aX', 4, 'call_0', [{ type: 'text', text: 'x one' }], bare),
    toolResult('rX2', 'aX', 5, 'call_0', [{ type: 'text', text: 'x two' }], bare),
    toolResult('rY1', 'aY', 6, 'call_0', [{ type: 'text', text: 'y one' }], bare),
    toolResult('rY2', 'aY', 7, 'call_0', [{ type: 'text', text: 'y two' }], bare)
  ])
  for (const [id, name, args] of [
    ['pi-rX1', 'read', '{"path":"read"}'], ['pi-rX2', 'read', '{"path":"read"}'],
    ['pi-rY1', 'bash', '{"command":"bash"}'], ['pi-rY2', 'bash', '{"command":"bash"}']
  ]) {
    const result = tools(byId(document, id))[0].tool_call
    assert.deepEqual([result.name, result.args], [name, args], id)
  }
  const other = convert([
    header(),
    user('u1', null, 1, 'question'),
    assistant('aX', 'u1', 2, call('read', 'path'), { stopReason: 'toolUse' }),
    assistant('aY', 'u1', 3, call('bash', 'command'), { stopReason: 'toolUse' }),
    toolResult('lost', 'u1', 4, 'call_0', [{ type: 'text', text: 'none' }], bare)
  ])
  const lost = tools(byId(other, 'pi-lost'))[0].tool_call
  assert.deepEqual([lost.name, lost.args], ['(no name)', ''])
  assert.equal(lost.output, 'none\n\n----- pi -----\nthe call is not on this ' +
    'branch, so its arguments are unknown')
})
void test('a result without a call on its branch takes the only call of its id', () => {
  const document = convert([
    header(),
    user('u1', null, 1, 'question'),
    assistant('aX', 'u1', 2, [
      { type: 'toolCall', id: 'call_0', name: 'read', arguments: { path: 'only' } }
    ], { stopReason: 'toolUse' }),
    toolResult('lost', 'u1', 4, 'call_0', [{ type: 'text', text: 'none' }],
      { toolName: undefined })
  ])
  const lost = tools(byId(document, 'pi-lost'))[0].tool_call
  assert.deepEqual([lost.name, lost.args, lost.output],
    ['read', '{"path":"only"}', 'none'])
})
void test('a result of a repeated id with no call on its branch has no arguments', () => {
  const call = (name: string): Line[] => [{
    type: 'toolCall', id: 'call_0', name, arguments: { value: name }
  }]
  const bare = { toolName: undefined }
  const document = convert([
    header(),
    user('u1', null, 1, 'question'),
    assistant('aX', 'u1', 2, call('read'), { stopReason: 'toolUse' }),
    assistant('aY', 'u1', 3, call('bash'), { stopReason: 'toolUse' }),
    assistant('aZ', 'u1', 4, [{ type: 'text', text: 'no call' }]),
    toolResult('lost', 'aZ', 5, 'call_0', [{ type: 'text', text: 'none' }], bare),
    toolResult('plain', 'aZ', 6, 'call_0', [], { isError: false, toolName: 'grep' })
  ])
  const note = '----- pi -----\nthe call is not on this branch, so its arguments ' +
    'are unknown'
  const lost = tools(byId(document, 'pi-lost'))[0].tool_call
  assert.deepEqual([lost.name, lost.args, lost.output],
    ['(no name)', '', `none\n\n${note}`])
  const plain = tools(byId(document, 'pi-plain'))[0].tool_call
  assert.deepEqual([plain.name, plain.args, plain.output], ['grep', '', note])
})
void test('a call says its result is later only if the result is below it', () => {
  const call = (name: string): Line[] => [{
    type: 'toolCall', id: 'call_0', name, arguments: { value: name }
  }]
  const document = convert([
    header(),
    user('u1', null, 1, 'question'),
    assistant('aX', 'u1', 2, call('read'), { stopReason: 'toolUse' }),
    assistant('aY', 'u1', 3, call('bash'), { stopReason: 'toolUse' }),
    toolResult('rY', 'aY', 4, 'call_0', [{ type: 'text', text: 'y' }]),
    assistant('aW', 'u1', 5, call('grep'), { stopReason: 'toolUse' }),
    toolResult('rW1', 'aW', 6, 'call_0', [{ type: 'text', text: 'w one' }]),
    toolResult('rW2', 'aW', 7, 'call_0', [{ type: 'text', text: 'w two' }])
  ])
  const output = (id: string): string => tools(byId(document, id))[0].tool_call.output
  assert.equal(output('pi-aX'), '')
  assert.equal(output('pi-aY'), 'y')
  assert.equal(output('pi-aW'), '----- pi -----\nthe result is in a later message')
  const next = convert([
    header(),
    user('u1', null, 1, 'question'),
    assistant('a1', 'u1', 2, call('read'), { stopReason: 'toolUse' }),
    toolResult('r1', 'a1', 3, 'call_0', [{ type: 'text', text: 'one' }]),
    toolResult('r2', 'a1', 4, 'call_0', [{ type: 'text', text: 'two' }]),
    assistant('b1', 'u1', 5, call('bash'), { stopReason: 'toolUse' })
  ])
  assert.equal(tools(byId(next, 'pi-a1'))[0].tool_call.output,
    '----- pi -----\nthe result is in a later message')
  assert.equal(tools(byId(next, 'pi-b1'))[0].tool_call.output, '')
})
void test('a result in the same chain uses the nearest call of a repeated id', () => {
  const document = convert([
    header(),
    user('u1', null, 1, 'question'),
    assistant('a1', 'u1', 2, [
      { type: 'toolCall', id: 'call_0', name: 'read', arguments: { path: 'first' } }
    ]),
    toolResult('r1', 'a1', 3, 'call_0', [{ type: 'text', text: 'one' }]),
    assistant('a2', 'r1', 4, [
      { type: 'toolCall', id: 'call_0', name: 'bash', arguments: { command: 'second' } }
    ]),
    toolResult('r2', 'a2', 5, 'call_0', [{ type: 'text', text: 'two' }]),
    assistant('a3', 'r2', 6, [{ type: 'text', text: 'end' }]),
    assistant('a4', 'r2', 7, [{ type: 'text', text: 'other end' }]),
    toolResult('late', 'a3', 8, 'call_0', [{ type: 'text', text: 'late' }],
      { toolName: undefined }),
    assistant('aZ', 'u1', 9, [
      { type: 'toolCall', id: 'call_0', name: 'grep', arguments: { pattern: 'z' } }
    ])
  ])
  const calls = tools(byId(document, 'pi-a1')).map((item) => item.tool_call)
    .filter((item) => item.name !== 'pi_entries')
  assert.deepEqual(calls.map((item) => [item.name, item.args, item.output]), [
    ['read', '{"path":"first"}', 'one'], ['bash', '{"command":"second"}', 'two']
  ])
  const late = tools(byId(document, 'pi-a3'))[0].tool_call
  assert.deepEqual([late.name, late.args], ['bash', '{"command":"second"}'])
})
void test('a message is limited by its BSON size and not by its JSON text', () => {
  const crlf = 'x\r\n'.repeat(4 * 1024 * 1024)
  const lines = (text: string): Line[] => [
    header(),
    user('u1', null, 1, 'question'),
    assistant('a1', 'u1', 2, [
      { type: 'toolCall', id: 'c1', name: 'read', arguments: { path: 'a' } }
    ]),
    toolResult('r1', 'a1', 3, 'c1', [{ type: 'text', text }])
  ]
  const document = convert(lines(crlf))
  const result = byId(document, 'pi-r1')
  assert.equal(tools(result)[0].tool_call.output, crlf)
  const bytes = bsonBytes(result)
  assert.ok(bytes > 12 * 1024 * 1024 && bytes < 13 * 1024 * 1024, String(bytes))
  assert.ok(Buffer.byteLength(JSON.stringify(result)) > 15 * 1024 * 1024)
  assert.throws(() => convert(lines('x'.repeat(16 * 1024 * 1024))),
    /:4: the LibreChat message of entry r1 takes 16\.\d MiB, more than LibreChat can/)
})
void test('the size limit is the BSON size of the largest message', () => {
  const awkward = 'line one\r\nline "two"\u0001\u0007 é 😀\r\n'
  const session = parseSession('s.jsonl', jsonl([
    header(),
    user('u1', null, 1, [
      { type: 'text', text: awkward.repeat(50) },
      { type: 'image', mimeType: 'image/png', data: png(48, 32) }
    ]),
    assistant('a1', 'u1', 2, [
      { type: 'toolCall', id: 'c1', name: 'bash', arguments: { command: awkward } }
    ]),
    toolResult('r1', 'a1', 3, 'c1', [
      { type: 'text', text: awkward.repeat(100) },
      { type: 'image', mimeType: 'image/png', data: png(40, 40) }
    ], { details: { note: awkward } })
  ]))
  const document = convertSession(session)
  const largest = Math.max(...document.messages.map((item) => bsonBytes(item)))
  const fits = { splitBytes: 1e9, maxMessageBytes: largest }
  assert.equal(convertSession(session, fits).messages.length, document.messages.length)
  assert.throws(() => convertSession(session, { ...fits, maxMessageBytes: largest - 1 }),
    /more than LibreChat can store/)
})
void test('a turn splits by the BSON size of its entries', () => {
  const crlf = 'a\r\n'.repeat(1000)
  const plain = 'a__'.repeat(1000)
  const ids = (text: string): string[] => {
    const lines = [header(), user('u1', null, 1, 'question')]
    let parent = 'u1'
    for (let index = 0; index < 4; index++) {
      const call = `c${index}`
      lines.push(
        assistant(`a${index}`, parent, 2 * index + 2, [
          { type: 'toolCall', id: call, name: 'read', arguments: { path: 'a' } }
        ]),
        toolResult(`r${index}`, `a${index}`, 2 * index + 3, call,
          [{ type: 'text', text }]))
      parent = `r${index}`
    }
    const session = parseSession('t.jsonl', jsonl(lines))
    const limits = { splitBytes: 9000, maxMessageBytes: 1e9 }
    return convertSession(session, limits).messages.map((item) => item.messageId)
  }
  assert.deepEqual(ids(crlf), ids(plain))
})
void test('whitespace of flat arguments stays visible in LibreChat', () => {
  const lossy: Line[] = [
    { path: 'a.txt', content: 'one\ntwo\n' },
    { command: "cat <<'EOF' > f.sh\n  echo $HOME\n\techo tab\nEOF" },
    { text: ' lead' }, { text: 'trail ' }, { text: 'a  b' }, { text: '   ' },
    { text: 'a\r\nb' }, { text: 'a\tb' }, { text: 'a\u00a0b' }, { text: 'bell\u0007' },
    { text: 'ok', 'two  words': 'x' }
  ]
  for (const value of lossy) {
    const shown: unknown = JSON.parse(formatArgs(value))
    assert.equal(typeof shown, 'string', JSON.stringify(value))
    assert.deepEqual(JSON.parse(shown as string), value)
    for (const text of Object.values(value)) {
      assert.ok((shown as string).includes(JSON.stringify(text).slice(1, -1)))
    }
  }
  const plain = { path: 'a b', limit: 3, flag: true, none: null, empty: '', é: 'ü' }
  assert.deepEqual(JSON.parse(formatArgs(plain)), plain)
  assert.deepEqual(JSON.parse(formatArgs({ text: 'a b c', other: 'x y' })),
    { text: 'a b c', other: 'x y' })
})
void test('calls with whitespace in their arguments show them whole', () => {
  const content = 'first\n\n  second\tcell\n'
  const command = "cat <<'EOF' > run.sh\necho  one\nEOF"
  const document = convert([
    header(),
    user('u1', null, 1, 'question'),
    assistant('a1', 'u1', 2, [
      {
        type: 'toolCall', id: 'c1', name: 'write', arguments: { path: 'a.txt', content }
      },
      { type: 'toolCall', id: 'c2', name: 'bash', arguments: { command } },
      { type: 'toolCall', id: 'c3', name: 'read', arguments: { path: 'a.txt' } }
    ]),
    message('x1', 'a1', 3, { role: 'bashExecution', command, output: 'ok' })
  ])
  const [write, bash, read, shell] = tools(byId(document, 'pi-a1'))
    .map((item) => item.tool_call.args)
  assert.deepEqual(JSON.parse(JSON.parse(write) as string), { path: 'a.txt', content })
  assert.deepEqual(JSON.parse(JSON.parse(bash) as string), { command })
  assert.deepEqual(JSON.parse(read), { path: 'a.txt' })
  assert.equal(JSON.parse(shell), command)
  const [first, run] = entries(byId(document, 'pi-a1'))
  assert.equal((run.message as Line).command, '[shown above]')
  const blocks = (first.message as Line).content as Line[]
  assert.deepEqual(blocks.map((block) => block.arguments),
    ['[shown above]', '[shown above]', '[shown above]'])
})
void test('a shown field of an unexpected type stays in the entry list', () => {
  const document = convert([
    header(),
    user('u1', null, 1, 'question'),
    message('a1', 'u1', 2,
      { role: 'assistant', content: 'a string', stopReason: 'stop' }),
    assistant('a2', 'a1', 3, [
      { type: 'text', text: 5 },
      { type: 'thinking', thinking: 7 },
      { type: 'text', text: 'ok' },
      { type: 'thinking', thinking: 'plan' }
    ]),
    message('x1', 'a2', 4, { role: 'bashExecution', command: 5, output: { n: 1 } }),
    message('x2', 'x1', 5, { role: 'bashExecution', command: 'ls', output: 'ok' }),
    message('c1', 'x2', 6, { role: 'compactionSummary', summary: 5 }),
    message('c2', 'c1', 7, { role: 'branchSummary', summary: 'kept' }),
    message('m1', 'c2', 8,
      { role: 'custom', customType: 't', content: 5, display: true }),
    message('r1', 'm1', 9, { role: 'toolResult', toolCallId: 'k', content: 5 }),
    entry('compaction', 'k1', 'r1', 10, { summary: 5, firstKeptEntryId: 'u1' }),
    entry('branch_summary', 'k2', 'k1', 11, { summary: 'text', fromId: 'u1' })
  ])
  const listed = entries(byId(document, 'pi-a1')).map((item) => item.message as Line)
  assert.equal(listed[0].content, 'a string')
  assert.deepEqual(listed[1].content, [
    { type: 'text', text: 5 },
    { type: 'thinking', thinking: 7 },
    { type: 'text', text: '[shown above]' },
    { type: 'thinking', thinking: '[shown above]' }
  ])
  assert.deepEqual([listed[2].command, listed[2].output], [5, { n: 1 }])
  assert.deepEqual([listed[3].command, listed[3].output],
    ['[shown above]', '[shown above]'])
  assert.equal(listed[4].summary, 5)
  assert.equal(listed[5].summary, '[shown above]')
  assert.equal(listed[6].content, 5)
  assert.equal(listed[7].content, 5)
  const answer = byId(document, 'pi-a1')
  const rest = entries(answer)
  assert.deepEqual(card(answer, 'pi_compaction'),
    entry('compaction', 'k1', 'r1', 10, { summary: 5, firstKeptEntryId: 'u1' }))
  assert.equal(rest[8].rest, '[shown above]')
  assert.deepEqual(rest[9].rest, '[shown above]')
})
void test('a user message with content of an unexpected type keeps it', () => {
  const document = convert([
    header(), message('u1', null, 1, { role: 'user', content: 5 })
  ])
  const listed = entries(byId(document, 'pi-u1')).map((item) => item.message as Line)
  assert.equal(listed[0].content, 5)
})
void test('a result of an id with no call in the session says so', () => {
  const document = convert([
    header(),
    user('u1', null, 1, 'question'),
    assistant('a1', 'u1', 2, [
      { type: 'toolCall', id: 'call_0', name: 'read', arguments: { path: 'known' } }
    ], { stopReason: 'toolUse' }),
    toolResult('ok', 'a1', 3, 'call_0', [{ type: 'text', text: 'fine' }]),
    toolResult('ghost', 'a1', 4, 'call_9', [{ type: 'text', text: 'none' }],
      { toolName: undefined }),
    toolResult('named', 'a1', 5, 'call_8', [], { toolName: 'grep' })
  ])
  const output = (id: string): string => tools(byId(document, id))[0].tool_call.output
  assert.equal(output('pi-ok'), 'fine')
  const note = '----- pi -----\nthe call is not in the session, so its arguments ' +
    'are unknown'
  const ghost = tools(byId(document, 'pi-ghost'))[0].tool_call
  assert.deepEqual([ghost.name, ghost.args, ghost.output],
    ['(no name)', '', `none\n\n${note}`])
  const named = tools(byId(document, 'pi-named'))[0].tool_call
  assert.deepEqual([named.name, named.args, named.output], ['grep', '', note])
  assert.equal(note.includes('not on this branch'), false)
})
