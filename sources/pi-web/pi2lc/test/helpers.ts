// cspell:ignore IHDR IDAT IEND
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import type { ToolCallPart } from '../src/parts.ts'
import type { LibreChatMessage } from '../src/convert.ts'
function pngChunk (type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const frame = Buffer.alloc(8)
  frame.writeUInt32BE(data.length, 0)
  frame.writeUInt32BE(crc32(body), 4)
  return Buffer.concat([frame.subarray(0, 4), body, frame.subarray(4)])
}
// A base64 PNG image of grey RGB pixels, built here to keep binary text out of sources.
export function png (width: number, height: number): string {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x80)])
  const pixels = Buffer.concat(Array.from({ length: height }, () => row))
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  return Buffer.concat([signature, pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(pixels)), pngChunk('IEND', Buffer.alloc(0))])
    .toString('base64')
}
export const PNG = png(1, 1)
export const SESSION_ID = '019a0000-aaaa-7000-8000-000000000001'
export type Line = Record<string, unknown>
export function at (second: number): string {
  return new Date(Date.UTC(2026, 9, 22, 14, 5, 31 + second)).toISOString()
}
export function header (id = SESSION_ID): Line {
  return { type: 'session', version: 3, id, timestamp: at(0), cwd: '/work' }
}
export function entry (type: string, id: string, parentId: string | null, second: number,
  fields: Line = {}): Line {
  return { type, id, parentId, timestamp: at(second), ...fields }
}
export function message (id: string, parentId: string | null, second: number,
  body: Line): Line {
  return entry('message', id, parentId, second, { message: { timestamp: 0, ...body } })
}
export function user (id: string, parentId: string | null, second: number,
  content: unknown): Line {
  return message(id, parentId, second, { role: 'user', content })
}
export function assistant (id: string, parentId: string | null, second: number,
  content: unknown[], fields: Line = {}): Line {
  return message(id, parentId, second, {
    role: 'assistant',
    content,
    api: 'anthropic-messages',
    provider: 'anthropic',
    model: 'claude-x',
    usage: {
      input: 10,
      output: 5,
      cacheRead: 1,
      cacheWrite: 2,
      totalTokens: 18,
      cost: { input: 0.1, output: 0.2, cacheRead: 0, cacheWrite: 0, total: 0.3 }
    },
    stopReason: 'stop',
    ...fields
  })
}
export function toolResult (id: string, parentId: string | null, second: number,
  callId: string, content: unknown[], fields: Line = {}): Line {
  return message(id, parentId, second, {
    role: 'toolResult',
    toolCallId: callId,
    toolName: 'read',
    content,
    isError: false,
    ...fields
  })
}
export function jsonl (lines: Line[]): string {
  return lines.map((line) => JSON.stringify(line)).join('\n') + '\n'
}
// Escapes a text, such as a path, for a RegExp that has to match it literally.
export function lit (text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
const utf8 = new TextEncoder()
function element (key: string, value: unknown): number {
  const head = 1 + utf8.encode(key).length + 1
  if (typeof value === 'string') {
    return head + 4 + utf8.encode(value).length + 1
  }
  if (typeof value === 'number') {
    return head + (Number.isInteger(value) && Math.abs(value) < 2 ** 31 ? 4 : 8)
  }
  if (typeof value === 'boolean') {
    return head + 1
  }
  return value === null ? head : head + bsonBytes(value as object)
}
// The BSON size of a JSON value by the rules of the format, counted apart from src: a
// length, the elements with a type byte and a key, and a closing zero.
export function bsonBytes (value: object): number {
  const pairs = Array.isArray(value)
    ? value.map((item, index) => [String(index), item] as const)
    : Object.entries(value)
  return 4 + pairs.reduce((sum, [key, item]) =>
    sum + (item === undefined ? 0 : element(key, item)), 0) + 1
}
export async function tempDir (): Promise<string> {
  return await mkdtemp(join(tmpdir(), 'pi2lc-test-'))
}
export async function writeSession (path: string, lines: Line[]): Promise<string> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, jsonl(lines))
  return path
}
export function types (message: LibreChatMessage): string[] {
  return message.content.map((part) => part.type === 'tool_call'
    ? `tool_call:${part.tool_call.name}`
    : part.type)
}
export function tools (message: LibreChatMessage): ToolCallPart[] {
  return message.content.filter((part): part is ToolCallPart => part.type === 'tool_call')
}
export function card (message: LibreChatMessage, name: string): unknown {
  const part = tools(message).find((item) => item.tool_call.name === name)
  if (part === undefined) {
    throw new Error(`no ${name} card in ${message.messageId}`)
  }
  return JSON.parse(part.tool_call.output)
}
