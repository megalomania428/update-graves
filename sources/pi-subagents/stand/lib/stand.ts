// The frame of the stand of pi-subagents: profiles, an isolated pi-web, terminal Pi in
// RPC mode and under tmux, and the readers of the files the extensions of the stand
// write. Every scenario file imports it and runs in a container of its own, so ports,
// sockets and temporary directories never meet another scenario.
// cspell:ignore sessiond
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import * as http from 'node:http'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  filesUnder, freePort, required, startPiWeb, stopChild, waitFor, type Loose, type PiWeb
} from '../../../../_shared/stand/helpers.ts'

export {
  DEFAULT_WAIT_MS, filesUnder, observe, waitFor, type Loose
} from '../../../../_shared/stand/helpers.ts'

export type Entry = Record<string, Loose>

export interface Reply {
  status: number
  body: Loose
}

const WEB_ROOT = required('STAND_WEB_ROOT')
const PI_ROOT = required('STAND_PI_ROOT')
const PACKAGE = required('STAND_PACKAGE')
const EXTENSIONS = path.join(import.meta.dirname, '..', 'extensions')
export const PROVIDER = path.join(EXTENSIONS, 'provider.ts')
export const STAND_EXTENSIONS = EXTENSIONS
// The test fixtures of the patched pi-subagents tree the stand loads.
export const PACKAGE_FIXTURES = path.join(PACKAGE, 'test', 'fixtures')
// Extensions of the harness of this repository, loaded by their path from its root; the
// stand checks a change of them the next time the tests of pi-subagents run.
const HARNESS_EXTENSIONS = path.join(import.meta.dirname, '..', '..', '..', '..', 'harness',
  'pi-dev', 'extensions')
export const WARMUP_WAITING = path.join(HARNESS_EXTENSIONS, 'warmup-waiting.ts')
export const COMPACT_CONTEXT = path.join(HARNESS_EXTENSIONS, 'compact-context.ts')

export function jsonLines (file: string): Entry[] {
  if (!fs.existsSync(file)) return []
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line !== '')
    .map((line) => JSON.parse(line) as Entry)
}

export function answerCount (file: string): number {
  return jsonLines(file).filter((entry) => entry.type === 'message' &&
    entry.message?.role === 'assistant').length
}

export function hasAssistant (file: string): boolean {
  return answerCount(file) > 0
}

export function sameFile (a: string, b: string): boolean {
  return fs.realpathSync(a) === fs.realpathSync(b)
}

async function request (
  target: { port: number } | { socketPath: string },
  method: string,
  route: string,
  body?: unknown
): Promise<Reply> {
  return await new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body)
    const headers: Record<string, string> = payload === undefined
      ? {}
      : { 'content-type': 'application/json' }
    const req = http.request({ host: '127.0.0.1', ...target, method, path: route, headers }, // DevSkim: ignore DS162092
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let parsed: unknown
          try {
            parsed = text === '' ? undefined : JSON.parse(text)
          } catch {
            parsed = text
          }
          resolve({ status: res.statusCode ?? 0, body: parsed })
        })
      })
    req.setTimeout(30_000, () => req.destroy(new Error(`${method} ${route} timed out`)))
    req.on('error', reject)
    if (payload !== undefined) req.write(payload)
    req.end()
  })
}

export interface Dirs {
  root: string
  work: string
  outside: string
  homeDir: string
  agentDir: string
  dataDir: string
  sessionsDir: string
  tempRoot: string
  audit: string
  peerLog: string
  rpcFile: string
}

// An agent of the profile: its name, more lines of its front matter and its prompt.
export interface AgentSpec {
  name: string
  extra?: string[]
  body?: string
}

export interface ProfileOptions {
  subagents?: boolean
  terminal?: boolean
  // Prompt cache warming as the scenarios of hosted children need it: costs and cache
  // times of both models, cacheWarming idle and warmup-waiting.ts.
  warming?: boolean
  // false switches compaction off, a number keeps that many recent tokens.
  compaction?: false | number
  extensions?: string[]
  // Added to the agents web-worker and web-open, or replacing the agent of its name.
  agents?: AgentSpec[]
  // More providers of models.json, such as the summary model of a pruned fork.
  models?: Entry
  // The config.json of the subagent extension.
  subagentConfig?: Entry
  // More environment of the session daemon of pi-web only, such as a preload.
  daemonEnv?: NodeJS.ProcessEnv
}

