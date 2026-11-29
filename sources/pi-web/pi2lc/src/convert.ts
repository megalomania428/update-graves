import { basename } from 'node:path'
import type { SessionMessageEntry } from '@earendil-works/pi-coding-agent'
import type { EModelEndpoint } from 'librechat-data-provider'
import { bsonSize } from './bson.ts'
import {
  EXTRAS_HEADER, formatArgs, imagePart, jsonCard, plainOutput, summaryPart, textPart,
  TOOL_ERROR_PREFIX, toolCallPart, type Part, type ToolCallPart
} from './parts.ts'
import { isRecord, type JsonObject, type PiSession, type RawEntry } from './session.ts'
import { version } from './version.ts'
type AgentMessage = SessionMessageEntry['message']
type Role = AgentMessage['role']
type Endpoint = `${EModelEndpoint.agents}`
export interface LibreChatMessage {
  messageId: string
  parentMessageId: string
  conversationId: string
  createdAt: string
  isCreatedByUser: boolean
  sender: string
  endpoint: Endpoint
  model?: string
  text: string
  content: Part[]
  metadata: { pi2lc: { entryIds: string[] } }
}
export interface LibreChatFile {
  conversationId: string
  title: string
  endpoint: Endpoint
  recursive: false
  options: { endpoint: Endpoint, model?: string, tags?: string[] }
  messages: LibreChatMessage[]
}
// LibreChat stores a message as one MongoDB document of at most 16 MiB, so a long turn
// continues in the next message and a message still larger fails the conversion.
export interface Limits {
  splitBytes: number
  maxMessageBytes: number
}
export const LIMITS: Limits = {
  splitBytes: 8 * 1024 * 1024,
  maxMessageBytes: 15 * 1024 * 1024
}
export const NO_PARENT = '00000000-0000-0000-0000-000000000000'
export const ROOT_MESSAGE_ID = 'pi2lc-session'
const ENDPOINT: Endpoint = 'agents'
const SHOWN = '[shown above]'
// Names that LibreChat draws with dedicated components instead of the generic tool card.
const RESERVED_TOOLS = new Set(['execute_code', 'run_tools_with_code', 'image_gen_oai',
  'image_edit_oai', 'gemini_image_gen', 'web_search', 'file_search', 'retrieval'])
interface Call {
  name: string
  args: string
  // No call of the result is on its branch and the session has no single one: 'branch'
  // if it has several of its id, 'session' if none.
  missing?: 'branch' | 'session'
}
function str (value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}
function list (value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}
function isRole (message: JsonObject, role: Role): boolean {
  return message.role === role
}
export function toolName (name: string): string {
  if (name === '') {
    return '(no name)'
  }
  const safe = name.replaceAll('_mcp_', '_mcp-').replaceAll('_action_', '_action-')
  const reserved = RESERVED_TOOLS.has(safe) || safe.startsWith('lc_transfer_to_')
  return reserved ? `pi-${safe}` : safe
}
function cardName (type: string): string {
  return toolName(`pi_${type.replace(/[^A-Za-z0-9]+/g, '_')}`)
}
function isoTime (value: unknown): string | undefined {
  const date = new Date(typeof value === 'string' ? value : Number.NaN)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}
