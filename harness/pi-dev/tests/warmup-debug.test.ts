import assert from 'node:assert/strict'
import { test } from 'node:test'
import type {
  CacheWarmingDecisionEvent, CacheWarmingTransitionEvent, ExtensionAPI, ExtensionContext
} from '@earendil-works/pi-coding-agent'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import warmupDebug, {
  EVENTS, LOG, logLine, queueAppend, registerWarmupDebug, sharedAppend
} from '../extensions/warmup-debug'

type Handler = (event: { type: string }, ctx: ExtensionContext) => unknown

// Typed with the installed pi build, so tsc in run-tests.sh checks the field names.
const decision: CacheWarmingDecisionEvent = {
  type: 'cache_warming_decision',
  phase: 'idle',
  promptTokens: 100000,
  warmCost: 0.05,
  missCost: 0.5,
  continuationProbability: 0.15,
  expectedSavings: 0.025,
  threshold: 0.05,
  provider: 'anthropic',
  model: 'claude-opus-5-5',
  action: 'stop'
}
const transition: CacheWarmingTransitionEvent = {
  type: 'cache_warming_transition',
  transition: 'result',
  phase: 'idle',
  provider: 'anthropic',
  model: 'claude-opus-5-5',
  stopReason: 'error',
  input: 0,
  output: 1,
  cacheRead: 100,
  cacheWrite: 0,
  cost: 0.01,
  errorMessage: 'overloaded'
}

function register (append?: (line: string) => void): Map<string, Handler> {
  const handlers = new Map<string, Handler>()
  const pi = {
    on: (name: string, handler: Handler) => { handlers.set(name, handler) }
  } as unknown as ExtensionAPI
  if (append === undefined) warmupDebug(pi)
  else registerWarmupDebug(pi, append)
  return handlers
}
const ctx = {
  sessionManager: { getSessionId: () => 'session-1' }
} as unknown as ExtensionContext

/** `loadAgain` loads the extension module once more as a separate instance, as a reload does. */
export async function runTests (loadAgain: () => Promise<unknown>): Promise<void> {
  await test('writes one JSON line with time, session, event and every field', () => {
    assert.equal(LOG, '/var/tmp/cache-warming.jsonl')
    assert.deepEqual([...EVENTS], ['cache_warming_decision', 'cache_warming_transition'])
    for (const event of [decision, transition]) {
      const line = logLine(event, 'session-1', new Date(0))
      assert.ok(line.endsWith('\n'))
      assert.equal(line.indexOf('\n'), line.length - 1)
      const { type, ...fields } = event
      assert.deepEqual(JSON.parse(line), {
        time: '1970-01-01T00:00:00.000Z', sessionId: 'session-1', event: type, ...fields
      })
    }
  })
  await test('logs both events and leaves the decision unchanged', () => {
    const lines: string[] = []
    const handlers = register((line) => { lines.push(line) })
    assert.deepEqual([...handlers.keys()], [...EVENTS])
    assert.equal(handlers.get('cache_warming_decision')?.(decision, ctx), undefined)
    assert.equal(handlers.get('cache_warming_transition')?.(transition, ctx), undefined)
    assert.deepEqual(lines.map((line) => {
      const parsed = JSON.parse(line) as { sessionId: string, event: string }
      return [parsed.sessionId, parsed.event]
    }), [['session-1', 'cache_warming_decision'], ['session-1', 'cache_warming_transition']])
  })
  await test('ignores log write failures', () => {
    const handlers = register(() => { throw new Error('disk full') })
    assert.equal(handlers.get('cache_warming_decision')?.(decision, ctx), undefined)
    assert.equal(handlers.get('cache_warming_transition')?.(transition, ctx), undefined)
  })
  await test('the default export registers both events', () => {
    assert.deepEqual([...register().keys()], [...EVENTS])
  })
  await test('queued writes return at once, keep their order and survive a failed write', async () => {
    const written: string[] = []
    const releases: Array<() => void> = []
    const append = queueAppend(async (line) => {
      if (line === 'fails') throw new Error('disk full')
      await new Promise<void>((resolve) => { releases.push(resolve) })
      written.push(line)
    })
    append('first')
    append('fails')
    append('second')
    // Nothing is written yet: the caller did not wait for the disk.
    assert.deepEqual(written, [])
    while (written.length < 2) {
      await new Promise((resolve) => setImmediate(resolve))
      releases.shift()?.()
    }
    assert.deepEqual(written, ['first', 'second'])
  })
  await test('the default export appends both events to the log file in order', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'warmup-debug-'))
    try {
      const path = join(dir, 'cache-warming.jsonl')
      const handlers = new Map<string, Handler>()
      const pi = { on: (name: string, handler: Handler) => { handlers.set(name, handler) } } as unknown as ExtensionAPI
      warmupDebug(pi, path)
      handlers.get('cache_warming_decision')?.(decision, ctx)
      handlers.get('cache_warming_transition')?.(transition, ctx)
      let text = ''
      for (let i = 0; i < 200 && text.split('\n').length < 3; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10))
        text = await readFile(path, 'utf8').catch(() => '')
      }
      assert.deepEqual(text.trim().split('\n').map((line) => (JSON.parse(line) as { event: string }).event), [...EVENTS])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
  await test('every load of the module shares the queue of a file', async () => {
    const again = await loadAgain() as { sharedAppend: typeof sharedAppend }
    assert.notEqual(again.sharedAppend, sharedAppend)
    // Only the key of the queue; nothing is written to this path.
    const path = join(tmpdir(), 'warmup-debug-shared-key.jsonl')
    const written: string[] = []
    const releases: Array<() => void> = []
    // The shared queue writes both lines through this slow writer of the first caller.
    const slow = sharedAppend(path, async (line) => {
      await new Promise<void>((resolve) => { releases.push(resolve) })
      written.push(line)
    })
    // Used only if the second instance had a queue of its own: it would write 'second' at once.
    const fast = again.sharedAppend(path, async (line) => { written.push(line) })
    slow('first')
    fast('second')
    for (let i = 0; i < 20 && written.length < 2; i++) {
      await new Promise((resolve) => setImmediate(resolve))
      releases.shift()?.()
    }
    assert.deepEqual(written, ['first', 'second'])
  })
}