// The profile of the stand: the provider and the extensions of the stand, the agents of
// the scenarios, a registered project for pi-web, and pi-subagents when asked for.
// Children of a terminal Pi are separate Pi processes, so their agents name the provider.
export function makeDirs (options: ProfileOptions = {}): Dirs {
  const { subagents = true, terminal = false } = options
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stand-'))
  const at = (name: string): string => path.join(root, name)
  for (const name of ['home', 'agent/agents', 'data', 'sessions', 'work', 'outside',
    'subagents-temp']) fs.mkdirSync(at(name), { recursive: true })
  const dirs: Dirs = {
    root,
    work: fs.realpathSync(at('work')),
    outside: fs.realpathSync(at('outside')),
    homeDir: at('home'),
    agentDir: at('agent'),
    dataDir: at('data'),
    sessionsDir: at('sessions'),
    tempRoot: at('subagents-temp'),
    audit: at('audit.jsonl'),
    peerLog: at('peer-events.jsonl'),
    rpcFile: at('rpc.jsonl')
  }
  fs.writeFileSync(path.join(dirs.work, 'fixture.txt'), 'fixture content')
  fs.writeFileSync(at('web-config.json'), '{}\n')
  const compaction = options.compaction ?? (terminal ? false : 100)
  const warming = options.warming === true
  if (warming) fs.writeFileSync(`${dirs.audit}.no-cache-usage`, '')
  fs.writeFileSync(path.join(dirs.agentDir, 'settings.json'), JSON.stringify({
    defaultProvider: 'web-fixture',
    defaultModel: 'parent',
    compaction: compaction === false
      ? { enabled: false }
      : { enabled: true, keepRecentTokens: compaction },
    retry: { enabled: false },
    ...(warming ? { cacheWarming: 'idle' } : {}),
    ...(subagents ? { packages: [PACKAGE] } : {}),
    // A path named twice loads once: warming already brings warmup-waiting.ts.
    extensions: [...new Set([PROVIDER, path.join(EXTENSIONS, 'rpc-driver.ts'),
      path.join(EXTENSIONS, 'peer-event-log.ts'), path.join(EXTENSIONS, 'session-holds.ts'),
      ...(warming ? [WARMUP_WAITING] : []), ...(options.extensions ?? [])])]
  }))
  // Warming decides by the price of a missed cache, so both models get a cost here.
  const cost = { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 }
  const promptCache = { short: 15, long: 15 }
  const providers: Entry = {
    ...(warming
      ? {
          'web-fixture': {
            modelOverrides: { parent: { cost, promptCache }, worker: { cost, promptCache } }
          }
        }
      : {}),
    ...(options.models ?? {})
  }
  if (Object.keys(providers).length > 0) {
    fs.writeFileSync(path.join(dirs.agentDir, 'models.json'), JSON.stringify({ providers }))
  }
  if (options.subagentConfig !== undefined) {
    const configDir = path.join(dirs.agentDir, 'extensions', 'subagent')
    fs.mkdirSync(configDir, { recursive: true })
    fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify(options.subagentConfig))
  }
  const agent = ({ name, extra = [], body }: AgentSpec): void => {
    const lines = ['---', `name: ${name}`, 'description: stand worker',
      'model: web-fixture/worker', ...extra, ...(terminal ? [`extensions: ${PROVIDER}`] : []),
      'inheritGlobalContext: false', 'inheritProjectContext: false', 'inheritSkills: false',
      '---', body ?? `You are ${name}.`]
    fs.writeFileSync(path.join(dirs.agentDir, 'agents', `${name}.md`), lines.join('\n'))
  }
  const agents: AgentSpec[] = [{ name: 'web-worker', extra: ['tools: read'] }, { name: 'web-open' }]
  for (const spec of options.agents ?? []) {
    const at = agents.findIndex((known) => known.name === spec.name)
    if (at === -1) agents.push(spec)
    else agents[at] = spec
  }
  for (const spec of agents) agent(spec)
  const now = new Date().toISOString()
  fs.writeFileSync(path.join(dirs.dataDir, 'pi-package-dismissals.json'), JSON.stringify({
    dismissals: [{ profileDir: dirs.agentDir, packageId: '@jmfederico/pi-relay', dismissedAt: now }]
  }))
  fs.writeFileSync(path.join(dirs.dataDir, 'projects.json'), JSON.stringify({
    projects: [{ id: randomUUID(), name: 'work', path: dirs.work, createdAt: now }]
  }))
  return dirs
}

