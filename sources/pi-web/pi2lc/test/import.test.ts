// cspell:ignore convo convos
import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { main, type Io } from '../src/main.ts'
import { lit, tempDir } from './helpers.ts'
interface Behavior {
  twoFactor?: boolean
  dropMessage?: boolean
  tagStatus?: number
  tagExpired?: boolean
  secondLoginStatus?: number
  secondLoginFails?: boolean
  privateShare?: boolean
  shareStatus?: number
  mcpStatus?: number
  mcpFails?: boolean
  shareRedirect?: Redirect
  mcpRedirect?: Redirect
  listStatus?: number
  failOn?: string
  cutBodyOn?: string
  importStatus?: number
  noConversation?: boolean
  twoConversations?: boolean
  redirect?: Moved
  shareBody?: string
  mcpBody?: string
  listBody?: string
  tagBody?: string
  messagesBody?: string
}
interface Moved {
  path: string
  status: number
  foreign: boolean
}
interface Hosts {
  self: string
  foreign: string
}
interface Redirect {
  status: number
  location?: string
}
type Answer = [number, unknown, string?]
interface Call {
  method: string
  path: string
  body: unknown
  fileName?: string
  auth?: string
}
interface Conversation {
  id: string
  tags: string[]
  messages: number
}
interface Result {
  code: number
  out: string
  err: string
  calls: Call[]
  foreign: string
  foreignHits: string[]
}
let root = ''
let file = ''
let toolFile = ''
const original = {
  conversationId: 'source',
  title: 'test',
  endpoint: 'agents',
  options: { endpoint: 'agents', tags: ['keep'] },
  messages: [{ messageId: 'm1' }, { messageId: 'm2' }]
}
before(async () => {
  root = await tempDir()
  file = join(root, 'session.librechat.json')
  await writeFile(file, JSON.stringify(original))
  toolFile = join(root, 'tools.librechat.json')
  const card = { type: 'tool_call', tool_call: { id: 'c1', name: 'pi_read' } }
  await writeFile(toolFile, JSON.stringify({
    ...original,
    messages: [{ messageId: 'm1' }, { messageId: 'm2', content: [card] }]
  }))
})
after(async () => {
  await rm(root, { recursive: true, force: true })
})
const refused = new Error('connect ECONNREFUSED 127.0.0.1:1')
const refusedLit = lit(refused.message)
async function readRequest (request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks)
}
async function upload (request: IncomingMessage, raw: Buffer, call: Call,
  behavior: Behavior, conversations: Conversation[]): Promise<Answer> {
  const form = await new Request('http://localhost/', {
    method: 'POST',
    headers: { 'content-type': request.headers['content-type'] ?? '' },
    body: raw
  }).formData()
  const sent = form.get('file') as File
  const document = JSON.parse(await sent.text())
  call.body = document
  call.fileName = sent.name
  const count = document.messages.length as number
  const stored = {
    id: 'chat-1',
    tags: document.options.tags,
    messages: behavior.dropMessage === true ? count - 1 : count
  }
  if (behavior.noConversation !== true) {
    conversations.push(stored)
  }
  if (behavior.twoConversations === true) {
    conversations.push({ ...stored, id: 'chat-2' })
  }
  return [201, { message: 'Conversation(s) imported successfully' }]
}
async function handle (request: IncomingMessage, behavior: Behavior, calls: Call[],
  conversations: Conversation[], hosts: Hosts): Promise<Answer> {
  const url = new URL(request.url ?? '/', 'http://localhost')
  const raw = await readRequest(request)
  const auth = request.headers.authorization
  const call: Call = { method: request.method ?? '', path: url.pathname, body: undefined }
  call.auth = auth
  calls.push(call)
  const moved = behavior.redirect
  if (moved?.path === url.pathname) {
    const base = moved.foreign ? hosts.foreign : hosts.self
    return [moved.status, {}, `${base}/moved${url.pathname}`]
  }
  if (url.pathname === '/api/auth/login') {
    call.body = JSON.parse(raw.toString())
    const logins = calls.filter((item) => item.path === '/api/auth/login').length
    if (logins > 1 && behavior.secondLoginStatus !== undefined) {
      return [behavior.secondLoginStatus, { message: 'Too many attempts' }]
    }
    return behavior.twoFactor === true
      ? [200, { twoFAPending: true, tempToken: 'temp' }]
      : [200, { token: 'jwt', user: {} }]
  }
  if (request.method === 'GET' && url.pathname === '/api/share/share-1' &&
    behavior.shareRedirect !== undefined) {
    return [behavior.shareRedirect.status, {}, behavior.shareRedirect.location]
  }
  if (url.pathname === '/api/mcp/servers' && behavior.mcpRedirect !== undefined) {
    return [behavior.mcpRedirect.status, {}, behavior.mcpRedirect.location]
  }
  if (request.method === 'GET' && url.pathname === '/api/share/share-1' &&
    behavior.shareBody !== undefined) {
    return [200, behavior.shareBody]
  }
  if (request.method === 'GET' && url.pathname === '/api/share/share-1' &&
    behavior.privateShare !== true) {
    return [behavior.shareStatus ?? 200, { messages: [] }]
  }
  if (url.pathname === '/api/mcp/servers' && behavior.mcpBody !== undefined) {
    return [200, behavior.mcpBody]
  }
  if (url.pathname === '/api/mcp/servers' && behavior.mcpStatus !== undefined) {
    return [behavior.mcpStatus, {}]
  }
  if (auth !== 'Bearer jwt') {
    return [401, { message: 'Unauthorized' }]
  }
  if (url.pathname === '/api/convos/import') {
    return behavior.importStatus === undefined
      ? await upload(request, raw, call, behavior, conversations)
      : [behavior.importStatus, { message: 'File exceeds the maximum allowed size' }]
  }
  if (url.pathname === '/api/convos' && behavior.listStatus !== undefined) {
    return [behavior.listStatus, { message: 'broken' }]
  }
  if (url.pathname === '/api/convos' && behavior.listBody !== undefined) {
    return [200, behavior.listBody]
  }
  if (url.pathname === '/api/convos') {
    const tag = url.searchParams.get('tags') ?? ''
    const found = conversations.filter((item) => item.tags.includes(tag))
    const listed = found.map((item) => ({ conversationId: item.id }))
    return [200, { conversations: listed, nextCursor: null }]
  }
  if (url.pathname === '/api/messages/chat-1' && behavior.messagesBody !== undefined) {
    return [200, behavior.messagesBody]
  }
  if (url.pathname === '/api/messages/chat-1') {
    return [200, Array.from({ length: conversations[0].messages }, () => ({}))]
  }
  if (url.pathname === '/api/tags/convo/chat-1') {
    call.body = JSON.parse(raw.toString())
    if (behavior.tagExpired === true) {
      return [401, { message: 'Unauthorized' }]
    }
    if (behavior.tagBody !== undefined) {
      return [200, behavior.tagBody]
    }
    return behavior.tagStatus === undefined
      ? [200, []]
      : [behavior.tagStatus, { message: 'no' }]
  }
  if (url.pathname === '/api/share/chat-1') {
    return [200, { shareId: 'share-1', conversationId: 'chat-1' }]
  }
  return [404, { message: 'not found' }]
}
async function run (args: string[], behavior: Behavior,
  env: Record<string, string> = {}): Promise<Result> {
  const calls: Call[] = []
  const conversations: Conversation[] = []
  const foreignHits: string[] = []
  const hosts: Hosts = { self: '', foreign: '' }
  const server: Server = createServer((request, response) => {
    handle(request, behavior, calls, conversations, hosts).then(
      ([status, body, location]) => {
        const type = typeof body === 'string' ? 'text/html' : 'application/json'
        response.writeHead(status, location === undefined
          ? { 'content-type': type }
          : { 'content-type': type, location })
        response.end(typeof body === 'string' ? body : JSON.stringify(body))
      }, (error: unknown) => {
        response.writeHead(500)
        response.end(String(error))
      })
  })
  const foreign: Server = createServer((request, response) => {
    foreignHits.push(`${request.method ?? ''} ${request.url ?? ''}`)
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end('{}')
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  await new Promise<void>((resolve) => { foreign.listen(0, '127.0.0.1', resolve) })
  const port = (server.address() as AddressInfo).port
  hosts.self = `http://127.0.0.1:${port}`
  hosts.foreign = `http://127.0.0.1:${(foreign.address() as AddressInfo).port}`
  let out = ''
  let err = ''
  const io: Io = {
    env: {
      LIBRECHAT_URL: `http://127.0.0.1:${port}/`,
      LIBRECHAT_EMAIL: 'a@b.c',
      LIBRECHAT_PASSWORD: 'secret12',
      ...env
    },
    cwd: root,
    home: root,
    stdout: (text) => { out += text },
    stderr: (text) => { err += text },
    fetch: async (input, init) => {
      const url = String(input)
      if (behavior.mcpFails === true && url.endsWith('/api/mcp/servers')) {
        return await Promise.reject(new TypeError('fetch failed'))
      }
      if (behavior.secondLoginFails === true && url.endsWith('/api/auth/login') &&
        calls.some((call) => call.path === '/api/auth/login')) {
        return await Promise.reject(new TypeError('fetch failed', { cause: refused }))
      }
      if (behavior.failOn !== undefined && url.includes(behavior.failOn)) {
        return await Promise.reject(new TypeError('fetch failed', { cause: refused }))
      }
      const response = await fetch(input, init)
      if (behavior.cutBodyOn === undefined || !url.includes(behavior.cutBodyOn)) {
        return response
      }
      // The server handled the request, but the connection broke while reading the reply.
      await response.body?.cancel()
      const body = new ReadableStream({
        start (controller) {
          controller.error(new TypeError('terminated', { cause: refused }))
        }
      })
      const location = response.headers.get('location')
      return new Response(body, {
        status: response.status,
        headers: location === null ? {} : { location }
      })
    }
  }
  try {
    const code = await main(args, io)
    const host = `127.0.0.1:${port}`
    return {
      code,
      out: out.replaceAll(host, 'host'),
      err: err.replaceAll(host, 'host'),
      calls,
      foreign: hosts.foreign,
      foreignHits
    }
  } finally {
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    await new Promise<void>((resolve) => { foreign.close(() => { resolve() }) })
  }
}
void test('import tags, checks, removes the tag and shares a conversation', async () => {
  const result = await run(['import', file, '--share'], {})
  assert.equal(result.err, '')
  assert.equal(result.code, 0)
  assert.equal(result.out,
    `${file}\n  conversation: http://host/c/chat-1\n  share: http://host/share/share-1\n`)
  assert.deepEqual(result.calls.map((call) => `${call.method} ${call.path}`), [
    'POST /api/auth/login', 'POST /api/convos/import', 'GET /api/convos',
    'GET /api/messages/chat-1', 'PUT /api/tags/convo/chat-1', 'POST /api/share/chat-1',
    'GET /api/share/share-1'
  ])
  assert.equal(result.calls[6].auth, undefined)
  assert.deepEqual(result.calls[0].body, { email: 'a@b.c', password: 'secret12' })
  const uploaded = result.calls[1].body as typeof original
  const marker = uploaded.options.tags[1]
  assert.match(marker, /^pi2lc-[0-9a-f]{24}$/)
  assert.deepEqual(uploaded.options.tags, ['keep', marker])
  assert.equal(result.calls[1].fileName, `${marker}.json`)
  assert.deepEqual(uploaded.messages, original.messages)
  assert.deepEqual(result.calls[4].body, { tags: ['keep'] })
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), original)
})
void test('a message count mismatch fails without a share link', async () => {
  const result = await run(['import', file, '--share'], { dropMessage: true })
  assert.equal(result.code, 1)
  assert.match(result.err, /has 1 messages instead of 2/)
  assert.equal(result.calls.some((call) => call.path.startsWith('/api/share/')), false)
  assert.equal(result.calls.some((call) => call.path === '/api/tags/convo/chat-1'), true)
})
void test('a kept tag and a private link only warn', async () => {
  const kept = await run(['import', file], { tagStatus: 403 })
  assert.equal(kept.code, 0)
  assert.match(kept.err,
    /warning: could not remove the import tag pi2lc-[0-9a-f]{24}: HTTP 403: no/)
  assert.equal(kept.out, `${file}\n  conversation: http://host/c/chat-1\n`)
  const hidden = await run(['import', file, '--share'], { privateShare: true })
  assert.equal(hidden.code, 0)
  assert.equal(hidden.err, `pi2lc: ${file}: warning: http://host/share/share-1 needs a ` +
    'LibreChat login: the server answers HTTP 401 without one\n')
  const broken = await run(['import', file, '--share'], { shareStatus: 500 })
  assert.equal(broken.code, 0)
  assert.equal(broken.err, `pi2lc: ${file}: warning: could not check whether ` +
    'http://host/share/share-1 is public: HTTP 500\n')
})
const redirect = (share: string): string => `${share} sends visitors without a ` +
  'LibreChat login to its login page: every tool call card requests /api/mcp/servers, ' +
  'which the server answers with HTTP 401 without one, and LibreChat 0.8.5 has no ' +
  'setting to allow it; the conversation itself is public at http://host/api/share/'
