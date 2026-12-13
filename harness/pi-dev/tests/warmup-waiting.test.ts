// cspell:ignore subsession subsessions
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type {
  CacheWarmingDecisionEvent, ExtensionAPI, ExtensionContext, SessionEntry
} from '@earendil-works/pi-coding-agent'
import warmupWaiting, {
  WAITING_CONTINUATION_PROBABILITY, classify, decide, type DecisionEvent, type DecisionResult
} from '../extensions/warmup-waiting'

// Compile-time check against the installed pi build: tsc in run-tests.sh sees its real types.
type Assert<T extends true> = T
export type DecisionEventMatches = Assert<CacheWarmingDecisionEvent extends DecisionEvent ? true : false>

type Handler = (event: DecisionEvent, ctx: ExtensionContext) => DecisionResult | undefined

const SELF = 'self-session'
const CHILD = 'child-session'
const PARENT_FILE = '/sessions/parent.jsonl'

let nextId = 0
function base (): { id: string, parentId: null, timestamp: string } {
  nextId++
  return { id: `entry-${nextId}`, parentId: null, timestamp: '' }
}
function custom (customType: string, data: unknown): SessionEntry {
  return { ...base(), type: 'custom', customType, data }
}
function customMessage (customType: string, details: unknown): SessionEntry {
  return { ...base(), type: 'custom_message', customType, content: '', display: true, details }
}
function user (): SessionEntry {
  return { ...base(), type: 'message', message: { role: 'user', content: 'task', timestamp: 0 } }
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
function completion (sessionId: string): SessionEntry {
  return customMessage('subsession.completion', { sessionId })
}
function marker (spawnedSessionId: string): SessionEntry {
  return custom('pi-web.subsession.spawned', {
    version: 1, spawnedBySessionId: 'parent-session', spawnedSessionId
  })
}
function answers (askId: string): SessionEntry {
  return customMessage('pi-web.ask.answers', { askId, reason: 'submitted' })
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
  })
}
