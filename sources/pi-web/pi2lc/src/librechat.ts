// spell:ignore convo convos
import { randomBytes } from 'node:crypto'
import { isRecord, type JsonObject } from './session.ts'
export interface Credentials {
  url: string
  email: string
  password: string
}
export type Fetch = typeof fetch
export interface ImportResult {
  conversationUrl: string
  shareUrl?: string
}
interface Anonymous {
  status: number
  location: string | undefined
  body: unknown
}
type TagState = 'removed' | 'kept' | 'unknown'
interface Reply {
  ok: boolean
  status: number
  body: unknown
  location: string | undefined
}
// fetch reports only "fetch failed" and keeps the reason, like a refused connection, in
// its cause.
export function describeError (error: unknown): string {
  const message = (error as Error).message
  const cause = (error as { cause?: unknown }).cause
  return cause instanceof Error ? `${message}: ${cause.message}` : message
}
// A failed login means the request was not sent or already got an HTTP answer, so it
// never leaves the outcome of the request unknown.
class LoginFailure extends Error {
  constructor (error: unknown) {
    super((error as Error).message, { cause: (error as { cause?: unknown }).cause })
  }
}
// After the accepted upload a conversation may exist, so a failure says how to find it
// instead of leaving a retry to make a duplicate unnoticed.
async function noting<T> (work: Promise<T>, note: string): Promise<T> {
  return await work.catch((error: unknown) => {
    throw new Error(`${describeError(error)}; ${note}`)
  })
}
export function readCredentials (env: Record<string, string | undefined>): Credentials {
  const names = ['LIBRECHAT_URL', 'LIBRECHAT_EMAIL', 'LIBRECHAT_PASSWORD']
  const missing = names.filter((name) => (env[name] ?? '') === '')
  if (missing.length > 0) {
    throw new Error(`set ${missing.join(', ')} to import into LibreChat`)
  }
  return {
    url: env.LIBRECHAT_URL ?? '',
    email: env.LIBRECHAT_EMAIL ?? '',
    password: env.LIBRECHAT_PASSWORD ?? ''
  }
}
async function readBody (response: Response): Promise<unknown> {
  const text = await response.text()
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}
// The status 413 and a redirect say enough even if the connection broke before the end
// of their body.
async function readReply (response: Response): Promise<Reply> {
  let body: unknown = ''
  try {
    body = await readBody(response)
  } catch (error) {
    if (response.status !== 413 && !isRedirect(response.status)) {
      throw error
    }
  }
  return {
    ok: response.ok,
    status: response.status,
    body,
    location: response.headers.get('location') ?? undefined
  }
}
// A redirect is never followed: it would send the password or the file to the address
// of the Location header, which may be another host.
function isRedirect (status: number): boolean {
  return status >= 300 && status <= 399
}
function describe (reply: Reply): string {
  if (isRedirect(reply.status)) {
    const target = reply.location === undefined
      ? 'without a Location'
      : `to ${reply.location}`
    return `HTTP ${reply.status}: the server redirects ${target}, and pi2lc follows no ` +
      'redirects, so set LIBRECHAT_URL to the final address'
  }
  const body = reply.body
  if (isRecord(body) && typeof body.message === 'string') {
    return `HTTP ${reply.status}: ${body.message}`
  }
  if (typeof body === 'string' && body.trim() !== '') {
    return `HTTP ${reply.status}: ${body.trim().slice(0, 300)}`
  }
  return `HTTP ${reply.status}`
}
function hasToolCalls (messages: unknown[]): boolean {
  return messages.some((message) => isRecord(message) &&
    Array.isArray(message.content) &&
    message.content.some((part) => isRecord(part) && part.type === 'tool_call'))
}
function baseUrl (value: string): string {
  let url: URL | undefined
  try {
    url = new URL(value)
  } catch {
    // The scheme is missing, for example chat.example.com.
  }
  if (url?.protocol !== 'http:' && url?.protocol !== 'https:') {
    throw new Error('LIBRECHAT_URL must be an http or https address with a scheme, ' +
      `like https://chat.example.com, but it is ${JSON.stringify(value)}`)
  }
  return url.href.replace(/\/+$/, '')
}
export class LibreChatClient {
  readonly base: string
  private readonly credentials: Credentials
  private readonly fetcher: Fetch
  private token: string | undefined

