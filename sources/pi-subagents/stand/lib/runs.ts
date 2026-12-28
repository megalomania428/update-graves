// cspell:ignore subsessions
// Readers and actions that the scenarios of hosted children share: the children of a
// parent in pi-web and their ledgers, the holds of the provider and of the extensions
// of the stand, the records a parent keeps, the events of caller-owned runs and the
// requests of the session daemon.
// cspell:ignore sessiond
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { classify } from '../../../../harness/pi-dev/extensions/warmup-waiting.ts'
import {
  eventsOf, jsonLines, rpc, sameFile, sessionStatus, waitFor, type AnyStand, type Dirs,
  type Entry, type Loose, type WebStand
} from './stand.ts'

// The prompt that makes the parent of the provider call the subagent tool with params.
export function launch (params: Entry): string {
  return `LAUNCH ${JSON.stringify(params)}`
}

// pi-web accepts a prompt before the turn starts; this waits for the end of the turn.
export async function parentIdle (s: WebStand): Promise<void> {
  await waitFor('the parent to end its turn', async () =>
    (await sessionStatus(s, s.parentId)).isStreaming === false)
}

// The `hold` lines of the audit, of one hold when it is named.
export function holds (d: Dirs, id?: string): Entry[] {
  return jsonLines(d.audit).filter((line) => line.event === 'hold' &&
    (id === undefined || line.hold === id))
}

export async function waitForHold (d: Dirs, id: string): Promise<Entry> {
  return await waitFor(`the hold ${id}`, () => holds(d, id)[0])
}

// A file next to the audit that switches a hold on or releases it.
export function mark (d: Dirs, name: string): void {
  fs.writeFileSync(`${d.audit}.${name}`, '')
}

export function release (d: Dirs, id: string): void {
  mark(d, `release-${id}`)
}

// A bash hold of the provider marks its start, so the tool runs for sure.
export function bashStarted (d: Dirs, id: string): boolean {
  return fs.existsSync(`${d.audit}.started-${id}`)
}

// The calls of one model that answered, without the `call` and `hold` lines.
export function answersOf (d: Dirs, model: string): Entry[] {
  return jsonLines(d.audit).filter((line) => line.model === model && line.event === undefined)
}

export function parentCalls (d: Dirs): number {
  return answersOf(d, 'parent').length
}

export function parentAnswers (d: Dirs, marker: string): Entry[] {
  return answersOf(d, 'parent').filter((line) => JSON.stringify(line.content).includes(marker))
}

// The text of an answer of the audit, without its tool calls.
export function answerText (line: Entry): string {
  return line.content.map((part: Entry) => part.text ?? '').join('\n')
}

export function notices (d: Dirs): Entry[] {
  return parentAnswers(d, 'PARENT_NOTIFIED')
}

export function doneLines (d: Dirs): Entry[] {
  return parentAnswers(d, 'PARENT_DONE')
}

// The sessions of the project as the browser lists them.
export async function sessionsOf (s: WebStand): Promise<Entry[]> {
  const reply = await s.web('GET', `/api/sessions?cwd=${encodeURIComponent(s.work)}`)
  assert.equal(reply.status, 200, `the sessions are listed: ${JSON.stringify(reply.body)}`)
  const sessions = reply.body as Entry[]
  for (const session of sessions) {
    assert.ok(typeof session.id === 'string' && session.id !== '',
      `a listed session has an id: ${JSON.stringify(session)}`)
  }
  return sessions
}

// pi-web names the parent by the path it gave the stand; a path of another form of the
// same file counts as well.
function isParentFile (parentFile: string, file: unknown): boolean {
  if (typeof file !== 'string') return false
  if (file === parentFile) return true
  return fs.existsSync(file) && fs.existsSync(parentFile) && sameFile(file, parentFile)
}

export async function childrenOf (s: WebStand, parentFile = s.parentFile): Promise<Entry[]> {
  return (await sessionsOf(s)).filter((session) => isParentFile(parentFile, session.parentSessionPath))
}

export function ledgerDir (d: Dirs): string {
  return path.join(d.agentDir, 'pi-subagents', 'web-children')
}

export function ledgerOf (d: Dirs, id: string): Entry {
  return JSON.parse(fs.readFileSync(path.join(ledgerDir(d), `${id}.json`), 'utf8'))
}

// The completion records of the children in a session file, of one child when named.
export function completionsOf (file: string, childId?: string): Entry[] {
  return jsonLines(file).filter((entry) => entry.type === 'custom_message' &&
    entry.customType === 'subsession.completion' &&
    (childId === undefined || entry.details?.sessionId === childId))
}

export function linksOf (file: string): Entry[] {
  return jsonLines(file).filter((entry) => entry.type === 'custom' &&
    entry.customType === 'pi-web.subsession.link')
}

// What warmup-waiting.ts decides for the parent now: `subsessions` while it waits for a
// tracked child.
export function waitingOf (s: AnyStand): string {
  const entries = jsonLines(s.parentFile)
  return classify(entries.slice(1) as never, s.parentId, entries[0], Date.now())
}