function pad (value: number): string {
  return String(value).padStart(2, '0')
}
export function localTime (date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}
function count (value: unknown): string {
  return typeof value === 'number' ? String(value) : '?'
}
function usageText (usage: JsonObject): string {
  let tokens = `tokens in ${count(usage.input)} out ${count(usage.output)}` +
    ` cache read ${count(usage.cacheRead)} write ${count(usage.cacheWrite)}`
  if (usage.cacheWrite1h !== undefined) {
    tokens += ` write 1h ${count(usage.cacheWrite1h)}`
  }
  if (usage.reasoning !== undefined) {
    tokens += ` reasoning ${count(usage.reasoning)}`
  }
  return `${tokens} total ${count(usage.totalTokens)}`
}
function metaLine (message: JsonObject): string {
  const items = [[str(message.provider), str(message.model)]
    .filter((item) => item !== undefined).join('/')]
  const responseModel = str(message.responseModel)
  if (responseModel !== undefined && responseModel !== str(message.model)) {
    items.push(`response model ${responseModel}`)
  }
  const raw = message.rawStopReason === undefined
    ? ''
    : ` (${String(message.rawStopReason)})`
  items.push(`stop ${String(message.stopReason)}${raw}`)
  if (message.providerThinkingLevel !== undefined) {
    items.push(`thinking ${String(message.providerThinkingLevel)}`)
  }
  const usage = message.usage
  if (isRecord(usage)) {
    items.push(usageText(usage))
    if (isRecord(usage.cost)) {
      items.push(`cost $${count(usage.cost.total)}`)
    }
  }
  for (const key of ['endTurn', 'deferred']) {
    if (message[key] !== undefined) {
      items.push(`${key} ${String(message[key])}`)
    }
  }
  return '`' + items.join(' · ').replaceAll('`', "'") + '`'
}
function detailLines (details: unknown): string[] {
  if (!isRecord(details) || Object.keys(details).length === 0) {
    return [`details: ${JSON.stringify(details, null, 2)}`]
  }
  return Object.entries(details).map(([key, value]) => {
    if (typeof value === 'string') {
      return value.includes('\n')
        ? `details.${key}:\n${value}`
        : `details.${key}: ${value}`
    }
    return `details.${key}: ${JSON.stringify(value, null, 2)}`
  })
}
function toolResultExtras (message: JsonObject, others: unknown[],
  missing: Call['missing']): string {
  const lines: string[] = []
  if (missing === 'branch') {
    lines.push('the call is not on this branch, so its arguments are unknown')
  } else if (missing === 'session') {
    lines.push('the call is not in the session, so its arguments are unknown')
  }
  if (message.isError === true) {
    lines.push('isError: true')
  }
  for (const key of ['usage', 'addedToolNames']) {
    if (message[key] !== undefined) {
      lines.push(`${key}: ${JSON.stringify(message[key])}`)
    }
  }
  if (message.details !== undefined) {
    lines.push(...detailLines(message.details))
  }
  for (const block of others) {
    lines.push(`block: ${JSON.stringify(block)}`)
  }
  return lines.length === 0 ? '' : [EXTRAS_HEADER, ...lines].join('\n')
}
// The field every rendered block type shows as a part.
const BLOCK_FIELDS = new Map([
  ['text', 'text'], ['thinking', 'thinking'], ['image', 'data'], ['toolCall', 'arguments']
])
function lightBlock (block: unknown): unknown {
  if (!isRecord(block) || typeof block.type !== 'string') {
    return block
  }
  const field = BLOCK_FIELDS.get(block.type)
  if (field === undefined || !(field in block)) {
    return block
  }
  // The arguments of any type are shown as a JSON string.
  return { ...block, [field]: field === 'arguments' ? SHOWN : shownValue(block[field]) }
}
// Only a non-empty string is shown by the rendering, so any other value stays as it is.
// LibreChat trims what it shows, so the marker keeps the whitespace at both ends.
function shownValue (value: unknown): unknown {
  if (typeof value !== 'string' || value === '') {
    return value
  }
  const start = value.length - value.trimStart().length
  return value.trim() === ''
    ? SHOWN + value
    : value.slice(0, start) + SHOWN + value.slice(value.trimEnd().length)
}
// Replaces exactly the fields that the rendering showed, so every other field stays.
function lightOf (source: JsonObject, shown: string[]): JsonObject {
  const light: JsonObject = { ...source }
  for (const key of shown) {
    if (!(key in light)) {
      continue
    }
    if (key === 'content' && Array.isArray(light.content)) {
      light.content = light.content.map(lightBlock)
    } else if (key === 'details') {
      light.details = SHOWN
    } else {
      light[key] = shownValue(light[key])
    }
  }
  return light
}
function shownEntry (entry: RawEntry): JsonObject {
  return {
    type: entry.type,
    id: entry.id,
    parentId: entry.parentId,
    timestamp: entry.timestamp,
    rest: SHOWN
  }
}
function isUserEntry (entry: RawEntry | undefined): boolean {
  return entry?.type === 'message' && isRecord(entry.message) &&
    entry.message.role === 'user'
}
function answerKey (entryId: string, callId: string): string {
  return `${entryId}\0${callId}`
}
// The calls that have a result below them: the key of the entry and the id of the call.
// A result belongs to the nearest call with its id among its ancestors.
function resultIds (entries: RawEntry[]): Set<string> {
  const byId = new Map(entries.map((entry) => [entry.id, entry]))
  const callIds = new Map<string, Set<string>>()
  for (const entry of entries) {
    const blocks = callBlocks(entry)
    if (blocks.length > 0) {
      callIds.set(entry.id, new Set(blocks.map((block) => block.id as string)))
    }
  }
  const keys = new Set<string>()
  for (const entry of entries) {
    const message = entry.message
    if (entry.type !== 'message' || !isRecord(message) ||
      message.role !== 'toolResult' || typeof message.toolCallId !== 'string') {
      continue
    }
    const seen = new Set<string>()
    let current = entry.parentId === null ? undefined : byId.get(entry.parentId)
    while (current !== undefined && !seen.has(current.id)) {
      seen.add(current.id)
      if (callIds.get(current.id)?.has(message.toolCallId) === true) {
        keys.add(answerKey(current.id, message.toolCallId))
        break
      }
      current = current.parentId === null ? undefined : byId.get(current.parentId)
    }
  }
  return keys
}
function callOf (block: JsonObject): Call {
  return { name: toolName(str(block.name) ?? ''), args: formatArgs(block.arguments) }
}
function callBlocks (entry: RawEntry): JsonObject[] {
  const message = entry.message
  if (entry.type !== 'message' || !isRecord(message) || message.role !== 'assistant') {
    return []
  }
  return list(message.content).filter((block): block is JsonObject =>
    isRecord(block) && block.type === 'toolCall' && typeof block.id === 'string')
}
// Every tool call of the session by id: the fallback for a result with no call among
// its ancestors, which is safe only for an id that the session uses once.
function toolCalls (entries: RawEntry[]): Map<string, Call[]> {
  const calls = new Map<string, Call[]>()
  for (const entry of entries) {
    for (const block of callBlocks(entry)) {
      const id = block.id as string
      calls.set(id, [...calls.get(id) ?? [], callOf(block)])
    }
  }
  return calls
}
interface BuilderOptions {
  id: string
  parentMessageId: string
  conversationId: string
  createdAt: string
  user: boolean
  labels: Map<string, string>
  findCall: (entry: RawEntry, id: string) => Call | undefined
  results: Set<string>
}
class MessageBuilder {
  readonly message: LibreChatMessage
  size = 0
  private readonly labels: Map<string, string>
  private readonly findCall: BuilderOptions['findCall']
  private readonly results: Set<string>
  private readonly pending = new Map<string, { part: ToolCallPart, entryId: string }>()
  private readonly light: JsonObject[] = []
  private counter = 0
  private entryId = ''

