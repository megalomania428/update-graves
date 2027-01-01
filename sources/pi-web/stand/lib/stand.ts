// The frame of the stand of pi-web: a stub of the Anthropic Messages API, an isolated
// pi-web with cache warming on idle sessions, registered projects and the browser
// helpers of the scenarios. Every scenario file runs in a container of its own.
// cspell:ignore sessiond toolu
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as http from 'node:http'
import * as net from 'node:net'
import * as os from 'node:os'
import * as path from 'node:path'
import { chromium, type Browser, type Locator, type Page } from 'playwright'
import {
  filesUnder, freePort, required, startPiWeb, waitFor, type Loose
} from '../../../../_shared/stand/helpers.ts'

export { DEFAULT_WAIT_MS, observe, waitFor } from '../../../../_shared/stand/helpers.ts'

export type Entry = Record<string, Loose>

export interface Reply {
  status: number
  body: Loose
}

const WEB_ROOT = required('STAND_WEB_ROOT')
// This is the cache TTL, not the delay before the next refresh.
export const CACHE_SECONDS = 15

const USAGE = { input_tokens: 10, cache_read_input_tokens: 100000, cache_creation_input_tokens: 100000 }
const QUESTION = {
  questions: [{
    id: 'q1',
    question: 'Which database?',
    options: [{ value: 'pg', label: 'Postgres' }, { value: 'my', label: 'MySQL' }]
  }]
}

// The prompt `CALL <tool>` makes the stub call that tool with these arguments.
export const CHILD_PROMPT = 'child task'
const CALL_INPUT: Record<string, Entry> = { spawn_subsession: { prompt: CHILD_PROMPT } }

export interface Stub {
  port: number
  // Answers with a dated model id that the model registry does not know.
  dated: boolean
  journal: Entry[]
  held: () => number
  holdReplyTo?: string
  releaseReply?: () => void
  close: () => Promise<void>
}

function lastUserMessage (messages: Loose): { text: string, toolResult: boolean } {
  const last = Array.isArray(messages) ? messages.at(-1) : undefined
  if (last?.role !== 'user') return { text: '', toolResult: false }
  if (typeof last.content === 'string') return { text: last.content, toolResult: false }
  const parts: Entry[] = Array.isArray(last.content) ? last.content : []
  return {
    text: parts.map((part) => part.text ?? '').join(' '),
    toolResult: parts.some((part) => part.type === 'tool_result')
  }
}