// Pi of the stand reaches no network and reports nothing; the extensions of the stand
// write where these variables point.
function piEnv (d: Dirs): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    HOME: d.homeDir,
    USERPROFILE: d.homeDir,
    XDG_CONFIG_HOME: path.join(d.root, 'config'),
    XDG_CACHE_HOME: path.join(d.root, 'cache'),
    TMPDIR: os.tmpdir(),
    PI_CODING_AGENT_DIR: d.agentDir,
    PI_CODING_AGENT_SESSION_DIR: d.sessionsDir,
    PI_SUBAGENTS_TEMP_ROOT: d.tempRoot,
    PI_SUBAGENTS_WEB_AUDIT: d.audit,
    STAND_PEER_LOG: d.peerLog,
    STAND_RPC_LOG: d.rpcFile,
    PI_OFFLINE: '1',
    PI_TELEMETRY: '0'
  }
}

interface Parent extends Dirs {
  parentId: string
  parentFile: string
  send: (text: string) => Promise<void>
  auditLines: () => Entry[]
  answers: (model: string) => Entry[]
  parentText: () => string
  logText: () => string
  stop: () => Promise<void>
}

export interface WebStand extends Parent {
  mode: 'web'
  port: number
  web: (method: string, route: string, body?: unknown) => Promise<Reply>
  prompt: (id: string, text: string) => Promise<Reply>
  active: () => Promise<number>
  // The session daemon over its socket, as pi-subagents reaches it.
  sessiond: (method: string, route: string, body?: unknown) => Promise<Reply>
  // Stops both processes of pi-web and starts them again on the same port and data.
  restart: () => Promise<void>
}

export interface TerminalPi {
  id: string
  file: string
  command: (body: Entry) => Promise<Entry>
  send: (text: string) => Promise<void>
  rpc: (method: string, params?: unknown) => Promise<Loose>
  stop: () => Promise<void>
}

export interface TerminalStand extends Parent {
  mode: 'terminal'
  command: (body: Entry) => Promise<Entry>
}

export type AnyStand = WebStand | TerminalStand

function auditOf (d: Dirs): Pick<Parent, 'auditLines' | 'answers'> {
  const auditLines = (): Entry[] => jsonLines(d.audit)
  return {
    auditLines,
    answers: (model) => auditLines().filter((line) => line.model === model &&
      line.event === undefined)
  }
}

// pi-web names a created session by its id and its file; a reply without them must not
// turn into the text `undefined`.
function createdSession (reply: Reply): { id: string, file: string } {
  const text = JSON.stringify(reply.body)
  assert.ok(reply.status >= 200 && reply.status < 300, `session created: ${text}`)
  const id: unknown = reply.body?.id
  const file: unknown = reply.body?.path
  assert.ok(typeof id === 'string' && id !== '', `the created session has an id: ${text}`)
  assert.ok(typeof file === 'string' && file !== '', `the created session has a file: ${text}`)
  return { id, file }
}

