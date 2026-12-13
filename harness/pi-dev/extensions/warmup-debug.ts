import { appendFile } from 'node:fs/promises'
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'

/** JSON Lines log; the former text log `cache-warming-decisions.log` is left alone. */
export const LOG = '/var/tmp/cache-warming.jsonl'

/** Events of the patched pi build; the types of pi 0.85.1 used by ts-standard do not declare them. */
export const EVENTS = ['cache_warming_decision', 'cache_warming_transition'] as const

type EventName = 'cache_warming_decision' | 'cache_warming_transition'
interface WarmingEvent { type: string }
type Handler = (event: WarmingEvent, ctx: ExtensionContext) => undefined
interface WarmingEvents { on: (event: EventName, handler: Handler) => void }

/** One log line: time, session id, event name and every field of the event. */
export function logLine (event: WarmingEvent, sessionId: string, time: Date): string {
  const { type, ...fields } = event
  return `${JSON.stringify({ time: time.toISOString(), sessionId, event: type, ...fields })}\n`
}

/** Logs both events through `append`; a failing `append` never reaches the session. */
export function registerWarmupDebug (pi: ExtensionAPI, append: (line: string) => void): void {
  const events = pi as unknown as WarmingEvents
  for (const name of EVENTS) {
    events.on(name, (event, ctx) => {
      try {
        append(logLine(event, ctx.sessionManager.getSessionId(), new Date()))
      } catch {
        // Logging is diagnostics only: the session and the warming decision go on.
      }
      // No result: the decision of pi and other extensions stays as it is.
      return undefined
    })
  }
}

/**
 * Appends lines in call order without blocking the handler, so a slow disk never delays warming;
 * a failed write drops its line and the next ones still go out.
 */
export function queueAppend (write: (line: string) => Promise<void>): (line: string) => void {
  let tail = Promise.resolve()
  return (line) => {
    tail = tail.then(async () => { await write(line) }).catch(() => {})
  }
}

/** Writes a line to the end of the file at `path`, creating the file if needed. */
export function fileAppender (path: string): (line: string) => Promise<void> {
  return async (line) => { await appendFile(path, line) }
}

// The queues live on globalThis, one per file, so every session of the process writes in event
// order even when the module is loaded again, for example after a reload or for another cwd.
const QUEUES = '__updateGravesWarmupDebugQueues'
type QueueHost = typeof globalThis & { [QUEUES]?: Map<string, (line: string) => void> }

/** The queue of `path` shared by every load of this module; `write` is used only by the first caller. */
export function sharedAppend (
  path: string, write: (line: string) => Promise<void> = fileAppender(path)
): (line: string) => void {
  const host = globalThis as QueueHost
  host[QUEUES] ??= new Map()
  const queues = host[QUEUES]
  let append = queues.get(path)
  if (append === undefined) {
    append = queueAppend(write)
    queues.set(path, append)
  }
  return append
}

/** pi passes only `pi`; tests give another `log` path. */
export default function (pi: ExtensionAPI, log: string = LOG): void {
  registerWarmupDebug(pi, sharedAppend(log))
}