// The run id of a spawn or resume reply of the RPC.
export function runIdOf (reply: Loose): string | undefined {
  const data = reply?.data
  const id: unknown = data?.details?.runId ?? data?.details?.asyncId ?? data?.runId ?? data?.id
  if (id === undefined || id === null) return undefined
  assert.ok(typeof id === 'string' && id !== '', `the run id is a string: ${JSON.stringify(reply)}`)
  return id
}

export function completeEvents (d: Dirs, runId?: string): Entry[] {
  return eventsOf(d, 'subagent:async-complete').filter((data) =>
    runId === undefined || (data.runId ?? data.id) === runId)
}

export async function awaitEvent (d: Dirs, runId: string, timeoutMs?: number): Promise<Entry> {
  return await waitFor(`the completion event of ${runId}`, () => completeEvents(d, runId)[0], timeoutMs)
}

// A caller-owned run by its id and the reference the RPC takes: the session of the child
// in pi-web, the run itself in a terminal Pi.
export interface OwnedChild {
  runId: string
  ref: string
}

export async function spawnOwned (s: AnyStand, task: string): Promise<OwnedChild> {
  const known = new Set(s.mode === 'web' ? (await childrenOf(s)).map((child) => String(child.id)) : [])
  const spawned = await rpc(s, 'spawn', { agent: 'web-open', task, callerOwned: true })
  assert.equal(spawned.success, true, `spawn: ${JSON.stringify(spawned)}`)
  const runId = runIdOf(spawned)
  assert.ok(runId !== undefined && runId !== '', 'the spawn reply carries a run id')
  if (s.mode === 'terminal') return { runId, ref: runId }
  const child = await waitFor('the child session', async () =>
    (await childrenOf(s)).find((session) => !known.has(String(session.id))))
  return { runId, ref: String(child.id) }
}

// The records the chat of the parent shows: in pi-web the custom messages of its file,
// in a terminal Pi the custom messages it reports.
export async function anyRecords (s: AnyStand): Promise<Entry[]> {
  if (s.mode === 'web') {
    return jsonLines(s.parentFile).filter((entry) => entry.type === 'custom_message' &&
      entry.display !== false)
  }
  const reply = await s.command({ type: 'get_messages' })
  return (reply.data?.messages ?? []).filter((message: Entry) => message.role === 'custom' &&
    message.display !== false)
}

// The records of the end of a run in the chat of the parent: the notice of the child in
// pi-web, the subagent-notify message in a terminal Pi.
export async function visibleRecords (s: AnyStand): Promise<Entry[]> {
  const type = s.mode === 'web' ? 'subsession.completion' : 'subagent-notify'
  return (await anyRecords(s)).filter((record) => record.customType === type)
}

// The JSON lines of the log of pi-web, among them the requests of the session daemon.
export function daemonRequests (s: WebStand): Entry[] {
  return s.logText().split('\n').filter((line) => line !== '').flatMap((line) => {
    try {
      return [JSON.parse(line) as Entry]
    } catch {
      return []
    }
  })
}

// The requests of the daemon for sessions that got an answer, with its status code.
export function statusCodes (s: WebStand): Entry[] {
  const requests = new Map<unknown, Entry>()
  const out: Entry[] = []
  for (const entry of daemonRequests(s)) {
    if (entry.req !== undefined && /^\/sessions\//.test(String(entry.req.url ?? ''))) {
      requests.set(entry.reqId, entry.req)
    }
    const req = requests.get(entry.reqId)
    if (entry.res !== undefined && req !== undefined) out.push({ ...req, status: entry.res.statusCode })
  }
  return out
}

// Stops the runtime of a session of pi-web and waits until the daemon holds one runtime
// less.
export async function stopRuntime (s: WebStand, id: string = s.parentId): Promise<void> {
  const before = await s.active()
  const reply = await s.web('POST', `/api/sessions/${id}/stop`, { cwd: s.work })
  assert.equal(reply.status, 200, `the runtime of ${id} is stopped: ${JSON.stringify(reply.body)}`)
  await waitFor(`the runtime of ${id} to close`, async () => (await s.active()) < before, 30_000)
}

// Reloads the parent like /reload and waits for its new session start in the RPC log.
export async function reloadParent (s: AnyStand): Promise<void> {
  const starts = (): number => jsonLines(s.rpcFile).filter((line) =>
    line.event === 'session_start' && line.sessionId === s.parentId).length
  const before = starts()
  if (s.mode === 'web') {
    const reply = await s.web('POST', `/api/sessions/${s.parentId}/reload`, { cwd: s.work })
    assert.equal(reply.status, 200, `reload: ${JSON.stringify(reply.body)}`)
  } else {
    await s.send('/stand-reload')
  }
  await waitFor('the parent to start again after the reload', () => starts() > before)
}