void test('tool call cards that send visitors to the login warn', async () => {
  const result = await run(['import', toolFile, '--share'], {})
  assert.equal(result.code, 0)
  assert.equal(result.err,
    `pi2lc: ${toolFile}: warning: ${redirect('http://host/share/share-1')}share-1\n`)
  assert.equal(result.out, `${toolFile}\n  conversation: http://host/c/chat-1\n` +
    '  share: http://host/share/share-1\n')
  const probe = result.calls.filter((call) => call.path === '/api/mcp/servers')
  assert.equal(probe.length, 1)
  assert.equal(probe[0].method, 'GET')
  assert.equal(probe[0].auth, undefined)
})
void test('no warning when the page does not need a login', async () => {
  for (const mcpStatus of [200, 404]) {
    const open = await run(['import', toolFile, '--share'], { mcpStatus })
    assert.equal(open.code, 0)
    assert.equal(open.err, '')
  }
  const plain = await run(['import', file, '--share'], { mcpStatus: 401 })
  assert.equal(plain.err, '')
  assert.equal(plain.calls.some((call) => call.path === '/api/mcp/servers'), false)
})
void test('a failed check of the page login says so', async () => {
  for (const mcpStatus of [403, 500]) {
    const result = await run(['import', toolFile, '--share'], { mcpStatus })
    assert.equal(result.code, 0)
    assert.equal(result.err, `pi2lc: ${toolFile}: warning: could not check whether ` +
      'http://host/share/share-1 opens without a login: /api/mcp/servers answers HTTP ' +
      `${mcpStatus}\n`)
  }
  const broken = await run(['import', toolFile, '--share'], { mcpFails: true })
  assert.equal(broken.code, 0)
  assert.equal(broken.err, `pi2lc: ${toolFile}: warning: could not check whether ` +
    'http://host/share/share-1 is public: fetch failed\n')
  for (const failOn of ['/api/share/share-1', '/api/mcp/servers']) {
    const refusedCheck = await run(['import', toolFile, '--share'], { failOn })
    assert.equal(refusedCheck.code, 0)
    assert.equal(refusedCheck.err, `pi2lc: ${toolFile}: warning: could not check ` +
      `whether http://host/share/share-1 is public: fetch failed: ${refused.message}\n`)
  }
})
void test('a private or unreadable link skips the page login check', async () => {
  const hidden = await run(['import', toolFile, '--share'], { privateShare: true })
  assert.equal(hidden.err, `pi2lc: ${toolFile}: warning: http://host/share/share-1 ` +
    'needs a LibreChat login: the server answers HTTP 401 without one\n')
  const broken = await run(['import', toolFile, '--share'], { shareStatus: 500 })
  assert.equal(broken.err, `pi2lc: ${toolFile}: warning: could not check whether ` +
    'http://host/share/share-1 is public: HTTP 500\n')
  for (const result of [hidden, broken]) {
    assert.equal(result.calls.some((call) => call.path === '/api/mcp/servers'), false)
  }
})
void test('a too large file names the import limit', async () => {
  const result = await run(['import', file], { importStatus: 413 })
  assert.equal(result.code, 1)
  assert.equal(result.err, `pi2lc: ${file}: import failed: HTTP 413: File exceeds the ` +
    'maximum allowed size; the server limits imports by ' +
    'CONVERSATION_IMPORT_MAX_FILE_SIZE_BYTES, 250 MiB by default\n')
})
void test('two-factor accounts and missing settings fail', async () => {
  const twoFactor = await run(['import', file], { twoFactor: true })
  assert.equal(twoFactor.code, 1)
  assert.match(twoFactor.err, /two-factor authentication/)
  const missing = await run(['import', file], {}, { LIBRECHAT_PASSWORD: '' })
  assert.equal(missing.code, 1)
  assert.match(missing.err, /set LIBRECHAT_PASSWORD/)
})
void test('a network error names its cause', async () => {
  const cause = new Error('connect ECONNREFUSED 127.0.0.1:1')
  for (const [error, shown] of [
    [new TypeError('fetch failed', { cause }), `pi2lc: fetch failed: ${cause.message}\n`],
    [new Error('boom'), 'pi2lc: boom\n']
  ] as const) {
    let err = ''
    const code = await main(['import', file], {
      env: {
        LIBRECHAT_URL: 'http://127.0.0.1:1',
        LIBRECHAT_EMAIL: 'a@b.c',
        LIBRECHAT_PASSWORD: 'x'
      },
      cwd: root,
      home: root,
      stdout: () => {},
      stderr: (text) => { err += text },
      fetch: async () => await Promise.reject(error)
    })
    assert.equal(code, 1)
    assert.equal(err, shown)
  }
})
const loginWarning = (share: string, path: string, status: number,
  location?: string): string => `${share} needs a LibreChat login: the server ` +
  `redirects ${path} without one with HTTP ${status}` +
  (location === undefined ? '' : ` to ${location}`)
