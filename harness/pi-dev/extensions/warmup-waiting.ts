// cspell:ignore subsession subsessions
import type { ExtensionAPI, ExtensionContext, SessionEntry } from '@earendil-works/pi-coding-agent'

/** Continuation probability of an idle session that will almost surely resume. */
export const WAITING_CONTINUATION_PROBABILITY = 0.5

/** A session whose human typed nothing for longer than this many minutes is not warmed. */
export const HUMAN_AWAY_MINUTES = 55

/**
 * Lifts the condition of `human-away` that the last turn was not started by a human. It is
 * off by default: then a session whose last turn a human started keeps its pi decision.
 */
export const HUMAN_AWAY_ANY_LAST_TURN = false

/** Fields of the `cache_warming_decision` event of the patched pi that this extension reads. */
export interface DecisionEvent {
  type: 'cache_warming_decision'
  phase: 'streaming' | 'idle'
  warmCost: number
  missCost: number
  continuationProbability: number
  threshold: number
  action: 'warm' | 'stop'
}
export interface DecisionResult { action?: 'warm' | 'stop' }
type DecisionHandler = (event: DecisionEvent, ctx: ExtensionContext) => DecisionResult | undefined
// The types of pi 0.85.1 used by ts-standard do not declare the event.
interface DecisionEvents { on: (event: 'cache_warming_decision', handler: DecisionHandler) => void }

/**
 * Why an idle session is expected to resume:
 * - `subsessions` – a pi-web parent with a tracked subsession that has not completed;
 * - `subagents-child` – a pi-subagents child, which its parent drives;
 * - `idle-subsession` – a pi-web subsession with nothing to continue: its task is the only
 *   user message and only a human can send another;
 * - `human-away` – no waiting child, but the human typed nothing for `HUMAN_AWAY_MINUTES`
 *   and, unless `HUMAN_AWAY_ANY_LAST_TURN`, the last turn was started by a custom message
 *   such as `subsession.completion`, not by a human, so nobody is likely to resume it;
 * - `none` – anything else.
 */
export type Waiting =
  'subsessions' | 'subagents-child' | 'idle-subsession' | 'human-away' | 'none'

const SUBSESSION_LINK = 'pi-web.subsession.link'
const SUBSESSION_MARKER = 'pi-web.subsession.spawned'
const SUBSESSION_COMPLETION = 'subsession.completion'
const ASK_ANSWERS = 'pi-web.ask.answers'
const SUBAGENTS_CHILD_POLICY = 'pi-subagents.web-child-policy'

function record (value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined
}

/** A non-empty string field of `value`, else undefined. */
function text (value: unknown, key: string): string | undefined {
  const field = record(value)?.[key]
  return typeof field === 'string' && field !== '' ? field : undefined
}

/** The time of the entry in milliseconds, else `fallback`. */
function timeOf (entry: SessionEntry, fallback: number | undefined): number | undefined {
  const time = Date.parse(entry.timestamp)
  return Number.isNaN(time) ? fallback : time
}

/**
 * Classifies a session from its branch, own id and file header.
 *
 * Records count only when they name this session, because `/fork`, `/clone` and forks from
 * `/tree` copy the branch into a session with a new id: a copied marker carries the id of the
 * original subsession, a copied link the id of the original parent.
 *
 * A child detached from its parent in pi-web keeps the link in the parent but never sends a
 * completion, so the parent counts as waiting until the idle limit of cache warming.
 *
 * An `ask_user` question is open from its tool result until a `pi-web.ask.answers` message
 * with the same ask id; a later question supersedes an earlier one. A subsession with an open
 * question waits for a human like any idle session and is not stopped.
 *
 * Human input is a `user` message or a `pi-web.ask.answers` message, timed by the `timestamp`
 * of its entry; an entry without a valid time is skipped. A turn is started by a human when
 * the last `user` or custom message of the branch is such input. `now` is the decision time
 * in milliseconds, and `anyLastTurn` stands for `HUMAN_AWAY_ANY_LAST_TURN`.
 */
