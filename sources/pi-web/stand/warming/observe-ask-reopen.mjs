import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const log = process.env.STAND_ASK_REOPEN_LOG
const root = process.env.STAND_OBSERVER_WEB_ROOT
// The preload belongs to this daemon, not any of its children.
delete process.env.NODE_OPTIONS
delete process.env.STAND_ASK_REOPEN_LOG
delete process.env.STAND_OBSERVER_WEB_ROOT

function record (entry) {
  try {
    appendFileSync(log, `${JSON.stringify(entry)}\n`)
  } catch (error) {
    console.error('S6 observation log:', error)
  }
}

const missing = (detail) => record({ type: 'missing', detail: String(detail) })
const stops = new WeakMap()
let nextStop = 0

function markStop (service, ref) {
  if (typeof service.activeForRef !== 'function') {
    missing('PiSessionService.activeForRef')
    return
  }
  const active = service.activeForRef(ref)
  if (active === undefined) return
  const sessionId = active?.runtime?.session?.sessionId
  if (typeof sessionId !== 'string' || sessionId === '') {
    missing('activeForRef result')
    return
  }
  let bySession = stops.get(service)
  if (bySession === undefined) {
    bySession = new Map()
    stops.set(service, bySession)
  }
  const token = ++nextStop
  bySession.set(sessionId, { active, token })
  record({ type: 'stop', sessionId, token })
}

function observe (service, opened) {
  const sessionId = opened?.runtime?.session?.sessionId
  const store = service.pendingAskStore
  if (typeof sessionId !== 'string' || sessionId === '' ||
    !(service.active instanceof Map) || typeof store?.pendingAsk !== 'function') {
    missing('createSessionRuntime result, active map or pendingAsk store')
    return
  }
  if (service.active.get(sessionId) !== opened) return
  const ask = store.pendingAsk(sessionId)
  if (ask !== undefined && (typeof ask?.askId !== 'string' || ask.askId === '')) {
    missing('pendingAsk.askId')
    return
  }
  const stop = stops.get(service)?.get(sessionId)
  const token = stop !== undefined && stop.active !== opened ? stop.token : null
  record({ type: 'active', sessionId, askId: ask?.askId ?? null, at: Date.now(), afterStop: token })
}

try {
  const url = pathToFileURL(join(root, 'dist/server/sessions/piSessionService.js'))
  const { PiSessionService } = await import(url.href)
  const prototype = PiSessionService?.prototype
  const original = prototype?.createSessionRuntime
  const stop = prototype?.stopCacheWarming
  if (typeof original !== 'function' || typeof stop !== 'function') {
    missing('PiSessionService.createSessionRuntime or PiSessionService.stopCacheWarming')
  } else {
    prototype.stopCacheWarming = function (...args) {
      try {
        markStop(this, args[0])
      } catch (error) {
        missing(error)
      }
      return stop.apply(this, args)
    }
    prototype.createSessionRuntime = function (...args) {
      const result = original.apply(this, args)
      if (!(result instanceof Promise)) {
        missing('createSessionRuntime promise')
        return result
      }
      // Do not replace the original promise or turn a rejected open into a success.
      void result.then((opened) => {
        try {
          observe(this, opened)
        } catch (error) {
          missing(error)
        }
      }, () => {})
      return result
    }
    record({ type: 'installed' })
  }
} catch (error) {
  missing(error)
}