void test('a redirect of an anonymous request means a login is needed', async () => {
  const share = 'http://host/share/share-1'
  const login = 'http://host/login'
  const cases: Array<[Behavior, string]> = [
    [{ shareRedirect: { status: 302, location: login } },
      loginWarning(share, '/api/share/share-1', 302, login)],
    [{ shareRedirect: { status: 307 } }, loginWarning(share, '/api/share/share-1', 307)],
    [{ mcpRedirect: { status: 302, location: '/login' } },
      loginWarning(share, '/api/mcp/servers', 302, '/login')],
    [{ mcpRedirect: { status: 301 } }, loginWarning(share, '/api/mcp/servers', 301)]
  ]
  for (const [behavior, warning] of cases) {
    const result = await run(['import', toolFile, '--share'], behavior)
    assert.equal(result.code, 0)
    assert.equal(result.err, `pi2lc: ${toolFile}: warning: ${warning}\n`)
    assert.equal(result.out, `${toolFile}\n  conversation: http://host/c/chat-1\n` +
      `  share: ${share}\n`)
  }
})
void test('a redirect of the share request ends the page check', async () => {
  const result = await run(['import', toolFile, '--share'],
    { shareRedirect: { status: 302, location: 'http://host/login' } })
  assert.equal(result.calls.some((call) => call.path === '/api/mcp/servers'), false)
  const shares = result.calls.filter((call) => call.path === '/api/share/share-1')
  assert.equal(shares.length, 1)
})
const TAG = 'pi2lc-[0-9a-f]{24}'
const lookup = '; the server accepted the file, look for a conversation with the ' +
  `tag ${TAG}\\n$`
