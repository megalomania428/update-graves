import type { ContentTypes, ToolCallTypes } from 'librechat-data-provider'
import { isRecord } from './session.ts'
export interface TextPart {
  type: `${ContentTypes.TEXT}`
  text: string
}
export interface ThinkPart {
  type: `${ContentTypes.THINK}`
  think: string
}
export interface ErrorPart {
  type: `${ContentTypes.ERROR}`
  error: string
}
export interface SummaryPart {
  type: `${ContentTypes.SUMMARY}`
  content: TextPart[]
}
export interface ToolCall {
  id: string
  name: string
  args: string
  output: string
  progress: number
  type: `${ToolCallTypes.TOOL_CALL}`
}
export interface ToolCallPart {
  type: `${ContentTypes.TOOL_CALL}`
  tool_call: ToolCall
}
export interface ImageFile {
  file_id: string
  filename: string
  filepath: string
  width?: number
  height?: number
}
export interface ImageFilePart {
  type: `${ContentTypes.IMAGE_FILE}`
  image_file: ImageFile
}
export type Part =
  TextPart | ThinkPart | ErrorPart | SummaryPart | ToolCallPart | ImageFilePart
// LibreChat marks a tool call as failed only by this output prefix and hides the prefix.
export const TOOL_ERROR_PREFIX = 'Error: tool call failed: '
export const EXTRAS_HEADER = '----- pi -----'
export function textPart (text: string): TextPart {
  return { type: 'text', text }
}
export function summaryPart (text: string): SummaryPart {
  return { type: 'summary', content: [textPart(text)] }
}
export function toolCallPart (id: string, name: string, args: string,
  output: string): ToolCallPart {
  return {
    type: 'tool_call',
    tool_call: { id, name, args, output, progress: 1, type: 'tool_call' }
  }
}
const ERROR_MARK = /^Error:\s*(\[.*?\]\s*)*tool call failed:\s*/i
export const AS_IS_HEADER = `${EXTRAS_HEADER} shown as is`
// LibreChat trims the output, keeps only text fields of a JSON array with an object with
// a string `text`, reformats other JSON and shows an output with an error mark as a
// failed call without it.
function shownAsIs (output: string): boolean {
  const trimmed = output.trim()
  if (trimmed === '') {
    return true
  }
  if (trimmed !== output.trimEnd()) {
    return false
  }
  if (ERROR_MARK.test(trimmed) || trimmed.startsWith('Error processing tool')) {
    return false
  }
  if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) {
    return true
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return true
  }
  if (Array.isArray(parsed) &&
    parsed.some((item) => isRecord(item) && typeof item.text === 'string')) {
    return false
  }
  return JSON.stringify(parsed, null, 2) === trimmed
}
// An output LibreChat would change starts with a line that keeps it plain text, while a
// failed call keeps its raw output behind the Details link of LibreChat anyway.
export function plainOutput (output: string, failed: boolean): string {
  return failed || shownAsIs(output) ? output : `${AS_IS_HEADER}\n${output}`
}
// A collapsed card whose output LibreChat shows as a highlighted JSON block; an array is
// wrapped into an object so that LibreChat does not fold it into its text fields.
export function jsonCard (id: string, name: string, value: unknown): ToolCallPart {
  const shown = Array.isArray(value) ? { items: value } : value
  return toolCallPart(id, name, '', JSON.stringify(shown, null, 2))
}
function isControl (character: string): boolean {
  const code = character.charCodeAt(0)
  return code < 32 || code === 127
}
// A key-value chip of LibreChat is HTML text: it drops line breaks, tabs, repeated
// spaces and the spaces at both ends, and shows control characters as nothing.
function loses (text: string): boolean {
  return /^\s|\s$|\s\s|[^\S ]/.test(text) || [...text].some(isControl)
}
// LibreChat draws up to 8 scalar values as key-value chips and keeps only one line of
// their whitespace, so such an object with a string it would change is not flat here.
function isFlatObject (value: unknown): boolean {
  if (!isRecord(value)) {
    return false
  }
  const entries = Object.entries(value)
  return entries.length > 0 && entries.length <= 8 && entries.every(([key, item]) =>
    !loses(key) && (item === null || typeof item === 'number' ||
      typeof item === 'boolean' || (typeof item === 'string' && !loses(item))))
}
// LibreChat cuts nested argument values to 200 characters but shows a JSON string as it
// is in a block that keeps whitespace, so only flat objects keep the key-value view.
export function formatArgs (value: unknown): string {
  if (value === undefined) {
    return ''
  }
  if (typeof value === 'string' || isFlatObject(value)) {
    return JSON.stringify(value)
  }
  return JSON.stringify(JSON.stringify(value, null, 2))
}
const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp'
}
interface Size {
  width: number
  height: number
}
function jpegSize (bytes: Buffer): Size | undefined {
  let offset = 2
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      return undefined
    }
    const marker = bytes[offset + 1]
    const length = bytes.readUInt16BE(offset + 2)
    const isFrame = marker >= 0xc0 && marker <= 0xcf &&
      ![0xc4, 0xc8, 0xcc].includes(marker)
    if (isFrame) {
      return {
        height: bytes.readUInt16BE(offset + 5),
        width: bytes.readUInt16BE(offset + 7)
      }
    }
    offset += 2 + length
  }
  return undefined
}
function webpSize (bytes: Buffer): Size | undefined {
  const chunk = bytes.toString('latin1', 12, 16)
  if (chunk === 'VP8X' && bytes.length >= 30) {
    return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 }
  }
  if (chunk === 'VP8 ' && bytes.length >= 30) {
    return {
      width: bytes.readUInt16LE(26) & 0x3fff,
      height: bytes.readUInt16LE(28) & 0x3fff
    }
  }
  if (chunk === 'VP8L' && bytes.length >= 25) {
    const bits = bytes.readUInt32LE(21)
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
  }
  return undefined
}
export function imageSize (base64: string): Size | undefined {
  const bytes = Buffer.from(base64, 'base64')
  if (bytes.length >= 24 && bytes.toString('latin1', 1, 4) === 'PNG') {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
  }
  if (bytes.length >= 10 && bytes.toString('latin1', 0, 3) === 'GIF') {
    return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) }
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    return jpegSize(bytes)
  }
  if (bytes.length >= 16 && bytes.toString('latin1', 0, 4) === 'RIFF') {
    return webpSize(bytes)
  }
  return undefined
}
export function imagePart (id: string, mimeType: string, data: string): ImageFilePart {
  const extension = EXTENSIONS[mimeType.toLowerCase()] ?? 'bin'
  const image: ImageFile = {
    file_id: id,
    filename: `${id}.${extension}`,
    filepath: `data:${mimeType};base64,${data}`
  }
  const size = imageSize(data)
  if (size !== undefined && size.width > 0 && size.height > 0) {
    image.width = size.width
    image.height = size.height
  }
  return { type: 'image_file', image_file: image }
}