  constructor (options: BuilderOptions) {
    this.labels = options.labels
    this.findCall = options.findCall
    this.results = options.results
    this.message = {
      messageId: options.id,
      parentMessageId: options.parentMessageId,
      conversationId: options.conversationId,
      createdAt: options.createdAt,
      isCreatedByUser: options.user,
      sender: options.user ? 'User' : 'pi',
      endpoint: ENDPOINT,
      text: '',
      content: [],
      metadata: { pi2lc: { entryIds: [] } }
    }
  }

  private nextId (): string {
    this.counter += 1
    return `${this.message.messageId}-${this.counter}`
  }

  private push (part: Part): void {
    this.message.content.push(part)
  }

  private card (name: string, value: unknown): void {
    this.push(jsonCard(this.nextId(), name, value))
  }

  addSession (session: PiSession): void {
    this.card('pi_session', {
      pi2lc: { version, source: basename(session.file) },
      header: session.header ?? null
    })
  }

  add (entry: RawEntry): void {
    this.message.metadata.pi2lc.entryIds.push(entry.id)
    this.entryId = entry.id
    const label = this.labels.get(entry.id)
    if (label !== undefined) {
      this.push(textPart(`🏷️ ${label}`))
    }
    this.light.push(this.render(entry))
  }

  private render (entry: RawEntry): JsonObject {
    if (entry.type === 'message' && isRecord(entry.message)) {
      return { ...entry, message: this.renderMessage(entry, entry.message) }
    }
    if (entry.type === 'compaction' || entry.type === 'branch_summary') {
      this.renderSummary(entry, cardName(entry.type))
    } else if (entry.type === 'custom_message') {
      return lightOf(entry, this.renderCustom(entry))
    } else {
      this.card(cardName(entry.type), entry)
    }
    return shownEntry(entry)
  }

