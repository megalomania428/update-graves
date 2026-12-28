// 20261223-01-run-activity, scenario 3: the turns view against the session file, a parallel
// batch with its pending and running calls, the cuts of a long turn; the same form in
// pi-web and in a terminal Pi.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bothModes, jsonLines, rpc, waitFor, type Entry } from '../lib/stand.ts'
import { awaitEvent, bashStarted, release, spawnOwned } from '../lib/runs.ts'
import { RUN_END_LIMIT_MS, details, resumeOwned, sessionFileOf } from './helpers.ts'

const CUT = '… (truncated)'
// The limits of the view: the text of a turn, the arguments of a call, the calls of a turn.
const TEXT_LIMIT = 2000
const ARGS_LIMIT = 200
const TOOLS_LIMIT = 30
const VIEW = { view: 'turns', turns: 50 }

const clip = (text: string): string => text.length > TEXT_LIMIT
  ? `${text.slice(0, TEXT_LIMIT - CUT.length)}${CUT}`
  : text

function messagesOf (file: string, role: string): Entry[] {
  return jsonLines(file).filter((entry) => entry.type === 'message' && entry.message?.role === role)
    .map((entry) => entry.message)
}

const textOf = (message: Entry): string => typeof message.content === 'string'
  ? message.content
  : message.content.filter((part: Entry) => part.type === 'text').map((part: Entry) => part.text).join('\n')

const outcomesOf = (tools: Entry[]): unknown[] => tools.map((tool) => tool.outcome)

void test('the turns view equals the session file', async () => {
  const shapes = new Map<string, unknown>()
  await bothModes('turns view', async (s) => {
    let child = await spawnOwned(s, 'PARALLEL#3 batch')
    const calls = ['par_1', 'par_2', 'par_3']
    await waitFor('the three calls to run', () => calls.every((id) => bashStarted(s, id)))
    const batchNow = async (): Promise<Entry[]> =>
      (await details(s, child.ref, VIEW)).turns.items.at(-1)?.tools ?? []
    await waitFor('the view to show three running calls', async () => {
      const outcomes = outcomesOf(await batchNow())
      return outcomes.length === 3 && outcomes.every((outcome) => outcome === 'running')
    })
    // The first call ends while the others hold, so its result is not in the file yet.
    release(s, 'par_1')
    const tools = await waitFor('the view to show the end of the first call', async () => {
      const now = await batchNow()
      return now[0]?.outcome !== 'running' && now
    })
    assert.deepEqual(outcomesOf(tools), ['pending', 'running', 'running'])
    for (const tool of tools.slice(1)) assert.ok(tool.startedAt, 'running calls carry their starts')
    release(s, 'par_2')
    release(s, 'par_3')
    await awaitEvent(s, child.runId, RUN_END_LIMIT_MS)
    const batch: Entry[] = (await details(s, child.ref, VIEW)).turns.items.at(-2).tools
    assert.deepEqual(outcomesOf(batch), ['ok', 'ok', 'ok'])
    assert.ok(batch.every((tool) => tool.approximate === true), 'approximate on all three')
    assert.equal(new Set(batch.map((tool) => tool.endedAt)).size, 1, 'a common end')
    child = await resumeOwned(s, child, 'LONG# long turn')
    await awaitEvent(s, child.runId, RUN_END_LIMIT_MS)
    const { turns } = await details(s, child.ref, VIEW)
    const items: Entry[] = turns.items
    const file = sessionFileOf(s, child)
    const messages = messagesOf(file, 'assistant')
    const results = new Map(messagesOf(file, 'toolResult').map((message) => [message.toolCallId, message]))
    assert.equal(turns.total, messages.length, 'the number of turns equals the assistant messages of the file')
    assert.equal(items.length, messages.length)
    messages.forEach((message, index) => {
      const turn = items[index]
      const name = `turn ${index + 1}`
      assert.equal(turn.number, index + 1)
      assert.equal(turn.text, clip(textOf(message)), `text of ${name}`)
      const own: Entry[] = message.content.filter((part: Entry) => part.type === 'toolCall').slice(0, TOOLS_LIMIT)
      assert.deepEqual(turn.tools.map((tool: Entry) => [tool.id, tool.name]),
        own.map((call) => [call.id, call.name]), `tools of ${name}`)
      assert.deepEqual(outcomesOf(turn.tools), own.map((call) =>
        results.has(call.id) && !(results.get(call.id)?.isError as boolean) ? 'ok' : 'error'), `outcomes of ${name}`)
    })
    const long = items[items.length - 2]
    assert.ok(long.text.endsWith(CUT), 'the text of the long turn is cut with the mark')
    assert.equal(long.text.length, TEXT_LIMIT)
    assert.equal(long.tools.length, TOOLS_LIMIT)
    assert.equal(long.toolsTruncated, true)
    assert.ok(long.tools.every((tool: Entry) => tool.args.endsWith(CUT) === true && tool.args.length === ARGS_LIMIT),
      'arguments are cut with the mark')
    const text: unknown = (await rpc(s, 'status', { id: child.ref, ...VIEW })).data.text
    assert.ok(typeof text === 'string' && text.includes(CUT), 'the view text carries the mark of the cut')
    assert.ok(text.trimEnd().split('\n').includes(`  ${CUT}`), 'the view text names the cut of the list of tools')
    shapes.set(s.mode, items.slice(-4).map((turn) => ({
      text: turn.text.replace(/^WORKER_DONE for Task: /, 'WORKER_DONE for '),
      stop: turn.stopReason,
      tools: turn.tools.map((tool: Entry) => [tool.name, tool.args, tool.outcome, tool.approximate === true]),
      truncated: turn.toolsTruncated === true
    })))
    if (s.mode === 'web') return
    const transcript: unknown = (await rpc(s, 'status', { id: child.ref, view: 'transcript', lines: 500 })).data.text
    assert.ok(typeof transcript === 'string', 'the transcript is a text')
    // The transcript is that of the current run, without the turns of earlier runs.
    const own = items.filter((turn) => turn.runId === child.runId)
    assert.ok(own.length >= 2, `the turns of the current run are named: ${own.length}`)
    for (const turn of own) {
      const snippet = turn.text.split('\n')[0].slice(0, 60)
      assert.ok(snippet !== '' && transcript.includes(snippet), `the transcript holds turn ${String(turn.number)}: ${String(snippet)}`)
    }
    assert.deepEqual(shapes.get('terminal'), shapes.get('web'), 'the turns have the same form in both modes')
  })
})
