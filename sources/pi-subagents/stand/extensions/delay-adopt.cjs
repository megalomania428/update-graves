// cspell:ignore fsp lstat
// Preload of the session daemon: the first lstat that PI WEB makes while it accepts the
// file of a child session waits STAND_DELAY_ADOPT_MS, as a slow or hung disk would,
// before PI WEB reserves the id. Only the call from adoptSessionFile is delayed: pi-web
// itself creates the parent of the stand, and a lstat of its file must not take the wait.
// The lines go to `<audit>.delay-log`.
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const { syncBuiltinESMExports } = require('node:module')

const ms = Number(process.env.STAND_DELAY_ADOPT_MS ?? 0)
const audit = process.env.PI_SUBAGENTS_WEB_AUDIT ?? ''
const logFile = audit === '' ? '' : `${audit}.delay-log`
const seen = new Set()
const real = fsp.lstat
const note = (line) => {
  if (logFile !== '') fs.appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`)
}

fsp.lstat = async function lstat (file, ...rest) {
  const key = String(file)
  const stack = new Error().stack ?? ''
  if (ms > 0 && /_[0-9a-f-]{36}\.jsonl$/.test(key) && !seen.has(key) &&
    stack.includes('adoptSessionFile')) {
    seen.add(key)
    const caller = stack.split('\n').slice(2, 4).map((line) => line.trim()).join(' | ')
    note(`delay-start ${key} ${caller}`)
    await new Promise((resolve) => setTimeout(resolve, ms)) // DevSkim: ignore DS172411
    note(`delay-end ${key}`)
  }
  return await real.call(this, file, ...rest)
}
syncBuiltinESMExports()
