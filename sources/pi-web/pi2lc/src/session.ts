import { readFile } from 'node:fs/promises'
import type { SessionHeader } from '@earendil-works/pi-coding-agent'
export type JsonObject = Record<string, unknown>
export interface RawEntry extends JsonObject {
  type: string
  id: string
  parentId: string | null
  timestamp: string
}
export interface PiSession {
  file: string
  header: SessionHeader | undefined
  entries: RawEntry[]
  // The file line of every entry id, for error messages.
  lines: Map<string, number>
}
export function isRecord (value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
export async function readSession (file: string): Promise<PiSession> {
  return parseSession(file, await readFile(file, 'utf8'))
}
interface Line {
  number: number
  value: JsonObject
}
function parseLines (file: string, text: string): Line[] {
  const lines: Line[] = []
  const rows = text.replace(/^\uFEFF/, '').split('\n')
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index].replace(/\r$/, '')
    if (row.trim() === '') {
      continue
    }
    let value: unknown
    try {
      value = JSON.parse(row)
    } catch (error) {
      throw new Error(`${file}:${index + 1}: invalid JSON: ${(error as Error).message}`, {
        cause: error
      })
    }
    if (!isRecord(value)) {
      throw new Error(`${file}:${index + 1}: a session line must be a JSON object`)
    }
    lines.push({ number: index + 1, value })
  }
  return lines
}
// Mirrors migrateV1ToV2 of pi with deterministic ids, so a converted file is
// reproducible.
function migrateV1 (lines: Line[], header: Line | undefined): void {
  const all = header === undefined ? lines : [header, ...lines]
  let previous: string | null = null
  lines.forEach((line, index) => {
    const id = `v1-${index + 1}`
    line.value.id = id
    line.value.parentId = previous
    previous = id
  })
  for (const line of lines) {
    const index = line.value.firstKeptEntryIndex
    if (line.value.type !== 'compaction' || typeof index !== 'number') {
      continue
    }
    const target = all[index]
    if (target !== undefined && target.value.type !== 'session') {
      line.value.firstKeptEntryId = target.value.id
    }
    delete line.value.firstKeptEntryIndex
  }
}
function migrateV2 (lines: Line[]): void {
  for (const line of lines) {
    const message = line.value.message
    if (line.value.type === 'message' && isRecord(message) &&
      message.role === 'hookMessage') {
      message.role = 'custom'
    }
  }
}
function toEntry (file: string, line: Line): RawEntry {
  const value = line.value
  if (typeof value.id !== 'string' || value.id === '') {
    throw new Error(`${file}:${line.number}: an entry has no id`)
  }
  const parentId = typeof value.parentId === 'string' ? value.parentId : null
  return {
    ...value,
    type: typeof value.type === 'string' ? value.type : '(no type)',
    id: value.id,
    parentId,
    timestamp: typeof value.timestamp === 'string' ? value.timestamp : ''
  }
}
export function parseSession (file: string, text: string): PiSession {
  const rows = parseLines(file, text)
  const first = rows[0]
  const header = first !== undefined && first.value.type === 'session' ? first : undefined
  if (header !== undefined) {
    rows.shift()
  }
  const version = typeof header?.value.version === 'number' ? header.value.version : 1
  // A file without a header is treated as version 1 only when none of its entries has
  // an id; a partly numbered file fails on the first entry without one.
  const legacy = header === undefined
    ? rows.every((row) => typeof row.value.id !== 'string')
    : version < 2
  if (legacy) {
    migrateV1(rows, header)
  }
  if (header === undefined || version < 3) {
    migrateV2(rows)
  }
  const entries: RawEntry[] = []
  const lines = new Map<string, number>()
  for (const row of rows) {
    const entry = toEntry(file, row)
    const previous = lines.get(entry.id)
    if (previous !== undefined) {
      throw new Error(`${file}:${row.number}: id ${entry.id} repeats line ${previous}`)
    }
    lines.set(entry.id, row.number)
    entries.push(entry)
  }
  return {
    file,
    header: header?.value as unknown as SessionHeader | undefined,
    entries,
    lines
  }
}
