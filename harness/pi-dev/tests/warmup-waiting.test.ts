// cspell:ignore subsession subsessions
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type {
  CacheWarmingDecisionEvent, ExtensionAPI, ExtensionContext, SessionEntry
} from '@earendil-works/pi-coding-agent'
import warmupWaiting, {
  HUMAN_AWAY_ANY_LAST_TURN, HUMAN_AWAY_MINUTES, WAITING_CONTINUATION_PROBABILITY,
  classify as classifyAt, decide, type DecisionEvent, type DecisionResult, type Waiting
} from '../extensions/warmup-waiting'

// Compile-time check against the installed pi build: tsc in run-tests.sh sees its real types.
type Assert<T extends true> = T
export type DecisionEventMatches = Assert<CacheWarmingDecisionEvent extends DecisionEvent ? true : false>

type Handler = (event: DecisionEvent, ctx: ExtensionContext) => DecisionResult | undefined

const SELF = 'self-session'
const CHILD = 'child-session'
const PARENT_FILE = '/sessions/parent.jsonl'

const MINUTE = 60_000
const NOW = Date.parse('2026-12-14T22:00:00.000Z')

// An entry time `ms` before NOW; an entry without it has no valid time.
function ago (ms: number): string {
  return new Date(NOW - ms).toISOString()
}
function classify (
  branch: readonly SessionEntry[], sessionId: string, header: unknown,
  options: { now?: number, anyLastTurn?: boolean } = {}
): Waiting {
  return classifyAt(branch, sessionId, header, options.now ?? NOW, options.anyLastTurn)
}

let nextId = 0
function base (timestamp = ''): { id: string, parentId: null, timestamp: string } {
  nextId++
  return { id: `entry-${nextId}`, parentId: null, timestamp }
}
function custom (customType: string, data: unknown): SessionEntry {
  return { ...base(), type: 'custom', customType, data }
}
function customMessage (customType: string, details: unknown, timestamp = ''): SessionEntry {
  return {
    ...base(timestamp), type: 'custom_message', customType, content: '', display: true, details
  }
}
function user (timestamp = ''): SessionEntry {
  return {
    ...base(timestamp), type: 'message', message: { role: 'user', content: 'task', timestamp: 0 }
  }
}
function askResult (askId: string, isError = false): SessionEntry {
  return {
    ...base(),
    type: 'message',
    message: {
      role: 'toolResult',
      toolCallId: `call-${askId}`,
      toolName: 'ask_user',
      content: [],
      details: isError ? {} : { ask: { askId } },
      isError,
      timestamp: 0
    }
  }
}
function link (spawnedBySessionId: string, spawnedSessionId: string): SessionEntry {
  return custom('pi-web.subsession.link', { version: 1, spawnedBySessionId, spawnedSessionId })
}
function completion (sessionId: string, timestamp = ''): SessionEntry {
  return customMessage('subsession.completion', { sessionId }, timestamp)
}
function marker (spawnedSessionId: string): SessionEntry {
  return custom('pi-web.subsession.spawned', {
    version: 1, spawnedBySessionId: 'parent-session', spawnedSessionId
  })
}
function answers (askId: string, timestamp = ''): SessionEntry {
  return customMessage('pi-web.ask.answers', { askId, reason: 'submitted' }, timestamp)
}
const childPolicy = (): SessionEntry => custom('pi-subagents.web-child-policy', {})
const subsessionHeader = { type: 'session', id: SELF, parentSession: PARENT_FILE }

// At 0.15 the refresh is not worth it, at 0.5 it is: 0.5 * 0.3 - 0.02 = 0.13.
function event (overrides: Partial<DecisionEvent> = {}): DecisionEvent {
  return {
    type: 'cache_warming_decision',
    phase: 'idle',
    warmCost: 0.02,
    missCost: 0.3,
    continuationProbability: 0.15,
    threshold: 0.05,
    action: 'stop',
    ...overrides
  }
}

function register (): Map<string, Handler> {
  const handlers = new Map<string, Handler>()
  const pi = {
    on: (name: string, handler: Handler) => { handlers.set(name, handler) }
  } as unknown as ExtensionAPI
  warmupWaiting(pi)
  return handlers
}
function context (branch: SessionEntry[], header: unknown): ExtensionContext {
  return {
    sessionManager: {
      getBranch: () => branch,
      getSessionId: () => SELF,
      getHeader: () => header
    }
  } as unknown as ExtensionContext
}