// The Anthropic Messages API as Pi calls it: a plain answer with a large cached prompt
// in the usage, and one token for the max_tokens 1 request of a cache refresh.
async function startStub (): Promise<Stub> {
  const held = new Set<http.ServerResponse>()
  const stub: Stub = {
    port: 0, dated: false, journal: [], held: () => held.size, close: async () => {}
  }
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      const request = JSON.parse(text === '' ? '{}' : text) as Entry
      const { text: lastUser, toolResult } = lastUserMessage(request.messages)
      const warm = request.max_tokens === 1
      const ask = request.stream === true && !warm && !toolResult && /\bASK\b/.test(lastUser) &&
        Array.isArray(request.tools) && request.tools.some((tool) => tool.name === 'ask_user')
      const called = /^CALL (\w+)$/.exec(lastUser)?.[1]
      const call = request.stream === true && !warm && !toolResult && called !== undefined &&
        Array.isArray(request.tools) && request.tools.some((tool) => tool.name === called)
      const use = ask
        ? { name: 'ask_user', input: QUESTION }
        : call ? { name: called, input: CALL_INPUT[called] ?? {} } : undefined
      const slow = request.stream === true && !warm && !ask && !toolResult &&
        /\bSLOW\b/.test(lastUser)
      const kind = warm ? 'warm' : ask ? 'ask' : call ? 'call' : slow ? 'slow' : 'plain'
      stub.journal.push({
        at: Date.now(),
        url: req.url,
        kind,
        model: request.model,
        lastUser,
        toolResult,
        stream: request.stream === true
      })
      const requested = String(request.model ?? 'fake-model')
      const model = stub.dated ? `${requested}-20991231` : requested
      if (request.stream !== true) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          id: 'msg_title',
          type: 'message',
          role: 'assistant',
          model,
          content: [{ type: 'text', text: 'Stand session' }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { ...USAGE, output_tokens: 1 }
        }))
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      const send = (type: string, data: Entry): void => {
        res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
      }
      const n = stub.journal.length
      send('message_start', {
        message: {
          id: `msg_${n}`,
          type: 'message',
          role: 'assistant',
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { ...USAGE, output_tokens: 1 }
        }
      })
      if (use !== undefined) {
        send('content_block_start', {
          index: 0,
          content_block: { type: 'tool_use', id: `toolu_${n}`, name: use.name, input: {} }
        })
        send('content_block_delta', {
          index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(use.input) }
        })
      } else {
        send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
        send('content_block_delta', {
          index: 0, delta: { type: 'text_delta', text: warm ? '.' : 'Done.' }
        })
      }
      // A loaded runner must not finish the slow reply before the browser can stop it.
      if (slow) {
        held.add(res)
        res.once('close', () => held.delete(res))
        return
      }
      const finish = (): void => {
        send('content_block_stop', { index: 0 })
        send('message_delta', {
          delta: {
            stop_reason: use !== undefined ? 'tool_use' : warm ? 'max_tokens' : 'end_turn',
            stop_sequence: null
          },
          usage: { ...USAGE, output_tokens: 5 }
        })
        send('message_stop', {})
        res.end()
      }
      if (kind === 'plain' && lastUser === stub.holdReplyTo) {
        // Observe the active turn before ending this one reply on demand.
        stub.holdReplyTo = undefined
        held.add(res)
        res.once('close', () => held.delete(res))
        stub.releaseReply = () => {
          stub.releaseReply = undefined
          finish()
        }
        return
      }
      finish()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve)) // DevSkim: ignore DS162092
  stub.port = (server.address() as net.AddressInfo).port
  stub.close = async () => {
    for (const response of held) response.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  return stub
}

export interface Session {
  id: string
  cwd: string
}

interface Project {
  id: string
  path: string
}

export interface Stand {
  base: string
  stub: Stub
  project: Project
  api: (method: string, route: string, body?: unknown) => Promise<Reply>
  freshSession: (name: string, text: string, projectName?: string,
    turnTimeout?: number) => Promise<Session>
  freshQuestion: (name: string, text: string) => Promise<Session>
  status: (s: Session) => Promise<Entry>
  warmList: () => Promise<Entry[]>
  warmCount: (s: Session) => number
  entries: (s: Session) => Entry[]
  send: (s: Session, text: string) => Promise<void>
  // One prompt of a session, done when its answer is in the file and the session idle.
  turn: (s: Session, text: string) => Promise<void>
  restartDaemon: () => Promise<void>
  logText: () => string
  stop: () => Promise<void>
}

export function sessionRoute (s: Session, suffix: string): string {
  return `/sessions/${encodeURIComponent(s.id)}${suffix}`
}

export function checkReply (reply: Reply, what: string): void {
  assert.ok(reply.status >= 200 && reply.status < 300,
    `${what}: HTTP ${reply.status} ${JSON.stringify(reply.body).slice(0, 500)}`)
}

const MODEL = {
  reasoning: false,
  input: ['text'],
  contextWindow: 1000000,
  maxTokens: 8192,
  cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  promptCache: { short: CACHE_SECONDS, long: CACHE_SECONDS }
}