// An isolated pi-web: its own data directory, socket, port and profile, with a parent
// session made as the browser makes one, whose file Pi writes on its first turn.
export async function webBoot (options: ProfileOptions = {}): Promise<WebStand> {
  const d = makeDirs({ ...options, terminal: false })
  const port = await freePort()
  const socketPath = path.join(d.dataDir, 'sessiond.sock')
  const env = {
    ...piEnv(d),
    PI_WEB_CONFIG: path.join(d.root, 'web-config.json'),
    PI_WEB_DATA_DIR: d.dataDir,
    PI_WEB_PROJECTS_FILE: path.join(d.dataDir, 'projects.json'),
    PI_WEB_SESSIOND_SOCKET: socketPath,
    PI_WEB_HOST: '127.0.0.1', // DevSkim: ignore DS162092
    PI_WEB_PORT: String(port)
  }
  const web = async (method: string, route: string, body?: unknown): Promise<Reply> =>
    await request({ port }, method, route, body)
  const start = async (): Promise<PiWeb> => await startPiWeb(WEB_ROOT, d.work, env,
    path.join(d.root, 'pi-web.log'), async () => (await web('GET', '/api/sessiond/health')).status,
    { ...env, ...(options.daemonEnv ?? {}) })
  let piWeb = await start()
  const stop = async (): Promise<void> => await piWeb.stop()
  try {
    const { id: parentId, file: parentFile } =
      createdSession(await web('POST', '/api/sessions', { cwd: d.work }))
    const prompt = async (id: string, text: string): Promise<Reply> =>
      await web('POST', `/api/sessions/${id}/prompt`, { cwd: d.work, text })
    return {
      ...d,
      ...auditOf(d),
      mode: 'web',
      port,
      parentId,
      parentFile,
      web,
      prompt,
      send: async (text) => {
        const reply = await prompt(parentId, text)
        assert.equal(reply.status, 200, `prompt accepted: ${JSON.stringify(reply.body)}`)
      },
      active: async () => {
        const count: unknown = (await web('GET', '/api/sessiond/health')).body.activeSessions
        assert.ok(typeof count === 'number', `the daemon counts its sessions: ${String(count)}`)
        return count
      },
      sessiond: async (method, route, body) => await request({ socketPath }, method, route, body),
      restart: async () => {
        const old = piWeb
        await old.stop()
        // A failed start stops what it started; the stop of the stand then has nothing left.
        piWeb = { logText: old.logText, stop: async () => {} }
        piWeb = await start()
      },
      parentText: () => fs.existsSync(parentFile) ? fs.readFileSync(parentFile, 'utf8') : '',
      logText: () => piWeb.logText(),
      stop
    }
  } catch (error) {
    await stop()
    throw error
  }
}

// A terminal Pi in RPC mode over the directories of a stand. It carries no PI_WEB_*
// variable, so pi-subagents sees it outside pi-web.
export async function terminalPi (d: Dirs, { session }: { session?: string } = {}): Promise<TerminalPi> {
  const out = fs.openSync(path.join(d.root, `pi-term-${randomUUID().slice(0, 8)}.log`), 'a')
  const child = spawn(process.execPath, [path.join(PI_ROOT, 'dist', 'cli.js'), '--mode', 'rpc',
    ...(session === undefined ? [] : ['--session', session])],
  { cwd: d.work, env: piEnv(d), stdio: ['pipe', 'pipe', out] })
  let buffer = ''
  const responses: Entry[] = []
  child.stdout?.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
      const line = buffer.slice(0, at)
      buffer = buffer.slice(at + 1)
      try {
        const value = JSON.parse(line) as Entry
        if (value.type === 'response') responses.push(value)
      } catch {
        // Pi prints lines that are not JSON as well.
      }
    }
  })
  let sequence = 0
  const command = async (body: Entry): Promise<Entry> => {
    sequence += 1
    const id = `c${sequence}`
    child.stdin?.write(`${JSON.stringify({ id, ...body })}\n`)
    return await waitFor(`response ${id}`, () => responses.find((value) => value.id === id), 30_000)
  }
  const stop = async (): Promise<void> => {
    await stopChild(child)
    try {
      fs.closeSync(out)
    } catch {
      // closed by an earlier stop
    }
  }
  try {
    const state = await waitFor('the terminal Pi', async () => {
      const reply = await command({ type: 'get_state' }).catch(() => undefined)
      return reply?.success === true ? reply.data as Entry : undefined
    }, 60_000)
    const id: unknown = state.sessionId
    assert.ok(typeof id === 'string' && id !== '', 'the terminal Pi names its session')
    const send = async (text: string): Promise<void> => {
      const reply = await command({ type: 'prompt', message: text })
      assert.ok(reply.success, `prompt accepted: ${JSON.stringify(reply)}`)
    }
    return {
      id,
      file: String(state.sessionFile),
      command,
      send,
      rpc: async (method, params) => await rpcVia(d, id, send, method, params ?? {}),
      stop
    }
  } catch (error) {
    await stop()
    throw error
  }
}