  // Renders the message and returns its light form for the entry list.
  private renderMessage (entry: RawEntry, message: JsonObject): unknown {
    if (isRole(message, 'user')) {
      this.renderContent(message.content)
      return lightOf(message, ['content'])
    }
    if (isRole(message, 'assistant')) {
      this.renderAssistant(message)
      return lightOf(message, Array.isArray(message.content) ? ['content'] : [])
    }
    if (isRole(message, 'toolResult')) {
      return lightOf(message, this.renderToolResult(entry, message))
    }
    if (isRole(message, 'bashExecution')) {
      this.renderBash(message)
      return lightOf(message, ['command', 'output'])
    }
    if (isRole(message, 'custom')) {
      return lightOf(message, this.renderCustom(message))
    }
    if (isRole(message, 'branchSummary') || isRole(message, 'compactionSummary')) {
      this.renderSummary(message, cardName(String(message.role)))
      return lightOf(message, ['summary'])
    }
    this.card(cardName(`message_${String(message.role)}`), entry)
    return SHOWN
  }

  private renderImage (block: JsonObject): Part {
    return imagePart(this.nextId(), str(block.mimeType) ?? '', str(block.data) ?? '')
  }

  private renderContent (content: unknown): void {
    if (typeof content === 'string') {
      this.push(textPart(content))
      return
    }
    for (const block of list(content)) {
      if (isRecord(block) && block.type === 'text') {
        this.push(textPart(str(block.text) ?? ''))
      } else if (isRecord(block) && block.type === 'image') {
        this.push(this.renderImage(block))
      } else {
        this.card('pi_block', block)
      }
    }
  }

  private renderBlock (block: JsonObject): void {
    if (block.type === 'text') {
      const text = str(block.text) ?? ''
      if (text !== '') {
        this.push(textPart(text))
      }
    } else if (block.type === 'thinking') {
      const thinking = str(block.thinking) ?? ''
      if (thinking !== '' || block.redacted === true) {
        const think = thinking !== '' ? thinking : '[redacted thinking]'
        this.push({ type: 'think', think })
      }
    } else if (block.type === 'toolCall') {
      const id = str(block.id) ?? this.nextId()
      const name = toolName(str(block.name) ?? '')
      const part = toolCallPart(id, name, formatArgs(block.arguments), '')
      this.pending.set(id, { part, entryId: this.entryId })
      this.push(part)
    } else if (block.type === 'image') {
      this.push(this.renderImage(block))
    } else {
      this.card('pi_block', block)
    }
  }

  private renderAssistant (message: JsonObject): void {
    const model = str(message.model)
    if (this.message.model === undefined && model !== undefined) {
      this.message.model = model
      this.message.sender = model
    }
    for (const block of list(message.content)) {
      if (isRecord(block)) {
        this.renderBlock(block)
      } else {
        this.card('pi_block', block)
      }
    }
    this.push(textPart(metaLine(message)))
    const error = str(message.errorMessage)
    if (error !== undefined && error !== '') {
      this.push({ type: 'error', error })
    }
  }

