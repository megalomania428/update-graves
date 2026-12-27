// cspell:ignore LAUNCHHOLD
import * as fs from 'node:fs'
import * as path from 'node:path'
import {
  COMPACT_CONTEXT, PACKAGE_FIXTURES, STAND_EXTENSIONS, WARMUP_WAITING, jsonLines,
  sessionStatus, waitFor,
  type AgentSpec, type Dirs, type Entry, type ProfileOptions, type WebStand
} from '../lib/stand.ts'
import { launch, notices } from '../lib/runs.ts'

// The agents of the hosting fixture of pi-subagents that the scenarios came with: their
// prompts are part of what the scenarios check.
export const FIXTURE_AGENTS: AgentSpec[] = [
  { name: 'web-open', body: 'You are the open web worker.' },
  { name: 'web-worker', extra: ['tools: read'], body: 'You are the web worker.' }
]

// web-bad asks for a tool the profile does not have, so its child refuses to start.
export const REAL_AGENTS: AgentSpec[] = [
  { name: 'web-real' },
  { name: 'web-bad', extra: ['tools: read, no_such_tool_of_this_profile'] }
]

export const COMPACT_FIXTURE = path.join(PACKAGE_FIXTURES, 'web-compact-continuation.ts')

// The profile of the scenarios that ran on the hosting fixture with its compaction:
// compaction keeps one recent token, so even a small child compacts.
export function fixtureProfile (options: ProfileOptions = {}): ProfileOptions {
  return {
    compaction: 1,
    extensions: [COMPACT_FIXTURE, COMPACT_CONTEXT, WARMUP_WAITING],
    agents: FIXTURE_AGENTS,
    ...options
  }
}

// A preload of the session daemon from the extensions of the stand.
export function preload (name: string, env: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { NODE_OPTIONS: `--require ${path.join(STAND_EXTENSIONS, name)}`, ...env }
}

export const ASYNC_START = launch({ agent: 'web-open', task: 'HOLD#async1 asynchronous task' })

// The notices of children the parent answered, as the completion notice names them.
export function stoppedNotices (d: Dirs): Entry[] {
  return notices(d).filter((line) => String(line.lastUser).includes('stopped'))
}

export function reportsOf (file: string): Entry[] {
  return jsonLines(file).filter((entry) => entry.customType === 'pi-web.subsession.report')
}

// What the preloads of the daemon wrote next to the audit.
export function delayLog (d: Dirs): string {
  const file = `${d.audit}.delay-log`
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
}

export function settleEvents (d: Dirs): string[] {
  return jsonLines(`${d.audit}.settle.jsonl`).map((line) => String(line.event))
}

// The settle timers that were armed and neither fired nor cleared by PI WEB.
export function pendingSettleTimers (d: Dirs): number {
  const events = settleEvents(d)
  const count = (name: string): number => events.filter((event) => event === name).length
  return count('settle-armed') - count('settle-fired') - count('settle-cleared')
}

export async function warmingState (s: WebStand): Promise<unknown> {
  return (await sessionStatus(s, s.parentId)).cacheWarming?.state
}

// Pi names the warming of a parent that waits for a tracked child `scheduled`, and
// `refreshing` while it refreshes the prompt cache.
export async function waitForWarm (s: WebStand, what: string): Promise<unknown> {
  return await waitFor(what, async () => {
    const state = await warmingState(s)
    return state === 'scheduled' || state === 'refreshing' ? state : undefined
  })
}

export async function waitForNotWarm (
  s: WebStand, what: string, timeoutMs?: number
): Promise<void> {
  await waitFor(what, async () => {
    const state = await warmingState(s)
    return state === undefined || state === 'inactive'
  }, timeoutMs)
}

// The scenarios of an unstarted child under a busy parent: the parent launches web-bad
// asynchronously and then runs bash that holds as `bad` until the scenario releases it.
export function unstartedProfile (): ProfileOptions {
  return { warming: true, compaction: 100, extensions: [COMPACT_CONTEXT], agents: REAL_AGENTS }
}

export const UNSTARTED_LAUNCH = `LAUNCHHOLD#bad ${JSON.stringify({ agent: 'web-bad', task: 'REAL#0 first task' })}`

// A completion recorded while the parent runs its tool would show within this window.
export const BUSY_PARENT_WINDOW_MS = 5000
// A second completion or a wake of the parent follows the first completion within
// moments: the reconciliation of pi-web runs on the next tick.
export const SETTLED_NOTICE_WINDOW_MS = 3000
// A parent nothing keeps warm loses the warming within its cache time of 15 s; this is
// the limit of the wait, not a pause.
export const NOT_WARM_LIMIT_MS = 120_000