// The parent of a terminal scenario is a terminal Pi of its own profile.
export async function terminalBoot (options: ProfileOptions = {}): Promise<TerminalStand> {
  const d = makeDirs({ ...options, terminal: true })
  const t = await terminalPi(d)
  return {
    ...d,
    ...auditOf(d),
    mode: 'terminal',
    parentId: t.id,
    parentFile: t.file,
    command: t.command,
    send: t.send,
    parentText: () => fs.existsSync(t.file) ? fs.readFileSync(t.file, 'utf8') : '',
    logText: () => filesUnder(d.root).filter((file) => path.basename(file).startsWith('pi-term-'))
      .map((file) => fs.readFileSync(file, 'utf8')).join('\n'),
    stop: t.stop
  }
}

export function rpcLines (d: Dirs, sessionId: string, method: string): Entry[] {
  return jsonLines(d.rpcFile).filter((line) => line.sessionId === sessionId && line.method === method)
}

// `/rpc <method> <json>` is a command of the rpc-driver extension: the reply lands in
// the RPC log of the stand under the session id, without a model turn.
async function rpcVia (
  d: Dirs,
  sessionId: string,
  send: (text: string) => Promise<void>,
  method: string,
  params: unknown
): Promise<Loose> {
  const before = rpcLines(d, sessionId, method).length
  await send(`/rpc ${method}${params === undefined ? '' : ` ${JSON.stringify(params)}`}`)
  const line = await waitFor(`the reply of ${method} of ${sessionId}`,
    () => rpcLines(d, sessionId, method)[before])
  return line.reply
}

// One RPC request from the parent of the stand in either mode.
export async function rpc (s: AnyStand, method: string, params?: unknown): Promise<Loose> {
  return await rpcVia(s, s.parentId, s.send, method, params)
}

// One RPC request from any session of pi-web.
export async function rpcOf (
  s: WebStand, id: string, method: string, params?: unknown
): Promise<Loose> {
  const send = async (text: string): Promise<void> => {
    const reply = await s.prompt(id, text)
    assert.equal(reply.status, 200, `prompt accepted: ${JSON.stringify(reply.body)}`)
  }
  return await rpcVia(s, id, send, method, params ?? {})
}

export function providerCalls (d: Dirs): number {
  return jsonLines(d.audit).filter((line) => line.event === 'call').length
}

// Events the rpc-driver extension logged, such as subagent:async-complete.
export function eventsOf (d: Dirs, name: string): Entry[] {
  return jsonLines(d.rpcFile).filter((line) => line.event === name).map((line) => line.data)
}

export function peerEventsOf (d: Dirs, sessionId: string | undefined, channel: string): Entry[] {
  return jsonLines(d.peerLog).filter((record) => record.channel === channel &&
    (sessionId === undefined || record.sessionId === sessionId)).map((record) => record.data)
}

export function peerCards (file: string, requestId?: string): Entry[] {
  return jsonLines(file).filter((entry) => entry.type === 'custom_message' &&
    entry.customType === 'subagent_peer_request' &&
    (requestId === undefined || JSON.stringify(entry).includes(requestId)))
}

export function checkReplyEvent (event: Entry, expected: Entry): void {
  for (const key of ['requestId', 'to', 'reason', 'status', 'message']) {
    if (expected[key] !== undefined) assert.equal(event[key], expected[key], `${key} of the peer-reply`)
  }
}

// A session of pi-web without a prompt, so Pi has not written its file yet.
export async function createSession (s: WebStand): Promise<{ id: string, file: string }> {
  return createdSession(await s.web('POST', '/api/sessions', { cwd: s.work }))
}

// A plain session of pi-web whose file Pi has written after its first prompt.
export async function newSession (s: WebStand, text: string): Promise<{ id: string, file: string }> {
  const session = await createSession(s)
  await plainTurn(s, session.id, session.file, text)
  return session
}

// A fork of a session file, made by the session manager of the Pi of the stand.
export async function forkSession (d: Dirs, file: string): Promise<{ id: string, file: string }> {
  const { SessionManager } = await import(path.join(PI_ROOT, 'dist', 'index.js'))
  const forked = SessionManager.forkFrom(file, d.work, path.dirname(file))
  const id: unknown = forked.getSessionId()
  const forkFile: unknown = forked.getSessionFile()
  assert.ok(typeof id === 'string' && id !== '', 'the fork has an id')
  assert.ok(typeof forkFile === 'string' && forkFile !== '', 'the fork has a file')
  return { id, file: forkFile }
}