void test('a failure while listing names the tag', async () => {
  const listed = await run(['import', file], { listStatus: 500 })
  assert.equal(listed.code, 1)
  assert.match(listed.err, new RegExp(
    `: could not list conversations: HTTP 500: broken${lookup}`))
  assert.ok(listed.err.startsWith(`pi2lc: ${file}: `))
  const refusedList = await run(['import', file], { failOn: '/api/convos?' })
  assert.equal(refusedList.code, 1)
  assert.match(refusedList.err, new RegExp(
    `: fetch failed: ${refusedLit}${lookup}`))
  for (const result of [listed, refusedList]) {
    assert.doesNotMatch(result.err, /probably|http:\/\/host\/c\//)
    assert.equal(result.calls.some((call) => call.path === '/api/messages/chat-1'),
      false)
  }
})
void test('no conversation with the tag says the import may be running', async () => {
  const result = await run(['import', file, '--share'], { noConversation: true })
  assert.equal(result.code, 1)
  assert.match(result.err, new RegExp(`^pi2lc: ${lit(file)}: the server accepted the ` +
    `file, but no conversation carries the tag ${TAG}: the import may still run or ` +
    'have failed, see the LibreChat log\\n$'))
  assert.doesNotMatch(result.err, /probably|imported|http:\/\/host\/c\//)
  assert.equal(result.calls.some((call) => call.path.startsWith('/api/share/')), false)
  assert.equal(result.calls.some((call) => call.path.startsWith('/api/tags/')), false)
})
void test('several conversations with the tag are named with the tag', async () => {
  const result = await run(['import', file, '--share'], { twoConversations: true })
  assert.equal(result.code, 1)
  assert.match(result.err, new RegExp(`^pi2lc: ${lit(file)}: 2 conversations carry the ` +
    `import tag ${TAG}, the server accepted the file but pi2lc cannot tell which one ` +
    'is its import\\n$'))
  assert.doesNotMatch(result.err, /probably|http:\/\/host\/c\//)
  assert.equal(result.calls.some((call) => call.path.startsWith('/api/share/')), false)
  assert.equal(result.calls.some((call) => call.path.startsWith('/api/tags/')), false)
})
void test('a failed check with the tag removed names the link only', async () => {
  const dropped = await run(['import', file, '--share'], { dropMessage: true })
  assert.equal(dropped.code, 1)
  assert.match(dropped.err, new RegExp(
    ': the conversation has 1 messages instead of 2; the conversation is ' +
    'http://host/c/chat-1\\n$'))
  assert.doesNotMatch(dropped.err, new RegExp(TAG))
  assert.equal(dropped.err.includes('warning'), false)
  const put = dropped.calls.find((call) => call.path === '/api/tags/convo/chat-1')
  assert.deepEqual(put?.body, { tags: ['keep'] })
  const refusedCount = await run(['import', file], { failOn: '/api/messages/' })
  assert.equal(refusedCount.code, 1)
  assert.match(refusedCount.err, new RegExp(
    `: fetch failed: ${refusedLit}; the conversation is http://host/c/chat-1\\n$`))
  assert.doesNotMatch(refusedCount.err, new RegExp(TAG))
  assert.equal(refusedCount.calls.some((call) => call.path.startsWith('/api/tags/')),
    true)
})
void test('a failed check with the tag left names the link and the tag', async () => {
  const left = `, it still carries the tag ${TAG}\\n$`
  const dropped = await run(['import', file, '--share'],
    { dropMessage: true, tagStatus: 403 })
  assert.equal(dropped.code, 1)
  assert.match(dropped.err, new RegExp(': the conversation has 1 messages instead of ' +
    `2; the conversation is http://host/c/chat-1${left}`))
  assert.match(dropped.err, /warning: could not remove the import tag/)
  const unreadable = await run(['import', file],
    { tagStatus: 500, failOn: '/api/messages/' })
  assert.equal(unreadable.code, 1)
  assert.match(unreadable.err, new RegExp(`: fetch failed: ${refusedLit}; the ` +
    `conversation is http://host/c/chat-1${left}`))
})
void test('an unknown outcome of the tag removal says it may remain', async () => {
  const maybe = `, it may still carry the tag ${TAG}\\n$`
  const warning = `warning: could not remove the import tag ${TAG}: %; the ` +
    'conversation may still carry it'
  for (const behavior of [{ failOn: '/api/tags/' }, { cutBodyOn: '/api/tags/' }]) {
    const cause = behavior.failOn === undefined
      ? `terminated: ${refusedLit}`
      : `fetch failed: ${refusedLit}`
    const failed = await run(['import', file], { ...behavior, dropMessage: true })
    assert.equal(failed.code, 1)
    assert.match(failed.err, new RegExp(': the conversation has 1 messages instead ' +
      `of 2; the conversation is http://host/c/chat-1${maybe}`))
    assert.match(failed.err, new RegExp(warning.replace('%', cause)))
    assert.doesNotMatch(failed.err, /still carries/)
    const passed = await run(['import', file, '--share'], behavior)
    assert.equal(passed.code, 0)
    const shown = warning.replace('%', cause)
    assert.match(passed.err, new RegExp(`^pi2lc: ${lit(file)}: ${shown}\\n$`))
    assert.equal(passed.out, `${file}\n  conversation: http://host/c/chat-1\n  share: ` +
      'http://host/share/share-1\n')
  }
})
void test('an HTTP error of the PUT or of its login means the tag stayed', async () => {
  const left = `, it still carries the tag ${TAG}\\n$`
  for (const secondLoginStatus of [429, 500]) {
    const behavior = { tagExpired: true, secondLoginStatus }
    const failed = await run(['import', file], { ...behavior, dropMessage: true })
    assert.equal(failed.code, 1)
    assert.match(failed.err, new RegExp(': the conversation has 1 messages instead of ' +
      `2; the conversation is http://host/c/chat-1${left}`))
    const tail = `: login failed: HTTP ${secondLoginStatus}: Too many attempts\\n`
    assert.match(failed.err, new RegExp(
      `warning: could not remove the import tag ${TAG}${tail}`))
    assert.doesNotMatch(failed.err, /may still carry/)
    const passed = await run(['import', file, '--share'], behavior)
    assert.equal(passed.code, 0)
    assert.match(passed.err, new RegExp(`^pi2lc: ${lit(file)}: warning: could not ` +
      `remove the import tag ${TAG}${tail}$`))
    assert.doesNotMatch(passed.err, /may still carry/)
  }
  const refusedPut = await run(['import', file], { tagExpired: true, dropMessage: true })
  assert.match(refusedPut.err, new RegExp(`${left}`))
  assert.match(refusedPut.err, new RegExp(`${TAG}: HTTP 401: Unauthorized`))
})
void test('a network failure of the login after the PUT 401 means the tag stayed',
  async () => {
    const left = `, it still carries the tag ${TAG}\\n$`
    const tail = `: fetch failed: ${refusedLit}\\n`
    const behavior = { tagExpired: true, secondLoginFails: true }
    const failed = await run(['import', file], { ...behavior, dropMessage: true })
    assert.equal(failed.code, 1)
    assert.match(failed.err, new RegExp(': the conversation has 1 messages instead of ' +
      `2; the conversation is http://host/c/chat-1${left}`))
    assert.match(failed.err, new RegExp(
      `warning: could not remove the import tag ${TAG}${tail}`))
    assert.doesNotMatch(failed.err, /may/)
    const passed = await run(['import', file, '--share'], behavior)
    assert.equal(passed.code, 0)
    assert.match(passed.err, new RegExp(`^pi2lc: ${lit(file)}: warning: could not ` +
      `remove the import tag ${TAG}${tail}$`))
    assert.doesNotMatch(passed.err, /may/)
  })
void test('a failure of the share request names the link without the tag', async () => {
  const refusedShare = await run(['import', file, '--share'],
    { failOn: '/api/share/chat-1' })
  assert.equal(refusedShare.code, 1)
  assert.ok(refusedShare.err.endsWith('imported as http://host/c/chat-1, but sharing ' +
    `failed: fetch failed: ${refused.message}\n`), refusedShare.err)
  assert.doesNotMatch(refusedShare.err, new RegExp(TAG))
})
const mayExist = '; the file may have reached the server, so a conversation may ' +
  `have been created: look for one with the tag ${TAG}\\n$`
void test('a network failure of the import request names the tag', async () => {
  const cases: Array<[Behavior, string]> = [
    [{ failOn: '/api/convos/import' }, `fetch failed: ${refused.message}`],
    [{ cutBodyOn: '/api/convos/import' }, `terminated: ${refused.message}`]
  ]
  for (const [behavior, cause] of cases) {
    const result = await run(['import', file], behavior)
    assert.equal(result.code, 1)
    assert.match(result.err, new RegExp(`^pi2lc: ${lit(file)}: ${lit(cause)}${mayExist}`))
    assert.doesNotMatch(result.err, /import failed|probably/)
    assert.equal(result.calls.some((call) => call.path === '/api/convos'), false)
  }
})
void test('an HTTP error of the import request does not mention a conversation',
  async () => {
    const rejected = await run(['import', file], { importStatus: 500 })
    assert.equal(rejected.code, 1)
    assert.equal(rejected.err, `pi2lc: ${file}: import failed: HTTP 500: File exceeds ` +
      'the maximum allowed size\n')
    assert.doesNotMatch(rejected.err, /probably|pi2lc-[0-9a-f]{24}/)
    assert.equal(rejected.calls.some((call) => call.path === '/api/convos'), false)
  })
const LOGIN = { path: '/api/auth/login', head: 'login failed: ' }
const UPLOAD = { path: '/api/convos/import', head: 'import failed: ' }
const LIST = { path: '/api/convos', head: 'could not list conversations: ' }
const COUNT = {
  path: '/api/messages/chat-1',
  head: 'could not read the messages of the conversation: '
}
const SHARE = { path: '/api/share/chat-1', head: ', but sharing failed: ' }
const TAGS = { path: '/api/tags/convo/chat-1', head: 'could not remove the import tag ' }
void test('a redirect of an authorized request is never followed', async () => {
  for (const status of [301, 302, 307, 308]) {
    for (const foreign of [true, false]) {
      for (const step of [LOGIN, UPLOAD, LIST, COUNT, SHARE, TAGS]) {
        const label = `${status} ${foreign ? 'foreign' : 'same'} ${step.path}`
        const result = await run(['import', file, '--share'],
          { redirect: { path: step.path, status, foreign } })
        const target = `${foreign ? result.foreign : 'http://host'}/moved${step.path}`
        assert.equal(result.foreignHits.length, 0, label)
        assert.equal(result.calls.some((call) => call.path.startsWith('/moved')), false,
          label)
        assert.ok(result.err.includes(step.head), `${label}: ${result.err}`)
        const text = `HTTP ${status}: the server redirects to ${target}`
        assert.ok(result.err.includes(text), `${label}: ${result.err}`)
        assert.ok(result.err.includes('set LIBRECHAT_URL to the final address'), label)
        assert.equal(result.code, step === TAGS ? 0 : 1, label)
        const logins = result.calls.filter((call) => call.path === LOGIN.path)
        assert.equal(logins.length, 1, label)
        const sent = result.calls.filter((call) => call.path === step.path)
        assert.equal(sent.length, 1, label)
      }
    }
  }
})
void test('a redirect with a body that breaks still names its Location', async () => {
  for (const status of [301, 302, 307, 308]) {
    for (const foreign of [true, false]) {
      for (const step of [LOGIN, UPLOAD, LIST, COUNT, SHARE, TAGS]) {
        const label = `${status} ${foreign ? 'foreign' : 'same'} ${step.path}`
        const result = await run(['import', file, '--share'], {
          redirect: { path: step.path, status, foreign },
          cutBodyOn: step === LIST ? '/api/convos?' : step.path
        })
        const target = `${foreign ? result.foreign : 'http://host'}/moved${step.path}`
        assert.equal(result.foreignHits.length, 0, label)
        assert.ok(result.err.includes(step.head), `${label}: ${result.err}`)
        const text = `HTTP ${status}: the server redirects to ${target}`
        assert.ok(result.err.includes(text), `${label}: ${result.err}`)
        assert.ok(result.err.includes('set LIBRECHAT_URL to the final address'), label)
        assert.doesNotMatch(result.err, /terminated|probably/, label)
        if (step === UPLOAD) {
          assert.doesNotMatch(result.err, /may have reached|pi2lc-[0-9a-f]{24}/, label)
        }
        assert.equal(result.code, step === TAGS ? 0 : 1, label)
        const sent = result.calls.filter((call) => call.path === step.path)
        assert.equal(sent.length, 1, label)
      }
    }
  }
})
void test('the password and the file go only to the address of the setting', async () => {
  const login = await run(['import', file], {
    redirect: { path: LOGIN.path, status: 307, foreign: true }
  })
  assert.equal(login.code, 1)
  assert.deepEqual(login.foreignHits, [])
  assert.equal(login.calls.length, 1)
  const upload = await run(['import', file], {
    redirect: { path: UPLOAD.path, status: 308, foreign: true }
  })
  assert.equal(upload.code, 1)
  assert.deepEqual(upload.foreignHits, [])
  assert.doesNotMatch(upload.err, /probably|pi2lc-[0-9a-f]{24}/)
  assert.equal(upload.calls.some((call) => call.path === '/api/convos'), false)
})
void test('a redirect without a Location says so', async () => {
  let err = ''
  const code = await main(['import', file], {
    env: {
      LIBRECHAT_URL: 'http://127.0.0.1:1',
      LIBRECHAT_EMAIL: 'a@b.c',
      LIBRECHAT_PASSWORD: 'x'
    },
    cwd: root,
    home: root,
    stdout: () => {},
    stderr: (text) => { err += text },
    fetch: async () => new Response('', { status: 302 })
  })
  assert.equal(code, 1)
  assert.equal(err, 'pi2lc: login failed: HTTP 302: the server redirects without a ' +
    'Location, and pi2lc follows no redirects, so set LIBRECHAT_URL to the final ' +
    'address\n')
})
const loginPage = '<html><body><form action="/login">Sign in</form></body></html>'
void test('a login page answered with HTTP 200 is no public share', async () => {
  const page = 'http://host/share/share-1'
  const none = `pi2lc: ${toolFile}: warning: could not check whether ${page} is ` +
    'public: /api/share/share-1 answers HTTP 200 with something else than the shared ' +
    'conversation, for example a login page\n'
  for (const shareBody of [loginPage, '{"title":"x"}', '[]']) {
    const result = await run(['import', toolFile, '--share'], { shareBody })
    assert.equal(result.code, 0)
    assert.equal(result.err, none)
    assert.equal(result.calls.some((call) => call.path === '/api/mcp/servers'), false)
    const plain = await run(['import', file, '--share'], { shareBody })
    assert.equal(plain.err, none.replace(toolFile, file))
  }
  const probe = await run(['import', toolFile, '--share'], { mcpBody: loginPage })
  assert.equal(probe.code, 0)
  assert.equal(probe.err, `pi2lc: ${toolFile}: warning: could not check whether ` +
    `${page} opens without a login: /api/mcp/servers answers HTTP 200 with something ` +
    'else than a JSON object of servers, for example a login page\n')
  const skipped = await run(['import', file, '--share'], { mcpBody: loginPage })
  assert.equal(skipped.err, '')
  assert.equal(skipped.calls.some((call) => call.path === '/api/mcp/servers'), false)
})
void test('a login page instead of the list of conversations is an unknown outcome',
  async () => {
    for (const listBody of [loginPage, '{"nextCursor":null}']) {
      const result = await run(['import', file, '--share'], { listBody })
      assert.equal(result.code, 1)
      assert.match(result.err, new RegExp(`^pi2lc: ${lit(file)}: could not list ` +
        'conversations: HTTP 200 without the JSON list of conversations; the server ' +
        `accepted the file, look for a conversation with the tag ${TAG}\\n$`))
      assert.doesNotMatch(result.err, /no conversation carries/)
      assert.equal(result.calls.some((call) => call.path.startsWith('/api/tags/')), false)
    }
  })
void test('a login page instead of the tag answer leaves the tag unknown', async () => {
  const warning = `warning: could not remove the import tag ${TAG}: HTTP 200 without ` +
    'the JSON list of tags; the conversation may still carry it'
  const passed = await run(['import', file, '--share'], { tagBody: loginPage })
  assert.equal(passed.code, 0)
  assert.match(passed.err, new RegExp(`^pi2lc: ${lit(file)}: ${warning}\\n$`))
  const failed = await run(['import', file], { tagBody: loginPage, dropMessage: true })
  assert.equal(failed.code, 1)
  assert.match(failed.err, new RegExp(warning))
  assert.match(failed.err, new RegExp(': the conversation has 1 messages instead of 2; ' +
    `the conversation is http://host/c/chat-1, it may still carry the tag ${TAG}\\n$`))
  assert.doesNotMatch(failed.err, /still carries/)
})
void test('a login page instead of the messages is no empty conversation', async () => {
  const result = await run(['import', file], { messagesBody: loginPage })
  assert.equal(result.code, 1)
  assert.match(result.err, /could not read the messages of the conversation: HTTP 200 /)
  assert.doesNotMatch(result.err, /has 0 messages/)
})
void test('the import limit hint stays when the body of the 413 breaks', async () => {
  const result = await run(['import', file],
    { importStatus: 413, cutBodyOn: '/api/convos/import' })
  assert.equal(result.code, 1)
  assert.equal(result.err, `pi2lc: ${file}: import failed: HTTP 413; the server limits ` +
    'imports by CONVERSATION_IMPORT_MAX_FILE_SIZE_BYTES, 250 MiB by default\n')
  assert.equal(result.calls.some((call) => call.path === '/api/convos'), false)
  const other = await run(['import', file],
    { importStatus: 500, cutBodyOn: '/api/convos/import' })
  assert.match(other.err, new RegExp(`${mayExist}`))
  assert.doesNotMatch(other.err, /CONVERSATION_IMPORT_MAX_FILE_SIZE_BYTES/)
})
void test('LIBRECHAT_URL without a scheme names the variable and its value', async () => {
  for (const value of ['chat.example.com', 'localhost:3080', 'ftp://chat.example.com',
    '']) {
    const result = await run(['import', file], {}, { LIBRECHAT_URL: value })
    assert.equal(result.code, 1, value)
    assert.equal(result.calls.length, 0, value)
    if (value === '') {
      assert.match(result.err, /set LIBRECHAT_URL to import/)
      continue
    }
    assert.equal(result.err, 'pi2lc: LIBRECHAT_URL must be an http or https address ' +
      'with a scheme, like https://chat.example.com, but it is ' +
      `${JSON.stringify(value)}\n`)
  }
})
void test('a redirect of an anonymous request with a broken body is kept', async () => {
  const probes = [
    { name: 'share', path: '/api/share/share-1', key: 'shareRedirect' },
    { name: 'mcp', path: '/api/mcp/servers', key: 'mcpRedirect' }
  ] as const
  for (const probe of probes) {
    for (const status of [302, 307]) {
      for (const location of ['http://host/login', undefined]) {
        const label = `${probe.name} ${status} ${String(location)}`
        const result = await run(['import', toolFile, '--share'], {
          [probe.key]: { status, location },
          cutBodyOn: probe.path
        })
        const warning = loginWarning('http://host/share/share-1', probe.path, status,
          location)
        assert.equal(result.err, `pi2lc: ${toolFile}: warning: ${warning}\n`, label)
        assert.equal(result.code, 0, label)
      }
    }
  }
})