  // Returns the fields it showed; details that end the output with whitespace LibreChat
  // trims stay whole in the entry list.
  private renderToolResult (entry: RawEntry, message: JsonObject): string[] {
    const callId = str(message.toolCallId) ?? ''
    const texts: string[] = []
    const images: JsonObject[] = []
    const others: unknown[] = []
    if (typeof message.content === 'string') {
      texts.push(message.content)
    }
    for (const block of list(message.content)) {
      if (isRecord(block) && block.type === 'text') {
        texts.push(str(block.text) ?? '')
      } else if (isRecord(block) && block.type === 'image') {
        images.push(block)
      } else {
        others.push(block)
      }
    }
    const waiting = this.pending.get(callId)
    const call = waiting === undefined ? this.findCall(entry, callId) : undefined
    let output = texts.join('\n')
    const extras = toolResultExtras(message, others, call?.missing)
    if (extras !== '') {
      output = output === '' ? extras : `${output}\n\n${extras}`
    }
    output = plainOutput(output, message.isError === true)
    if (message.isError === true) {
      output = TOOL_ERROR_PREFIX + output
    }
    let part = waiting?.part
    if (part === undefined) {
      const name = toolName(str(message.toolName) ?? call?.name ?? '')
      part = toolCallPart(callId !== '' ? callId : this.nextId(), name, call?.args ?? '',
        output)
      this.push(part)
    } else {
      this.pending.delete(callId)
      part.tool_call.output = output
    }
    let at = this.message.content.indexOf(part) + 1
    for (const image of images) {
      this.message.content.splice(at, 0, this.renderImage(image))
      at += 1
    }
    const tailCut = extras !== '' && output !== output.trimEnd()
    return tailCut ? ['content'] : ['content', 'details']
  }

  private renderBash (message: JsonObject): void {
    const lines = [EXTRAS_HEADER]
    const keys = ['exitCode', 'cancelled', 'truncated', 'fullOutputPath',
      'excludeFromContext']
    for (const key of keys) {
      if (key in message) {
        lines.push(`${key}: ${JSON.stringify(message[key]) ?? 'undefined'}`)
      }
    }
    const output = str(message.output) ?? ''
    const text = plainOutput(
      output === '' ? lines.join('\n') : `${output}\n\n${lines.join('\n')}`, false)
    const args = formatArgs(str(message.command) ?? '')
    this.push(toolCallPart(this.nextId(), 'bash_execution', args, text))
  }

  // Returns the fields it showed: the type and the display flag stay in the entry list.
  private renderCustom (source: JsonObject): string[] {
    const type = (str(source.customType) ?? '?').replaceAll('`', "'")
    const display = String(source.display)
    this.push(textPart(`**custom message** \`${type}\` · display: ${display}`))
    this.renderContent(source.content)
    if (source.details === undefined) {
      return ['content']
    }
    this.card('pi_custom_message_details', source.details)
    return ['content', 'details']
  }

  private renderSummary (source: JsonObject, name: string): void {
    this.push(summaryPart(str(source.summary) ?? ''))
    const rest: JsonObject = { ...source }
    if (typeof source.summary === 'string') {
      delete rest.summary
    }
    this.card(name, rest)
  }

  // The BSON bytes the message takes so far: its parts, their text again in the text
  // field and the indented JSON of the entry list, which the pi_entries card holds as a
  // string, with room for the card itself.
  weight (): number {
    let texts = 0
    for (const part of this.message.content) {
      texts += part.type === 'text' ? Buffer.byteLength(part.text) : 0
    }
    const entries = JSON.stringify({ entries: this.light }, null, 2)
    return bsonSize(this.message.content) + texts + Buffer.byteLength(entries) + 512
  }