// The status of a session as the browser polls it.
export async function sessionStatus (s: WebStand, id: string): Promise<Entry> {
  const query = `cwd=${encodeURIComponent(s.work)}`
  return (await s.web('GET', `/api/sessions/${encodeURIComponent(id)}/status?${query}`)).body
}

// pi-web accepts the prompt before the turn starts, so a turn ends with a new answer in
// the file and the session idle again, also in a session that has answered before.
export async function plainTurn (s: WebStand, id: string, file: string, text: string): Promise<void> {
  const before = answerCount(file)
  const reply = await s.prompt(id, text)
  assert.equal(reply.status, 200, `prompt accepted: ${JSON.stringify(reply.body)}`)
  await waitFor(`the answer to «${text}» in ${id}`, async () => answerCount(file) > before &&
    (await sessionStatus(s, id)).isStreaming === false)
}

// A peer request written straight into the supervisor channel of a session, as another
// process would write it.
export function writePeerRequest (
  d: Dirs,
  channelOwner: string,
  addressee: string,
  senderFile: string
): { id: string, file: string, repliesDir: string } {
  const channel = path.join(d.tempRoot, 'supervisor-channels', `peer-${channelOwner}`)
  for (const dir of ['requests', 'replies']) {
    fs.mkdirSync(path.join(channel, dir), { recursive: true, mode: 0o700 })
  }
  const id = randomUUID()
  const body = {
    type: 'subagent.supervisor.request',
    id,
    createdAt: Date.now(),
    reason: 'need_decision',
    message: `peer question ${id}`,
    expectsReply: true,
    orchestratorSessionId: addressee,
    sender: { sessionFile: senderFile }
  }
  const staging = path.join(channel, `.${id}.tmp`)
  fs.writeFileSync(staging, JSON.stringify(body))
  const file = path.join(channel, 'requests', `${id}.json`)
  fs.renameSync(staging, file)
  return { id, file, repliesDir: path.join(channel, 'replies') }
}

export function addressFiles (d: Dirs, id: string): string[] {
  const dir = path.join(d.tempRoot, 'peer-addresses', id)
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).filter((name) => /^address-\d+-\d+\.json$/.test(name))
}

export function readAddress (d: Dirs, id: string, name: string): Entry {
  return JSON.parse(fs.readFileSync(path.join(d.tempRoot, 'peer-addresses', id, name), 'utf8'))
}

function dump (s: AnyStand): void {
  console.log('PARENT FILE:', s.parentText().slice(-3000))
  const answers = s.auditLines().map(({ model, event, hold, lastUser, content, at }) =>
    ({ model, event, hold, lastUser: lastUser?.slice(0, 200), content, at }))
  console.log('AUDIT:', JSON.stringify(answers).slice(-3000))
  console.log('PEER EVENTS:', JSON.stringify(jsonLines(s.peerLog)).slice(0, 3000))
  console.log('RPC LOG:', JSON.stringify(jsonLines(s.rpcFile)).slice(-3000))
  const settle = jsonLines(`${s.audit}.settle.jsonl`)
  if (settle.length > 0) console.log('SETTLE LOG:', JSON.stringify(settle).slice(-3000))
  console.log('LOG:', s.logText().split('\n').filter((line) => !line.includes('incoming request') &&
    !line.includes('request completed')).join('\n').slice(-3000))
}

// Runs the body of a scenario, prints what the stand saw when it fails and always
// stops the processes of the stand.
export async function guard<S extends AnyStand> (s: S, body: () => Promise<void>): Promise<void> {
  try {
    await body()
  } catch (error) {
    dump(s)
    throw error
  } finally {
    await s.stop()
  }
}

// The same body in pi-web and then in a terminal Pi, each on a fresh stand.
export async function bothModes (name: string, body: (s: AnyStand) => Promise<void>): Promise<void> {
  for (const mode of ['web', 'terminal']) {
    const s = mode === 'web' ? await webBoot() : await terminalBoot()
    console.log(`-- ${name} in ${mode}`)
    await guard(s, async () => await body(s))
  }
}