  constructor (credentials: Credentials, fetcher: Fetch = fetch) {
    this.credentials = credentials
    this.fetcher = fetcher
    this.base = baseUrl(credentials.url)
  }

  async login (): Promise<void> {
    const response = await this.fetcher(`${this.base}/api/auth/login`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: this.credentials.email,
        password: this.credentials.password
      })
    })
    const reply = await readReply(response)
    const body = reply.body
    if (!reply.ok) {
      throw new Error(`login failed: ${describe(reply)}`)
    }
    if (isRecord(body) && body.twoFAPending === true) {
      throw new Error('login failed: the account uses two-factor authentication, ' +
        'which pi2lc does not support')
    }
    if (!isRecord(body) || typeof body.token !== 'string' || body.token === '') {
      throw new Error('login failed: the response has no token')
    }
    this.token = body.token
  }

  private async send (method: string, path: string, body: RequestInit['body'],
    json: boolean): Promise<Response> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.token ?? ''}`
    }
    if (json) {
      headers['content-type'] = 'application/json'
    }
    return await this.fetcher(`${this.base}${path}`, {
      method, headers, body, redirect: 'manual'
    })
  }

  // The note is added to a failure of the exchange itself, not of a login: the server
  // may have handled a request whose connection broke.
  private async exchange (method: string, path: string, body: RequestInit['body'],
    json: boolean, note: string | undefined): Promise<Reply> {
    const work = (async (): Promise<Reply> => {
      return await readReply(await this.send(method, path, body, json))
    })()
    return note === undefined ? await work : await noting(work, note)
  }

  private async signIn (): Promise<void> {
    await this.login().catch((error: unknown) => {
      throw new LoginFailure(error)
    })
  }

  // The access token lives 15 minutes by default, so a long run logs in again once.
  private async request (method: string, path: string, body?: RequestInit['body'],
    json = false, note?: string): Promise<Reply> {
    if (this.token === undefined) {
      await this.signIn()
    }
    const reply = await this.exchange(method, path, body, json, note)
    if (reply.status !== 401) {
      return reply
    }
    await this.signIn()
    return await this.exchange(method, path, body, json, note)
  }

  // A network failure of the PUT or an answer that is not the JSON list of tags leaves
  // the outcome unknown: the server may have removed the tag. An HTTP error of the PUT or
  // of a login means it stayed.
  private async removeTag (id: string, tags: string[], marker: string,
    warn: (text: string) => void): Promise<TagState> {
    try {
      const reply = await this.request('PUT', `/api/tags/convo/${encodeURIComponent(id)}`,
        JSON.stringify({ tags }), true)
      if (reply.ok && Array.isArray(reply.body)) {
        return 'removed'
      }
      if (reply.ok) {
        warn(`could not remove the import tag ${marker}: HTTP ${reply.status} without ` +
          'the JSON list of tags; the conversation may still carry it')
        return 'unknown'
      }
      warn(`could not remove the import tag ${marker}: ${describe(reply)}`)
      return 'kept'
    } catch (error) {
      if (error instanceof LoginFailure) {
        warn(`could not remove the import tag ${marker}: ${describeError(error)}`)
        return 'kept'
      }
      warn(`could not remove the import tag ${marker}: ${describeError(error)}; ` +
        'the conversation may still carry it')
      return 'unknown'
    }
  }

  private async checkCount (id: string, expected: number): Promise<void> {
    const reply = await this.request('GET', `/api/messages/${encodeURIComponent(id)}`)
    if (!reply.ok) {
      throw new Error('could not read the messages of the conversation: ' +
        describe(reply))
    }
    if (!Array.isArray(reply.body)) {
      throw new Error('could not read the messages of the conversation: ' +
        `HTTP ${reply.status} without the JSON list of messages`)
    }
    const actual = reply.body.length
    if (actual !== expected) {
      throw new Error(`the conversation has ${actual} messages instead of ${expected}`)
    }
  }

  // A redirect is not followed: a proxy sending visitors to its login page would end in
  // a plain 200 there. The body of a 2xx answer is read, because a login page may be 200.
  private async anonymous (path: string): Promise<Anonymous> {
    const response = await this.fetcher(`${this.base}${path}`, { redirect: 'manual' })
    const location = response.headers.get('location') ?? undefined
    const status = response.status
    if (status < 200 || status > 299) {
      // A body that already broke must not hide the status and Location received.
      await response.body?.cancel().catch(() => undefined)
      return { status, location, body: undefined }
    }
    return { status, location, body: await readBody(response) }
  }

  private redirected (url: string, path: string, status: number,
    location: string | undefined): string {
    return `${url} needs a LibreChat login: the server redirects ${path} without one ` +
      `with HTTP ${status}${location === undefined ? '' : ` to ${location}`}`
  }

  // The page opens without a login only if the shared data and the /api/mcp/servers
  // request of every tool call card answer without one. A redirect means a login is
  // needed, and a body of another kind gives no verdict.
  private async checkPublic (shareId: string, url: string, withToolCalls: boolean,
    warn: (text: string) => void): Promise<void> {
    const api = `/api/share/${encodeURIComponent(shareId)}`
    try {
      const { status, location, body } = await this.anonymous(api)
      if (isRedirect(status)) {
        warn(this.redirected(url, api, status, location))
        return
      }
      if (status === 401 || status === 403) {
        warn(`${url} needs a LibreChat login: the server answers HTTP ` +
          `${status} without one`)
        return
      }
      if (status < 200 || status > 299) {
        warn(`could not check whether ${url} is public: HTTP ${status}`)
        return
      }
      if (!isRecord(body) || !Array.isArray(body.messages)) {
        warn(`could not check whether ${url} is public: ${api} answers HTTP ${status} ` +
          'with something else than the shared conversation, for example a login page')
        return
      }
      if (!withToolCalls) {
        return
      }
      const probe = await this.anonymous('/api/mcp/servers')
      const servers = probe.status
      if (isRedirect(servers)) {
        warn(this.redirected(url, '/api/mcp/servers', servers, probe.location))
      } else if (servers === 401) {
        warn(`${url} sends visitors without a LibreChat login to its login page: ` +
          'every tool call card requests /api/mcp/servers, which the server answers ' +
          'with HTTP 401 without one, and LibreChat 0.8.5 has no setting to allow it; ' +
          `the conversation itself is public at ${this.base}${api}`)
      } else if (servers !== 404 && (servers < 200 || servers > 299)) {
        warn(`could not check whether ${url} opens without a login: ` +
          `/api/mcp/servers answers HTTP ${servers}`)
      } else if (servers !== 404 && !isRecord(probe.body)) {
        warn(`could not check whether ${url} opens without a login: ` +
          `/api/mcp/servers answers HTTP ${servers} with something else than a JSON ` +
          'object of servers, for example a login page')
      }
    } catch (error) {
      warn(`could not check whether ${url} is public: ${describeError(error)}`)
    }
  }

  private async find (marker: string): Promise<string> {
    const query = `/api/convos?tags=${encodeURIComponent(marker)}`
    const accepted = 'the server accepted the file'
    const found = await noting(this.request('GET', query), `${accepted}, look for a ` +
      `conversation with the tag ${marker}`)
    if (!found.ok) {
      throw new Error(`could not list conversations: ${describe(found)}; ${accepted}, ` +
        `look for a conversation with the tag ${marker}`)
    }
    if (!isRecord(found.body) || !Array.isArray(found.body.conversations)) {
      throw new Error(`could not list conversations: HTTP ${found.status} without the ` +
        `JSON list of conversations; ${accepted}, look for a conversation with the ` +
        `tag ${marker}`)
    }
    const conversations: unknown[] = found.body.conversations
    if (conversations.length === 0) {
      throw new Error(`${accepted}, but no conversation carries the tag ${marker}: ` +
        'the import may still run or have failed, see the LibreChat log')
    }
    if (conversations.length > 1) {
      throw new Error(`${conversations.length} conversations carry the import tag ` +
        `${marker}, ${accepted} but pi2lc cannot tell which one is its import`)
    }
    const conversation: unknown = conversations[0]
    const id = isRecord(conversation) ? conversation.conversationId : undefined
    if (typeof id !== 'string' || id === '') {
      throw new Error(`the conversation with the tag ${marker} has no id`)
    }
    return id
  }

  // The tag is removed even when the count is wrong, so the error names the tag only if
  // it stayed on the conversation or may have stayed after a network failure.
  private async verify (id: string, expected: number, tags: string[], marker: string,
    warn: (text: string) => void): Promise<void> {
    let failure: unknown
    try {
      await this.checkCount(id, expected)
    } catch (error) {
      failure = error
    }
    const state = await this.removeTag(id, tags, marker, warn)
    if (failure !== undefined) {
      const verb = state === 'kept' ? 'it still carries' : 'it may still carry'
      const tail = state === 'removed' ? '' : `, ${verb} the tag ${marker}`
      throw new Error(`${describeError(failure)}; the conversation is ${this.base}/c/` +
        `${id}${tail}`)
    }
  }

  async importFile (document: JsonObject, share: boolean,
    warn: (text: string) => void): Promise<ImportResult> {
    const messages = document.messages
    if (typeof document.conversationId !== 'string' || !Array.isArray(messages)) {
      throw new Error('not a LibreChat conversation file: no conversationId or messages')
    }
    const options = isRecord(document.options) ? document.options : {}
    const tags = Array.isArray(options.tags)
      ? options.tags.filter((tag): tag is string => typeof tag === 'string')
      : []
    // The import reply has no conversation id, so a one-off tag finds the conversation.
    const marker = `pi2lc-${randomBytes(12).toString('hex')}`
    const payload = { ...document, options: { ...options, tags: [...tags, marker] } }
    const form = new FormData()
    form.append('file', new Blob([JSON.stringify(payload)], { type: 'application/json' }),
      `${marker}.json`)
    const imported = await this.request('POST', '/api/convos/import', form, false,
      'the file may have reached the server, so a conversation may have been created: ' +
      `look for one with the tag ${marker}`)
    if (imported.status === 413) {
      throw new Error(`import failed: ${describe(imported)}; the server limits imports ` +
        'by CONVERSATION_IMPORT_MAX_FILE_SIZE_BYTES, 250 MiB by default')
    }
    if (!imported.ok) {
      throw new Error(`import failed: ${describe(imported)}`)
    }
    const id = await this.find(marker)
    const conversationUrl = `${this.base}/c/${id}`
    await this.verify(id, messages.length, tags, marker, warn)
    if (!share) {
      return { conversationUrl }
    }
    const shared = await this.request('POST', `/api/share/${encodeURIComponent(id)}`,
      JSON.stringify({}), true).catch((error: unknown) => {
      throw new Error(`imported as ${conversationUrl}, but sharing failed: ` +
        describeError(error))
    })
    const shareId = isRecord(shared.body) ? shared.body.shareId : undefined
    if (!shared.ok || typeof shareId !== 'string' || shareId === '') {
      throw new Error(`imported as ${conversationUrl}, but sharing failed: ` +
        describe(shared))
    }
    const shareUrl = `${this.base}/share/${shareId}`
    await this.checkPublic(shareId, shareUrl, hasToolCalls(messages), warn)
    return { conversationUrl, shareUrl }
  }
}
