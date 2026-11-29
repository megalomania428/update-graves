#!/usr/bin/env node
import { homedir } from 'node:os'
import { main } from './main.ts'
main(process.argv.slice(2), {
  env: process.env,
  cwd: process.cwd(),
  home: homedir(),
  stdout: (text) => { process.stdout.write(text) },
  stderr: (text) => { process.stderr.write(text) },
  fetch
}).then((code) => {
  process.exitCode = code
}, (error: unknown) => {
  process.stderr.write(`pi2lc: ${String(error)}\n`)
  process.exitCode = 1
})