// tmux of the stand uses a socket of its own, so a scenario never touches another
// tmux server.
export function tmux (...args: string[]): string {
  const result = spawnSync('tmux', ['-L', 'stand', ...args], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`tmux ${args.join(' ')}: ${result.stderr}`)
  return result.stdout
}

export function stopTmux (): void {
  spawnSync('tmux', ['-L', 'stand', 'kill-server'], { encoding: 'utf8' })
}

export interface TmuxShared {
  root: string
  work: string
  tempRoot: string
  audit: string
}

export function tmuxShared (): TmuxShared {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stand-tmux-'))
  fs.mkdirSync(path.join(root, 'work'), { recursive: true })
  fs.mkdirSync(path.join(root, 'subagents-temp'), { recursive: true })
  return {
    root,
    work: fs.realpathSync(path.join(root, 'work')),
    tempRoot: path.join(root, 'subagents-temp'),
    audit: path.join(root, 'audit.jsonl')
  }
}

export interface TmuxPi {
  name: string
  id: string
  file: string | undefined
  rpcFile: string
  pane: () => string
  type: (text: string) => Promise<void>
  rpc: (method: string, params: unknown) => Promise<Loose>
  events: (channel: string) => Entry[]
}

const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`

// An interactive Pi in a tmux session of its own profile; Pi processes of one shared
// root see each other through the shared temp root of pi-subagents.
export async function tmuxPi (name: string, shared: TmuxShared, extraArgs: string[] = []): Promise<TmuxPi> {
  const root = path.join(shared.root, name)
  const d: Dirs = {
    root,
    work: shared.work,
    outside: shared.work,
    homeDir: path.join(root, 'home'),
    agentDir: path.join(root, 'agent'),
    dataDir: path.join(root, 'data'),
    sessionsDir: path.join(root, 'sessions'),
    tempRoot: shared.tempRoot,
    audit: shared.audit,
    peerLog: path.join(root, 'peer-events.jsonl'),
    rpcFile: path.join(root, 'rpc.jsonl')
  }
  for (const dir of [d.homeDir, path.join(d.agentDir, 'agents'), d.sessionsDir]) {
    fs.mkdirSync(dir, { recursive: true })
  }
  fs.writeFileSync(path.join(d.agentDir, 'settings.json'), JSON.stringify({
    defaultProvider: 'web-fixture',
    defaultModel: 'parent',
    compaction: { enabled: false },
    retry: { enabled: false },
    packages: [PACKAGE],
    extensions: [PROVIDER, path.join(EXTENSIONS, 'rpc-driver.ts'),
      path.join(EXTENSIONS, 'peer-event-log.ts')]
  }))
  const env = { ...piEnv(d), TERM: 'xterm-256color' }
  const assignments = Object.entries(env).map(([key, value]) => `${key}=${quote(String(value))}`)
  const command = ['env', ...assignments, quote(process.execPath),
    quote(path.join(PI_ROOT, 'dist', 'cli.js')), ...extraArgs].join(' ')
  tmux('new-session', '-d', '-s', name, '-x', '170', '-y', '50', '-c', shared.work, command)
  const pane = (): string => tmux('capture-pane', '-p', '-t', name)
  const onFailure = (error: unknown): never => {
    console.log(`PANE ${name}:\n${pane()}`)
    throw error
  }
  const started = await waitFor(`the session start of ${name}`,
    () => jsonLines(d.rpcFile).find((line) => line.event === 'session_start')).catch(onFailure)
  // The editor shows the typed text before Enter submits it.
  const type = async (text: string): Promise<void> => {
    tmux('send-keys', '-t', name, '-l', text)
    const tail = text.replace(/\s+/g, '').slice(-30)
    await waitFor(`the typed text in ${name}`, () => pane().replace(/\s+/g, '').includes(tail))
      .catch(onFailure)
    tmux('send-keys', '-t', name, 'Enter')
  }
  const id: unknown = started.sessionId
  assert.ok(typeof id === 'string' && id !== '', `the session of ${name} has an id`)
  return {
    name,
    id,
    file: started.sessionFile,
    rpcFile: d.rpcFile,
    pane,
    type,
    rpc: async (method, params) => await rpcVia(d, id, type, method, params).catch(onFailure),
    events: (channel) => peerEventsOf(d, undefined, channel)
  }
}