  finish (): LibreChatMessage {
    for (const [id, { part, entryId }] of this.pending) {
      if (part.tool_call.output === '' && this.results.has(answerKey(entryId, id))) {
        part.tool_call.output = `${EXTRAS_HEADER}\nthe result is in a later message`
      }
    }
    if (this.light.length > 0) {
      this.card('pi_entries', { entries: this.light })
    }
    this.message.text = this.message.content
      .map((part) => part.type === 'text' ? part.text : undefined)
      .filter((text) => text !== undefined)
      .join('\n\n')
    return this.message
  }
}
interface Node {
  entry: RawEntry | undefined
  children: Node[]
}
function buildTree (entries: RawEntry[]): Node {
  const root: Node = { entry: undefined, children: [] }
  const nodes = new Map<string, Node>()
  for (const entry of entries) {
    nodes.set(entry.id, { entry, children: [] })
  }
  for (const [id, node] of nodes) {
    const parentId = node.entry?.parentId ?? null
    const parent = parentId === null || parentId === id ? undefined : nodes.get(parentId)
    if (parentId !== id) {
      (parent ?? root).children.push(node)
    }
  }
  return root
}
function finalLabels (entries: RawEntry[]): Map<string, string> {
  const labels = new Map<string, string>()
  for (const entry of entries) {
    const target = str(entry.targetId)
    if (entry.type !== 'label' || target === undefined) {
      continue
    }
    const label = str(entry.label) ?? ''
    if (label !== '') {
      labels.set(target, label)
    } else {
      labels.delete(target)
    }
  }
  return labels
}
export function sessionTitle (session: PiSession): string {
  let name: string | undefined
  for (const entry of session.entries) {
    if (entry.type === 'session_info') {
      const value = (str(entry.name) ?? '').trim()
      name = value === '' ? undefined : value
    }
  }
  if (name !== undefined) {
    return name
  }
  const created = new Date(
    session.header?.timestamp ?? session.entries[0]?.timestamp ?? '')
  return Number.isNaN(created.getTime()) ? 'pi session' : localTime(created)
}
interface Pending {
  node: Node
  parentMessageId: string
  parentCreatedAt: string
}
class Converter {
  readonly messages: LibreChatMessage[] = []
  readonly visited = new Set<string>()
  private readonly session: PiSession
  private readonly limits: Limits
  private readonly conversationId: string
  private readonly labels: Map<string, string>
  private readonly calls: Map<string, Call[]>
  private readonly byId: Map<string, RawEntry>
  private readonly results: Set<string>

  constructor (session: PiSession, limits: Limits) {
    this.session = session
    this.limits = limits
    this.conversationId = str(session.header?.id) ?? basename(session.file, '.jsonl')
    this.labels = finalLabels(session.entries)
    this.calls = toolCalls(session.entries)
    this.byId = new Map(session.entries.map((entry) => [entry.id, entry]))
    this.results = resultIds(session.entries)
  }

  // Ids may repeat in other branches, so the nearest call among the ancestors wins; the
  // whole session answers only for an id used once, else another branch's arguments leak.
  private callFor (entry: RawEntry, id: string): Call | undefined {
    const seen = new Set<string>()
    let current = entry.parentId === null ? undefined : this.byId.get(entry.parentId)
    while (current !== undefined && !seen.has(current.id)) {
      seen.add(current.id)
      const block = callBlocks(current).find((item) => item.id === id)
      if (block !== undefined) {
        return callOf(block)
      }
      current = current.parentId === null ? undefined : this.byId.get(current.parentId)
    }
    const calls = this.calls.get(id) ?? []
    if (calls.length === 0) {
      return { name: '', args: '', missing: 'session' }
    }
    return calls.length === 1 ? calls[0] : { name: '', args: '', missing: 'branch' }
  }

  private builder (id: string, parent: string, createdAt: string,
    user: boolean): MessageBuilder {
    return new MessageBuilder({
      id,
      parentMessageId: parent,
      conversationId: this.conversationId,
      createdAt,
      user,
      labels: this.labels,
      findCall: (entry, id) => this.callFor(entry, id),
      results: this.results
    })
  }

  // How many bytes the entry adds to a message, measured on a scratch rendering.
  private weightOf (entry: RawEntry): number {
    const scratch = this.builder('pi2lc-weight', NO_PARENT, '', false)
    scratch.add(entry)
    return scratch.weight()
  }

