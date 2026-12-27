import * as fs from 'node:fs'
import * as path from 'node:path'
import { jsonLines, type Dirs, type Loose } from '../lib/stand.ts'
import { ledgerDir } from '../lib/runs.ts'

// The watcher of caller-owned runs looks at their results once a second, so an event
// that should not come would come within two of its looks.
export const CLOSED_PARENT_WINDOW_MS = 3000
// A duplicate event or a wake of the parent follows the first event within the next
// looks of the watcher; the windows of the original scenarios are kept.
export const DUPLICATE_WINDOW_MS = 2500
// A late second wake of the parent shows as a changed number of its model calls between
// two looks this far apart; the step of the original scenario is kept.
export const SETTLE_WINDOW_MS = 2500

export function callerRunsFile (d: Dirs, id: string): string {
  return path.join(ledgerDir(d), `${id}.caller-runs`)
}

export function hasCallerRuns (d: Dirs, id: string): boolean {
  return fs.existsSync(callerRunsFile(d, id))
}

export function cut (value: Loose, size = 600): string {
  return JSON.stringify(value).replace(/\s+/g, ' ').slice(0, size)
}

// The length of the RPC log, to look only at what a runtime logs after a point.
export function rpcMark (d: Dirs): number {
  return jsonLines(d.rpcFile).length
}

// The events of a run logged after the mark and before the runtime of the parent starts
// again: such an event would come from a runtime that is closed.
export function eventsWhileClosed (
  d: Dirs, parentId: string, mark: number, runId: string
): number {
  let count = 0
  for (const line of jsonLines(d.rpcFile).slice(mark)) {
    if (line.event === 'session_start' && line.sessionId === parentId) break
    if (line.event === 'subagent:async-complete' &&
      String(line.data?.runId ?? line.data?.id) === runId) count++
  }
  return count
}
