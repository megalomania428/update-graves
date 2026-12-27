// cspell:ignore unref
// Preload of the session daemon: the settle timer that PI WEB arms when a tracked child
// stops working (scheduleSubsessionFinish) is logged to `<audit>.settle.jsonl`, and while
// `<audit>.hold-settle` exists its callback waits for `<audit>.release-settle`. The stand
// can so act inside the settle delay of a child without a race with the clock. A timer
// that PI WEB clears never fires, also while it is held.
const fs = require('node:fs')

const audit = process.env.PI_SUBAGENTS_WEB_AUDIT ?? ''
// How often a held callback looks for its release file.
const POLL_MS = 50
const realSetTimeout = globalThis.setTimeout
const realClearTimeout = globalThis.clearTimeout
const timers = new Map()
const note = (event) => {
  if (audit !== '') {
    const line = `${JSON.stringify({ event, at: Date.now() })}\n`
    fs.appendFileSync(`${audit}.settle.jsonl`, line)
  }
}
const holding = () => audit !== '' && fs.existsSync(`${audit}.hold-settle`) &&
  !fs.existsSync(`${audit}.release-settle`)

globalThis.setTimeout = function setTimeout (callback, delay, ...args) {
  const stack = new Error().stack ?? ''
  if (typeof callback !== 'function' || !stack.includes('scheduleSubsessionFinish')) {
    return realSetTimeout(callback, delay, ...args)
  }
  const state = { cancelled: false, current: undefined }
  const fire = () => {
    if (state.cancelled) return
    if (holding()) {
      state.current = realSetTimeout(fire, POLL_MS)
      state.current.unref?.()
      return
    }
    timers.delete(handle)
    note('settle-fired')
    callback(...args)
  }
  const handle = realSetTimeout(fire, delay)
  state.current = handle
  timers.set(handle, state)
  note('settle-armed')
  return handle
}

globalThis.clearTimeout = function clearTimeout (handle) {
  const state = timers.get(handle)
  if (state !== undefined) {
    state.cancelled = true
    timers.delete(handle)
    note('settle-cleared')
    realClearTimeout(state.current)
  }
  return realClearTimeout(handle)
}
