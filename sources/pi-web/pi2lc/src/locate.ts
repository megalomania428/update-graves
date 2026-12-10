import { createReadStream, type Dirent } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { isRecord } from './session.ts'
export interface Environment {
  env: Record<string, string | undefined>
  cwd: string
  home: string
  // The platform of the paths, process.platform if absent.
  platform?: string
}
interface Root {
  dir: string
  deep: boolean
}
function expand (value: string, environment: Environment): string {
  if (value === '~') {
    return environment.home
  }
  // Like pi, which reads a backslash after the tilde only on Windows.
  const windows = (environment.platform ?? process.platform) === 'win32'
  if (value.startsWith('~/') || (windows && value.startsWith('~\\'))) {
    return join(environment.home, value.slice(2))
  }
  return resolve(environment.cwd, value)
}
function nonEmpty (value: string | undefined): string | undefined {
  return value === undefined || value === '' ? undefined : value
}
async function settingsSessionDir (file: string): Promise<string | undefined> {
  try {
    const settings: unknown = JSON.parse(await readFile(file, 'utf8'))
    return isRecord(settings) && typeof settings.sessionDir === 'string'
      ? nonEmpty(settings.sessionDir)
      : undefined
  } catch {
    return undefined
  }
}
// pi searches the directory of the current cwd, then every project directory, and the
// first level with a match wins. An override replaces both levels, and both PI WEB
// archives, of sessions without and with a parent, join the level it replaces.
async function sessionLevels (environment: Environment): Promise<Root[][]> {
  const env = environment.env
  const agentDir = expand(nonEmpty(env.PI_CODING_AGENT_DIR) ?? '~/.pi/agent', environment)
  const override = nonEmpty(env.PI_CODING_AGENT_SESSION_DIR) ??
    await settingsSessionDir(join(environment.cwd, '.pi', 'settings.json')) ??
    await settingsSessionDir(join(agentDir, 'settings.json'))
  const dataDir = expand(nonEmpty(env.PI_WEB_DATA_DIR) ?? '~/.pi-web', environment)
  const archives = ['archived-projects', 'archived-children']
    .map((name) => ({ dir: join(dataDir, name), deep: true }))
  if (override !== undefined) {
    return [[{ dir: expand(override, environment), deep: false }, ...archives]]
  }
  // The encoding of getDefaultSessionDirPath, session-manager.js:242-247 of pi.
  const encoded = resolve(environment.cwd).replace(/^[/\\]/, '')
    .replace(/[/\\:]/g, '-')
  const sessions = join(agentDir, 'sessions')
  const roots: Root[] = []
  try {
    const items = await readdir(sessions, { withFileTypes: true })
    items.sort((left, right) => left.name.localeCompare(right.name))
    for (const item of items) {
      if (item.isDirectory() || item.isSymbolicLink()) {
        roots.push({ dir: join(sessions, item.name), deep: false })
      }
    }
  } catch {
    // No sessions directory: only the archive is left.
  }
  roots.push(...archives)
  return [[{ dir: join(sessions, `--${encoded}--`), deep: false }], roots]
}
// pi reads a linked file through the link, so a link is checked by its target and a
// broken one is skipped.
async function isFile (item: Dirent, path: string): Promise<boolean> {
  if (item.isFile()) {
    return true
  }
  return item.isSymbolicLink() &&
    await stat(path).then((info) => info.isFile(), () => false)
}
async function sessionFiles (root: Root): Promise<string[]> {
  const files: string[] = []
  const queue = [root.dir]
  for (let current = queue.shift(); current !== undefined; current = queue.shift()) {
    let items
    try {
      items = await readdir(current, { withFileTypes: true })
    } catch {
      continue
    }
    items.sort((left, right) => left.name.localeCompare(right.name))
    for (const item of items) {
      const path = join(current, item.name)
      if (item.isDirectory()) {
        if (root.deep && !item.name.startsWith('.')) {
          queue.push(path)
        }
      } else if (item.name.endsWith('.jsonl') && await isFile(item, path)) {
        files.push(path)
      }
    }
  }
  return files
}
// The header is the first non-empty line and only it is read, so a file with a broken
// first line is skipped, although pi accepts a header after a broken line.
export async function sessionIdOf (file: string): Promise<string | undefined> {
  const stream = createReadStream(file, { encoding: 'utf8' })
  const lines = createInterface({ input: stream, crlfDelay: Infinity })
  let first = true
  try {
    for await (const line of lines) {
      // The BOM is dropped like in parseSession, before the header is parsed.
      const row = first ? line.replace(/^\uFEFF/, '') : line
      first = false
      if (row.trim() === '') {
        continue
      }
      const header: unknown = JSON.parse(row)
      return isRecord(header) && header.type === 'session' &&
        typeof header.id === 'string' && header.id !== ''
        ? header.id
        : undefined
    }
  } catch {
    // An unreadable file or a broken first line is no session.
  } finally {
    lines.close()
    stream.destroy()
  }
  return undefined
}
export function isPathArgument (value: string): boolean {
  return value.endsWith('.jsonl') || value.includes('/') || value.includes('\\')
}
async function sessionFile (query: string, environment: Environment): Promise<string> {
  const path = resolve(environment.cwd, query)
  if (!(await stat(path).then((info) => info.isFile(), () => false))) {
    throw new Error(`${query}: no such session file`)
  }
  return path
}
// A full id beats a prefix inside one level, so only one id or none is returned.
async function levelMatches (prefix: string,
  level: Root[]): Promise<Map<string, string[]> | undefined> {
  const matches = new Map<string, string[]>()
  for (const root of level) {
    for (const file of await sessionFiles(root)) {
      const id = (await sessionIdOf(file))?.toLowerCase()
      if (id?.startsWith(prefix) === true) {
        const paths = matches.get(id) ?? []
        if (!paths.includes(file)) {
          paths.push(file)
        }
        matches.set(id, paths)
      }
    }
  }
  const exact = matches.get(prefix)
  if (exact !== undefined) {
    return new Map([[prefix, exact]])
  }
  return matches.size === 0 ? undefined : matches
}
export async function locateSession (query: string, environment: Environment,
  warn: (text: string) => void): Promise<string> {
  if (isPathArgument(query)) {
    return await sessionFile(query, environment)
  }
  if (query === '') {
    throw new Error('an empty session id')
  }
  const prefix = query.toLowerCase()
  for (const level of await sessionLevels(environment)) {
    const found = await levelMatches(prefix, level)
    if (found === undefined) {
      continue
    }
    if (found.size > 1) {
      const files = [...found.values()].flat().map((file) => `  ${file}`)
      throw new Error(`${query}: ambiguous session prefix, matching files:\n` +
        files.join('\n'))
    }
    const paths = [...found.values()][0]
    if (paths.length > 1) {
      warn(`${query}: the session has several files, using the first:\n` +
        paths.map((file) => `  ${file}`).join('\n'))
    }
    return paths[0]
  }
  throw new Error(`${query}: no session matches`)
}