  private finish (builder: MessageBuilder): LibreChatMessage {
    const message = builder.finish()
    const bytes = bsonSize(message)
    if (bytes > this.limits.maxMessageBytes) {
      const first = message.metadata.pi2lc.entryIds[0] ?? ''
      const line = this.session.lines.get(first) ?? 1
      const size = (bytes / 1048576).toFixed(1)
      throw new Error(`${this.session.file}:${line}: the LibreChat message of entry ` +
        `${first} takes ${size} MiB, more than LibreChat can store`)
    }
    this.messages.push(message)
    return message
  }

  // Builds the message that starts at the node and returns its last node.
  private message (item: Pending): Node {
    let node = item.node
    const first = node.entry
    const user = isUserEntry(first)
    const createdAt = isoTime(first?.timestamp ?? this.session.header?.timestamp) ??
      item.parentCreatedAt
    let builder = this.builder(first === undefined ? ROOT_MESSAGE_ID : `pi-${first.id}`,
      item.parentMessageId, createdAt, user)
    if (first === undefined) {
      builder.addSession(this.session)
    } else {
      builder.add(first)
      this.visited.add(first.id)
    }
    builder.size = builder.weight()
    // A turn goes on through single children up to the next user message.
    const next = (): Node | undefined =>
      !user && node.children.length === 1 && !isUserEntry(node.children[0].entry)
        ? node.children[0]
        : undefined
    for (let child = next(); child !== undefined; child = next()) {
      node = child
      const entry = node.entry
      if (entry === undefined) {
        break
      }
      const weight = this.weightOf(entry)
      if (builder.size > 0 && builder.size + weight > this.limits.splitBytes) {
        const done = this.finish(builder)
        builder = this.builder(`pi-${entry.id}`, done.messageId,
          isoTime(entry.timestamp) ?? done.createdAt, false)
      }
      builder.add(entry)
      builder.size += weight
      this.visited.add(entry.id)
    }
    this.finish(builder)
    return node
  }

  run (root: Node): void {
    const stack: Pending[] = [{
      node: root,
      parentMessageId: NO_PARENT,
      parentCreatedAt: isoTime(this.session.header?.timestamp) ??
        isoTime(this.session.entries[0]?.timestamp) ?? new Date(0).toISOString()
    }]
    for (let item = stack.pop(); item !== undefined; item = stack.pop()) {
      const last = this.message(item)
      const message = this.messages[this.messages.length - 1]
      for (let index = last.children.length - 1; index >= 0; index--) {
        stack.push({
          node: last.children[index],
          parentMessageId: message.messageId,
          parentCreatedAt: message.createdAt
        })
      }
    }
  }

  checkReached (): void {
    const lost = this.session.entries.filter((entry) => !this.visited.has(entry.id))
    if (lost.length === 0) {
      return
    }
    // The parents of an unreachable entry always lead into the cycle that cuts it off.
    const byId = new Map(this.session.entries.map((entry) => [entry.id, entry]))
    const chain: RawEntry[] = []
    const seen = new Map<string, number>()
    let current: RawEntry | undefined = lost[0]
    while (current !== undefined && !seen.has(current.id)) {
      seen.set(current.id, chain.length)
      chain.push(current)
      current = current.parentId === null ? undefined : byId.get(current.parentId)
    }
    const cycle = current === undefined ? chain : chain.slice(seen.get(current.id))
    const where = cycle.slice(0, 5)
      .map((entry) => `line ${this.session.lines.get(entry.id) ?? 0} (${entry.id})`)
    throw new Error(`${this.session.file}: ${lost.length} entries are not reachable ` +
      'from the session root, their parentId values form a cycle: ' + where.join(', '))
  }
}
export function convertSession (session: PiSession,
  limits: Limits = LIMITS): LibreChatFile {
  const converter = new Converter(session, limits)
  converter.run(buildTree(session.entries))
  converter.checkReached()
  const messages = converter.messages
  const model = messages.find((message) => message.model !== undefined)?.model
  return {
    conversationId: str(session.header?.id) ?? basename(session.file, '.jsonl'),
    title: sessionTitle(session),
    endpoint: ENDPOINT,
    recursive: false,
    options: model === undefined ? { endpoint: ENDPOINT } : { endpoint: ENDPOINT, model },
    messages
  }
}
