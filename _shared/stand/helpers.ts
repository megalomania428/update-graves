// Helpers of the frames of all stands: waits by events with the single named fixed
// window, free local ports, an isolated pi-web, the stop of the processes a scenario
// started and the walk of the files a run left.
// cspell:ignore sessiond
import { spawn, type ChildProcess } from 'node:child_process'
import * as fs from 'node:fs'
import * as net from 'node:net'
import * as path from 'node:path'

// Records of the provider, pi-web and Pi are loose JSON that scenarios read field by
// field; a strict type per record would only restate the upstream formats.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Loose = any

// A slow container start or a busy runner must not fail a positive wait; a scenario
// that waits for something that never comes still ends long before the job limit.
export const DEFAULT_WAIT_MS = 90_000
// How often a wait probes; short against the waits, light for the runner.
const POLL_MS = 200

async function pause (ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms)) // DevSkim: ignore DS172411
}

// The only fixed wait of a stand: a window in which something must not happen. The
// caller names the window after what would happen in it if the code were wrong.
export async function observe (ms: number): Promise<void> {
  await pause(ms)
}

export async function waitFor<T> (
  what: string,
  probe: () => T | undefined | null | false | Promise<T | undefined | null | false>,
  timeoutMs = DEFAULT_WAIT_MS
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await probe()
    if (value !== undefined && value !== null && value !== false) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await pause(POLL_MS)
  }
}

export async function freePort (): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { // DevSkim: ignore DS162092
      const address = server.address() as net.AddressInfo
      server.close(() => resolve(address.port))
    })
  })
}

// A limit, not a wait: a process that ignores SIGTERM this long gets SIGKILL.
const STOP_GRACE_MS = 10_000
// A limit on one probe: a port that accepts and never answers must not hold the
// start past its own limit.
const PROBE_LIMIT_MS = 5_000

export async function stopChild (child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  // The limit is cleared on exit: a pending timer would keep the scenario process
  // alive for the whole limit and add it to the measured seconds.
  let timer: NodeJS.Timeout | undefined
  const limit = new Promise((resolve) => {
    timer = setTimeout(resolve, STOP_GRACE_MS) // DevSkim: ignore DS172411
  })
  const exited = new Promise((resolve) => child.once('exit', resolve))
  child.kill('SIGTERM')
  await Promise.race([exited, limit])
  clearTimeout(timer)
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
}

export function required (name: string): string {
  const value = process.env[name]
  if (value === undefined || value === '') {
    throw new Error(`${name} is not set: the stand runs through scripts/stand.sh`)
  }
  return value
}

export interface PiWeb {
  logText: () => string
  stop: () => Promise<void>
  restartDaemon: () => Promise<void>
}

// Starts the session daemon and the web process of a built pi-web and waits until the
// probe answers 200; a failed start, by an exit or by the time limit, carries the last
// answer of the probe and the log.
export async function startPiWeb (
  webRoot: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  logFile: string,
  probe: () => Promise<number>,
  // The session daemon alone may get more, such as a preload of the stand.
  daemonEnv: NodeJS.ProcessEnv = env
): Promise<PiWeb> {
  const log = fs.openSync(logFile, 'a')
  const start = (name: string, childEnv: NodeJS.ProcessEnv): ChildProcess =>
    spawn(process.execPath, [path.join(webRoot, 'dist', 'server', name)],
      { cwd, env: childEnv, stdio: ['ignore', log, log] })
  let daemon = start('sessiond.js', daemonEnv)
  const web = start('index.js', env)
  const logText = (): string => fs.readFileSync(logFile, 'utf8')
  const stop = async (): Promise<void> => {
    await stopChild(daemon)
    await stopChild(web)
    fs.closeSync(log)
  }
  const exited = (child: ChildProcess): boolean =>
    child.exitCode !== null || child.signalCode !== null
  const ready = async (): Promise<void> => {
    let last = 'no answer yet'
    try {
      await waitFor('the web process and the session daemon', async () => {
        if (exited(daemon) || exited(web)) {
          throw new Error(`pi-web exited: ${logText().slice(-3000)}`)
        }
        try {
          let timer: NodeJS.Timeout | undefined
          const limit = new Promise<never>((resolve, reject) => {
            timer = setTimeout(() => { // DevSkim: ignore DS172411
              reject(new Error(`no answer in ${PROBE_LIMIT_MS} ms`))
            }, PROBE_LIMIT_MS)
          })
          const status = await Promise.race([probe(), limit])
            .finally(() => clearTimeout(timer))
          last = `HTTP ${status}`
          return status === 200
        } catch (error) {
          last = error instanceof Error ? error.message : String(error)
          return undefined
        }
      })
    } catch (error) {
      // The scenario directory is not printed by CI, so the log goes into the error.
      const message = error instanceof Error ? error.message : String(error)
      if (message.startsWith('pi-web exited')) throw error
      const tail = logText().slice(-3000)
      throw new Error(`${message}; last probe: ${last}; pi-web log: ${tail}`,
        { cause: error })
    }
  }
  try {
    await ready()
  } catch (error) {
    await stop()
    throw error
  }
  const restartDaemon = async (): Promise<void> => {
    const previous = daemon
    await stopChild(previous)
    await waitFor('the previous session daemon to exit', () => exited(previous),
      STOP_GRACE_MS)
    daemon = start('sessiond.js', daemonEnv)
    await ready()
  }
  return { logText, stop, restartDaemon }
}

// Every file under dir in sorted order, none when dir does not exist yet.
export function filesUnder (dir: string): string[] {
  const found: string[] = []
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const next = path.join(current, entry.name)
      if (entry.isDirectory()) walk(next)
      else found.push(next)
    }
  }
  if (fs.existsSync(dir)) walk(dir)
  return found.sort()
}