export async function runTests (): Promise<void> {
  await test('boosts a parent with a subsession that has not completed', () => {
    assert.equal(WAITING_CONTINUATION_PROBABILITY, 0.5)
    const waiting = classify([user(), link(SELF, CHILD)], SELF, { type: 'session', id: SELF })
    assert.equal(waiting, 'subsessions')
    assert.deepEqual(decide(event(), waiting), { action: 'warm' })
    // The threshold comes from the event: 0.13 is below 0.2.
    assert.deepEqual(decide(event({ threshold: 0.2 }), waiting), { action: 'stop' })
    // A configured probability above 0.5 is kept: 0.8 * 0.3 - 0.02 = 0.22.
    assert.deepEqual(decide(event({ threshold: 0.2, continuationProbability: 0.8 }), waiting),
      { action: 'warm' })
    assert.equal(decide(event({ phase: 'streaming' }), waiting), undefined)
  })
  await test('ignores completed subsessions and links copied from another parent', () => {
    assert.equal(classify([user(), link(SELF, CHILD), completion(CHILD)], SELF, null), 'none')
    assert.equal(classify([user(), link('original-parent', CHILD)], SELF, null), 'none')
    assert.equal(classify([user(), link(SELF, CHILD), link(SELF, 'other'), completion(CHILD)],
      SELF, null), 'subsessions')
  })
  await test('boosts a pi-subagents child only with the policy and the header flag', () => {
    const child = classify([childPolicy(), user()], SELF, { piSubagentsChild: true })
    assert.equal(child, 'subagents-child')
    assert.deepEqual(decide(event(), child), { action: 'warm' })
    // Forks copy the policy record but not the header flag.
    assert.equal(classify([childPolicy(), user()], SELF, { type: 'session' }), 'none')
    assert.equal(classify([user()], SELF, { piSubagentsChild: true }), 'none')
  })
  await test('stops an idle pi-web subsession whose only user message is its task', () => {
    const waiting = classify([marker(SELF), user()], SELF, subsessionHeader)
    assert.equal(waiting, 'idle-subsession')
    assert.deepEqual(decide(event({ action: 'warm' }), waiting), { action: 'stop' })
    assert.equal(decide(event({ phase: 'streaming' }), waiting), undefined)
    assert.equal(classify([marker(SELF), user(), user()], SELF, subsessionHeader), 'none')
    assert.equal(classify([marker(SELF), user()], SELF, { ...subsessionHeader, parentSession: '' }),
      'none')
    assert.equal(classify([marker(SELF), user()], SELF, { type: 'session', id: SELF }), 'none')
    // A clone carries the marker of the original subsession.
    assert.equal(classify([marker('original-subsession'), user()], SELF, subsessionHeader), 'none')
    // Its own subsessions keep it waiting.
    assert.equal(classify([marker(SELF), user(), link(SELF, CHILD)], SELF, subsessionHeader),
      'subsessions')
  })
  await test('keeps warming a subsession with an open ask_user question', () => {
    assert.equal(classify([marker(SELF), user(), askResult('ask-1')], SELF, subsessionHeader),
      'none')
    assert.equal(classify([marker(SELF), user(), askResult('ask-1'), answers('ask-1')], SELF,
      subsessionHeader), 'idle-subsession')
    assert.equal(classify([marker(SELF), user(), askResult('ask-1', true)], SELF, subsessionHeader),
      'idle-subsession')
    assert.equal(classify([marker(SELF), user(), askResult('ask-1'), answers('ask-1'),
      askResult('ask-2')], SELF, subsessionHeader), 'none')
    assert.equal(classify([marker(SELF), user(), askResult('ask-1'), askResult('ask-2'),
      answers('ask-2')], SELF, subsessionHeader), 'idle-subsession')
    assert.equal(classify([marker(SELF), user(), askResult('ask-1'), answers('other')], SELF,
      subsessionHeader), 'none')
  })
  await test('leaves other sessions to pi', () => {
    assert.equal(classify([user(), user()], SELF, { type: 'session', id: SELF }), 'none')
    assert.equal(decide(event({ action: 'warm' }), 'none'), undefined)
  })
  await test('stops a session whose human is away and whose last turn a custom message began', () => {
    assert.equal(HUMAN_AWAY_MINUTES, 55)
    assert.equal(HUMAN_AWAY_ANY_LAST_TURN, false)
    // The case from practice: all children reported, the human last typed 10.5 hours ago.
    const branch = [
      user(ago(11 * 60 * MINUTE)), answers('ask-1', ago(10.5 * 60 * MINUTE)),
      link(SELF, CHILD), completion(CHILD, ago(2 * MINUTE))
    ]
    const waiting = classify(branch, SELF, { type: 'session', id: SELF })
    assert.equal(waiting, 'human-away')
    assert.deepEqual(decide(event({ action: 'warm' }), waiting), { action: 'stop' })
    assert.equal(decide(event({ phase: 'streaming' }), waiting), undefined)
    // A continuation after compact_context is a custom message of another type.
    const continued = [user(ago(10 * 60 * MINUTE)), customMessage('compact-context', {})]
    assert.equal(classify(continued, SELF, null), 'human-away')
  })
  await test('compares the time of the last human input with the threshold', () => {
    const at = (ms: number): SessionEntry[] => [user(ago(ms)), completion(CHILD)]
    const limit = HUMAN_AWAY_MINUTES * MINUTE
    assert.equal(classify(at(limit - 1), SELF, null), 'none')
    assert.equal(classify(at(limit), SELF, null), 'none')
    assert.equal(classify(at(limit + 1), SELF, null), 'human-away')
    assert.equal(classify(at(-MINUTE), SELF, null), 'none')
    assert.equal(classify(at(limit + 1), SELF, null, { now: NOW - 2 }), 'none')
    assert.equal(decide(event(), 'none'), undefined)
  })
  await test('counts a user message and pi-web ask answers as human input', () => {
    const old = ago(10 * 60 * MINUTE)
    const recent = ago(5 * MINUTE)
    assert.equal(classify([user(old), answers('ask-1', recent), completion(CHILD)], SELF, null),
      'none')
    assert.equal(classify([answers('ask-1', old), user(recent), completion(CHILD)], SELF, null),
      'none')
    assert.equal(classify([user(old), completion(CHILD), answers('ask-1', recent)], SELF, null,
      { anyLastTurn: true }), 'none')
    // Other custom messages are not human input, however fresh.
    assert.equal(classify([user(old), completion(CHILD, recent)], SELF, null), 'human-away')
  })
  await test('keeps warming when a human began the last turn unless the constant lifts it', () => {
    const old = ago(10 * 60 * MINUTE)
    const byUser = [completion(CHILD), user(old)]
    assert.equal(classify(byUser, SELF, null), 'none')
    assert.equal(classify(byUser, SELF, null, { anyLastTurn: true }), 'human-away')
    const byAnswers = [user(old), completion(CHILD), answers('ask-1', old)]
    assert.equal(classify(byAnswers, SELF, null), 'none')
    assert.equal(classify(byAnswers, SELF, null, { anyLastTurn: true }), 'human-away')
    // A later custom message makes the turn not a human one again.
    assert.equal(classify([...byUser, completion(CHILD)], SELF, null), 'human-away')
    assert.deepEqual(decide(event({ action: 'warm' }), 'human-away'), { action: 'stop' })
  })
  await test('does not apply human-away before waiting children or to pi-subagents children', () => {
    const old = ago(10 * 60 * MINUTE)
    const open = [user(old), link(SELF, CHILD), completion('other')]
    const waiting = classify(open, SELF, null)
    assert.equal(waiting, 'subsessions')
    assert.deepEqual(decide(event(), waiting), { action: 'warm' })
    assert.equal(classify(open, SELF, null, { anyLastTurn: true }), 'subsessions')
    const child = [childPolicy(), user(old), completion('other')]
    assert.equal(classify(child, SELF, { piSubagentsChild: true }), 'subagents-child')
    assert.equal(classify(child, SELF, { piSubagentsChild: true }, { anyLastTurn: true }),
      'subagents-child')
    // A pi-web subsession waiting for a human stays idle-subsession.
    assert.equal(classify([marker(SELF), user(old)], SELF, subsessionHeader, { anyLastTurn: true }),
      'idle-subsession')
  })
  await test('leaves a branch without a valid human input time to pi', () => {
    assert.equal(classify([completion(CHILD)], SELF, null, { anyLastTurn: true }), 'none')
    assert.equal(classify([user(), completion(CHILD)], SELF, null), 'none')
    assert.equal(classify([user('not a time'), completion(CHILD)], SELF, null), 'none')
    // An input with a broken time is skipped in favor of the earlier valid one.
    const skipped = [user(ago(10 * 60 * MINUTE)), user('not a time')]
    assert.equal(classify(skipped, SELF, null), 'none')
    assert.equal(classify(skipped, SELF, null, { anyLastTurn: true }), 'human-away')
  })
  await test('registers one decision handler that reads the session', () => {
    const handlers = register()
    assert.deepEqual([...handlers.keys()], ['cache_warming_decision'])
    const handler = handlers.get('cache_warming_decision')
    assert.ok(handler !== undefined)
    assert.deepEqual(handler(event({ action: 'warm' }), context([marker(SELF), user()],
      subsessionHeader)), { action: 'stop' })
    assert.deepEqual(handler(event(), context([user(), link(SELF, CHILD)], null)),
      { action: 'warm' })
    assert.equal(handler(event({ phase: 'streaming' }), context([marker(SELF), user()],
      subsessionHeader)), undefined)
    assert.equal(handler(event(), context([user()], null)), undefined)
    const away = [user(new Date(Date.now() - 10 * 60 * MINUTE).toISOString()), completion(CHILD)]
    assert.deepEqual(handler(event({ action: 'warm' }), context(away, null)), { action: 'stop' })
    assert.equal(handler(event({ phase: 'streaming' }), context(away, null)), undefined)
    const recent = [user(new Date(Date.now() - 5 * MINUTE).toISOString()), completion(CHILD)]
    assert.equal(handler(event(), context(recent, null)), undefined)
  })
}