// An isolated pi-web with its own data, socket, port and profile, whose sessions warm
// their cache while idle, and one registered git project p1 unless more are needed.
export async function boot (projectNames: string[] = ['p1'],
  configureDaemon?: (root: string, webRoot: string) => NodeJS.ProcessEnv): Promise<Stand> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stand-'))
  const at = (name: string): string => path.join(root, name)
  for (const name of ['home', 'agent', 'data', ...projectNames]) {
    fs.mkdirSync(at(name), { recursive: true })
  }
  const daemonOptions = configureDaemon?.(root, WEB_ROOT)
  const stub = await startStub()
  fs.writeFileSync(at('config.json'), '{}\n')
  fs.writeFileSync(at('gitconfig'), '')
  fs.writeFileSync(path.join(at('agent'), 'models.json'), JSON.stringify({
    providers: {
      anthropic: {
        baseUrl: `http://127.0.0.1:${stub.port}`, // DevSkim: ignore DS137138,DS162092
        api: 'anthropic-messages',
        apiKey: 'fake',
        models: [{ id: 'fake-model', name: 'Fake Claude', ...MODEL },
          { id: 'fake-model-b', name: 'Fake Claude B', ...MODEL }]
      }
    }
  }))
  fs.writeFileSync(path.join(at('agent'), 'settings.json'), JSON.stringify({
    defaultProvider: 'anthropic',
    defaultModel: 'fake-model',
    defaultThinkingLevel: 'off',
    cacheWarming: 'idle'
  }))
  const port = await freePort()
  const env = {
    PATH: process.env.PATH,
    HOME: at('home'),
    TMPDIR: os.tmpdir(),
    GIT_CONFIG_GLOBAL: at('gitconfig'),
    PI_WEB_DATA_DIR: at('data'),
    PI_WEB_SESSIOND_SOCKET: at('sessiond.sock'),
    PI_WEB_CONFIG: at('config.json'),
    PI_WEB_PORT: String(port),
    PI_WEB_HOST: '127.0.0.1', // DevSkim: ignore DS162092
    PI_CODING_AGENT_DIR: at('agent'),
    PI_OFFLINE: '1',
    PI_TELEMETRY: '0'
  }
  const base = `http://127.0.0.1:${port}` // DevSkim: ignore DS137138
  const call = async (prefix: string, method: string, route: string, body?: unknown): Promise<Reply> => {
    const response = await fetch(`${base}${prefix}${route}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    const text = await response.text()
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = text
    }
    return { status: response.status, body: parsed }
  }
  const api = async (method: string, route: string, body?: unknown): Promise<Reply> =>
    await call('/api/machines/local', method, route, body)
  // The projects route answers before the session daemon listens, and a prompt needs it.
  const piWeb = await startPiWeb(WEB_ROOT, root, env, at('pi-web.log'),
    async () => (await call('/api', 'GET', '/sessiond/health')).status,
    daemonOptions === undefined ? env : { ...env, ...daemonOptions })
    .catch(async (error: unknown) => {
      await stub.close()
      throw error
    })
  const stop = async (): Promise<void> => {
    await piWeb.stop()
    await stub.close()
  }
  try {
    const projects = new Map<string, Project>()
    for (const name of projectNames) {
      const init = spawnSync('git', ['init', '-q', at(name)], { env, encoding: 'utf8' })
      assert.equal(init.status, 0, init.stderr)
      const created = await call('/api', 'POST', '/projects', { name, path: at(name) })
      checkReply(created, `register ${name}`)
      projects.set(name, { id: String(created.body.id), path: String(created.body.path) })
    }
    const project = projects.get('p1')
    assert.ok(project, 'p1 is registered')
    const status = async (s: Session): Promise<Entry> => {
      const reply = await api('GET', sessionRoute(s, `/status?cwd=${encodeURIComponent(s.cwd)}`))
      checkReply(reply, `status of ${s.id}`)
      return reply.body
    }
    const entries = (s: Session): Entry[] => {
      const file = filesUnder(path.join(at('agent'), 'sessions'))
        .find((name) => name.endsWith('.jsonl') && name.includes(s.id))
      if (file === undefined) return []
      return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line !== '')
        .map((line) => JSON.parse(line) as Entry)
    }
    const answers = (s: Session): number => entries(s).filter((entry) =>
      entry.type === 'message' && entry.message?.role === 'assistant').length
    const send = async (s: Session, text: string): Promise<void> => {
      const sent = await api('POST', sessionRoute(s, '/prompt'), { cwd: s.cwd, text })
      checkReply(sent, `send «${text}»`)
    }
    // The status may still be idle right after the prompt is accepted, so a turn ends
    // with a new answer in the session file and the session idle again.
    const turn = async (s: Session, text: string, turnTimeout?: number): Promise<void> => {
      const before = answers(s)
      await send(s, text)
      await waitFor(`the answer to «${text}»`, async () =>
        answers(s) > before && (await status(s)).isStreaming === false, turnTimeout)
    }
    const fresh = async (name: string, projectName: string,
      setup: (s: Session) => Promise<void>): Promise<Session> => {
      const workspace = projects.get(projectName)
      assert.ok(workspace, `project ${projectName} is registered`)
      const made = await api('POST', '/sessions', { cwd: workspace.path })
      checkReply(made, `create sess-${name}`)
      const id = (made.body.session ?? made.body).id
      assert.ok(typeof id === 'string' && id !== '', `sess-${name} has an id`)
      const s = { id, cwd: workspace.path }
      await setup(s)
      const rename = await api('POST', sessionRoute(s, '/rename'), { cwd: s.cwd, name: `sess-${name}` })
      checkReply(rename, `rename sess-${name}`)
      return s
    }
    return {
      base,
      stub,
      project,
      api,
      status,
      entries,
      send,
      turn,
      freshSession: async (name, text, projectName = 'p1', turnTimeout) =>
        await fresh(name, projectName, async (s) => await turn(s, text, turnTimeout)),
      freshQuestion: async (name, text) => await fresh(name, 'p1', async (s) => {
        await send(s, text)
        await waitFor(`an open question in sess-${name}`, async () => {
          const state = await status(s)
          return state.isStreaming === false && typeof state.pendingAsk?.askId === 'string'
        })
      }),
      warmList: async () => {
        const reply = await api('GET', '/sessions/cache-warming')
        checkReply(reply, 'list warming sessions')
        assert.ok(Array.isArray(reply.body.sessions), 'warming list is an array')
        return reply.body.sessions as Entry[]
      },
      warmCount: (s) => entries(s).filter((entry) => entry.type === 'usage' &&
        entry.kind === 'cache_warm').length,
      restartDaemon: piWeb.restartDaemon,
      logText: piWeb.logText,
      stop
    }
  } catch (error) {
    await stop()
    throw error
  }
}

export function logFailure (s: Stand): void {
  console.log('LOG:', s.logText().slice(-3000))
  console.log('STUB:', JSON.stringify(s.stub.journal).slice(-2000))
}

// Runs the body of a scenario with a browser and always stops the browser and pi-web.
export async function withBrowser (s: Stand, body: (page: Page) => Promise<void>,
  beforeNavigation?: (page: Page) => void | Promise<void>): Promise<void> {
  let browser: Browser | undefined
  try {
    browser = await chromium.launch()
    const page = await browser.newPage({ viewport: { width: 1500, height: 950 } })
    await beforeNavigation?.(page)
    await page.goto(s.base)
    await page.getByRole('button', { name: 'Show Actions' }).first().waitFor()
    await body(page)
  } catch (error) {
    logFailure(s)
    throw error
  } finally {
    try {
      await browser?.close()
    } finally {
      await s.stop()
    }
  }
}

export function row (page: Page, name: string): Locator {
  return page.locator('.action-row', { hasText: name }).first()
}

export function projectRow (page: Page, name: string): Locator {
  return page.locator('.workspace-primary-label', { hasText: new RegExp(`^${name}$`) }).first()
}

// Opens a session from the sidebar and waits until it is the selected one.
export async function openSession (page: Page, project: string, name: string): Promise<void> {
  await projectRow(page, project).click()
  await row(page, name).locator('.action-name').click()
  await page.locator('.action-row.selected', { hasText: name }).first().waitFor()
}

export async function openPalette (page: Page, action: string): Promise<void> {
  await page.getByRole('button', { name: 'Show Actions' }).first().click()
  await page.locator('input[placeholder="Search actions..."]').fill(action)
  await page.keyboard.press('Enter')
}

// The text of the cache warming window, shadow roots included.
export async function dialogText (page: Page): Promise<string> {
  const text = await page.locator('cache-warming-dialog').evaluate((root) => {
    const deep = (node: Node): string => {
      let out = ''
      const shadow = (node as Element).shadowRoot
      if (shadow !== null && shadow !== undefined) for (const child of shadow.childNodes) out += deep(child)
      for (const child of node.childNodes) out += deep(child)
      if (node.nodeType === 3) out += `${node.textContent ?? ''} `
      return out
    }
    return deep(root)
  })
  return text.replace(/\s+/g, ' ')
}