export function classify (
  branch: readonly SessionEntry[], sessionId: string, header: unknown, now: number,
  anyLastTurn: boolean = HUMAN_AWAY_ANY_LAST_TURN
): Waiting {
  const spawned = new Set<string>()
  const completed = new Set<string>()
  let ownMarker = false
  let childPolicy = false
  let users = 0
  let openAsk: string | undefined
  let lastHumanInput: number | undefined
  let lastTurnByHuman = false
  for (const entry of branch) {
    if (entry.type === 'custom') {
      if (entry.customType === SUBSESSION_LINK && text(entry.data, 'spawnedBySessionId') === sessionId) {
        const child = text(entry.data, 'spawnedSessionId')
        if (child !== undefined) spawned.add(child)
      } else if (entry.customType === SUBSESSION_MARKER) {
        if (text(entry.data, 'spawnedSessionId') === sessionId) ownMarker = true
      } else if (entry.customType === SUBAGENTS_CHILD_POLICY) {
        childPolicy = true
      }
    } else if (entry.type === 'custom_message') {
      lastTurnByHuman = entry.customType === ASK_ANSWERS
      if (lastTurnByHuman) lastHumanInput = timeOf(entry, lastHumanInput)
      if (entry.customType === SUBSESSION_COMPLETION) {
        const child = text(entry.details, 'sessionId')
        if (child !== undefined) completed.add(child)
      } else if (entry.customType === ASK_ANSWERS && openAsk !== undefined &&
        text(entry.details, 'askId') === openAsk) {
        openAsk = undefined
      }
    } else if (entry.type === 'message') {
      const message = entry.message
      if (message.role === 'user') {
        users++
        lastTurnByHuman = true
        lastHumanInput = timeOf(entry, lastHumanInput)
      } else if (message.role === 'toolResult' && message.toolName === 'ask_user' &&
        !message.isError) {
        const askId = text(record(message.details)?.ask, 'askId')
        if (askId !== undefined) openAsk = askId
      }
    }
  }
  for (const child of spawned) {
    if (!completed.has(child)) return 'subsessions'
  }
  if (childPolicy && record(header)?.piSubagentsChild === true) return 'subagents-child'
  if (ownMarker && text(header, 'parentSession') !== undefined && users === 1 &&
    openAsk === undefined) {
    return 'idle-subsession'
  }
  if (lastHumanInput !== undefined && now - lastHumanInput > HUMAN_AWAY_MINUTES * 60_000 &&
    (anyLastTurn || !lastTurnByHuman)) {
    return 'human-away'
  }
  return 'none'
}

/**
 * The override for an idle decision. A waiting session is decided with the higher of the
 * event's probability and `WAITING_CONTINUATION_PROBABILITY`, against the event's threshold.
 * A session of `idle-subsession` or `human-away` is stopped.
 */
export function decide (event: DecisionEvent, waiting: Waiting): DecisionResult | undefined {
  if (event.phase !== 'idle') return undefined
  if (waiting === 'subsessions' || waiting === 'subagents-child') {
    const probability = Math.max(event.continuationProbability, WAITING_CONTINUATION_PROBABILITY)
    const savings = probability * event.missCost - event.warmCost
    return { action: savings >= event.threshold ? 'warm' : 'stop' }
  }
  if (waiting === 'idle-subsession' || waiting === 'human-away') return { action: 'stop' }
  return undefined
}

export default function (pi: ExtensionAPI): void {
  const events = pi as unknown as DecisionEvents
  events.on('cache_warming_decision', (event, ctx) => {
    if (event.phase !== 'idle') return undefined
    const manager = ctx.sessionManager
    const waiting = classify(
      manager.getBranch(), manager.getSessionId(), manager.getHeader(), Date.now()
    )
    return decide(event, waiting)
  })
}
