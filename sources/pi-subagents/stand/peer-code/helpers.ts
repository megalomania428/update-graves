import { jsonLines, type Entry } from '../lib/stand.ts'

export function noteEntries (file: string): Entry[] {
  return jsonLines(file).filter((entry) => entry.type === 'custom' &&
    entry.customType === 'pi-subagents.peer-note')
}
