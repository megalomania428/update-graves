// cspell:ignore subsession subsessions
import type { ExtensionAPI, ExtensionContext, SessionEntry } from '@earendil-works/pi-coding-agent'

/** Continuation probability of an idle session that will almost surely resume. */
export const WAITING_CONTINUATION_PROBABILITY = 0.5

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
 * - `none` – anything else.
 */
export type Waiting = 'subsessions' | 'subagents-child' | 'idle-subsession' | 'none'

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
 */
export function classify (branch: readonly SessionEntry[], sessionId: string, header: unknown): Waiting {
  const spawned = new Set<string>()
  const completed = new Set<string>()
  let ownMarker = false
  let childPolicy = false
  let users = 0
  let openAsk: string | undefined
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
  return 'none'
}

/**
 * The override for an idle decision. A waiting session is decided with the higher of the
 * event's probability and `WAITING_CONTINUATION_PROBABILITY`, against the event's threshold.
 */
export function decide (event: DecisionEvent, waiting: Waiting): DecisionResult | undefined {
  if (event.phase !== 'idle') return undefined
  if (waiting === 'subsessions' || waiting === 'subagents-child') {
    const probability = Math.max(event.continuationProbability, WAITING_CONTINUATION_PROBABILITY)
    const savings = probability * event.missCost - event.warmCost
    return { action: savings >= event.threshold ? 'warm' : 'stop' }
  }
  if (waiting === 'idle-subsession') return { action: 'stop' }
  return undefined
}

export default function (pi: ExtensionAPI): void {
  const events = pi as unknown as DecisionEvents
  events.on('cache_warming_decision', (event, ctx) => {
    if (event.phase !== 'idle') return undefined
    const manager = ctx.sessionManager
    return decide(event, classify(manager.getBranch(), manager.getSessionId(), manager.getHeader()))
  })
}
