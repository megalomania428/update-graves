import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { rpc, type AnyStand, type Dirs, type Entry } from '../lib/stand.ts'
import { ledgerDir, ledgerOf, runIdOf, type OwnedChild } from '../lib/runs.ts'

// The limit for the end of a run whose work the scenario has just released.
export const RUN_END_LIMIT_MS = 120_000

export async function details (s: AnyStand, ref: string, extra: Entry = {}): Promise<Entry> {
  const reply = await rpc(s, 'status', { id: ref, ...extra })
  assert.equal(reply.success, true, `status of ${ref}: ${JSON.stringify(reply)}`)
  return reply.data.details
}

// A resume gives a new run: in pi-web the session of the child stays the reference, in a
// terminal Pi the new run becomes it.
export async function resumeOwned (
  s: AnyStand, child: OwnedChild, message: string
): Promise<OwnedChild> {
  const resumed = await rpc(s, 'resume', { id: child.ref, message, callerOwned: true })
  assert.equal(resumed.success, true, `resume: ${JSON.stringify(resumed)}`)
  const runId = runIdOf(resumed)
  assert.ok(runId !== undefined && runId !== '' && runId !== child.runId, `a new run id: ${String(runId)}`)
  return { runId, ref: s.mode === 'web' ? child.ref : runId }
}

export function sessionFileOf (s: AnyStand, child: OwnedChild): string {
  const status = path.join(s.tempRoot, 'async-subagent-runs', child.runId, 'status.json')
  const file: unknown = s.mode === 'web'
    ? ledgerOf(s, child.ref).sessionFile
    : JSON.parse(fs.readFileSync(status, 'utf8')).steps[0].sessionFile
  assert.ok(typeof file === 'string' && file !== '', `the run of ${child.ref} names a session file: ${JSON.stringify(file)}`)
  return file
}

// The activity file pi-web children keep next to their ledger.
export function readActivity (d: Dirs, id: string): Entry | undefined {
  const file = path.join(ledgerDir(d), `${id}.activity`)
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined
}
