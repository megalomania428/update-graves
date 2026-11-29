import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { convertSession } from './convert.ts'
import {
  describeError, LibreChatClient, readCredentials, type Fetch
} from './librechat.ts'
import { locateSession, type Environment } from './locate.ts'
import { isRecord, readSession } from './session.ts'
import { version } from './version.ts'
export interface Io extends Environment {
  stdout: (text: string) => void
  stderr: (text: string) => void
  fetch: Fetch
}
class UsageError extends Error {}
export function usage (): string {
  return `pi2lc ${version} – export pi sessions to LibreChat

Usage:
  pi2lc convert <session>... [-o <path>]
  pi2lc import <file.json>... [--share]
  pi2lc --version
  pi2lc --help

convert writes <name>.librechat.json into the current directory for every session;
-o sets the file for one session or the directory for several, and -o - prints the
result of one session to stdout. A session is a .jsonl path, a session UUID or its
unique prefix, looked up in the pi session directories and in the PI WEB archive.

import uploads converted files to LibreChat, one conversation per file, and prints
its link; --share also creates a share link to the whole conversation tree and warns
if the link needs a login. It reads LIBRECHAT_URL, LIBRECHAT_EMAIL and
LIBRECHAT_PASSWORD from the environment.
`
}
// Only a missing output is not a directory; any other failure of stat may hide one, and
// a file would be written in its place.
async function isDirectory (path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') {
      return false
    }
    throw new Error(`cannot check whether ${path} is a directory: ` +
      describeError(error), { cause: error })
  }
}
// A link or an alias spells another path of the same file, so the device and the inode
// decide. Only a missing output is not an input; any other failure of stat may hide the
// session, and writing then could cut it.
async function isSameFile (output: string, session: string): Promise<boolean> {
  if (output === session) {
    return true
  }
  let left
  try {
    left = await stat(output, { bigint: true })
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') {
      return false
    }
    throw new Error(`cannot check whether ${output} is the session ${session}: ` +
      describeError(error), { cause: error })
  }
  const right = await stat(session, { bigint: true }).catch((error: unknown) => {
    throw new Error(`cannot check whether ${output} is the session ${session}: ` +
      describeError(error), { cause: error })
  })
  return left.dev === right.dev && left.ino === right.ino
}
// A trailing separator marks a directory; Windows accepts the backslash as one too.
function separated (path: string, io: Io): boolean {
  const windows = (io.platform ?? process.platform) === 'win32'
  return path.endsWith('/') || (windows && path.endsWith('\\'))
}
async function targets (sessions: string[], output: string | undefined,
  io: Io): Promise<string[]> {
  const names = sessions.map((session) => `${basename(session, '.jsonl')}.librechat.json`)
  let paths: string[]
  if (output === undefined) {
    paths = names.map((name) => join(io.cwd, name))
  } else if (sessions.length > 1 || separated(output, io) ||
    await isDirectory(resolve(io.cwd, output))) {
    const dir = resolve(io.cwd, output)
    paths = names.map((name) => join(dir, name))
  } else {
    paths = [resolve(io.cwd, output)]
  }
  // Names that differ only in case are one file on some file systems.
  const seen = new Map<string, string>()
  for (const path of paths) {
    const other = seen.get(path.toLowerCase())
    if (other === path) {
      throw new UsageError(`several sessions would be written to ${path}`)
    }
    if (other !== undefined) {
      throw new UsageError(`${path} and ${other} differ only in case, so several ` +
        'sessions could be written to one file')
    }
    seen.set(path.toLowerCase(), path)
  }
  for (const path of paths) {
    for (const session of sessions) {
      if (await isSameFile(path, resolve(io.cwd, session))) {
        throw new UsageError(`output ${path} is the same file as the session ${session}`)
      }
    }
  }
  for (const path of paths) {
    await mkdir(dirname(path), { recursive: true })
  }
  return paths
}
async function convertCommand (queries: string[], output: string | undefined,
  io: Io): Promise<number> {
  if (queries.length === 0) {
    throw new UsageError('convert needs at least one session')
  }
  if (output === '-' && queries.length !== 1) {
    throw new UsageError('-o - prints only one session')
  }
  const sessions: string[] = []
  for (const query of queries) {
    sessions.push(await locateSession(query, io, io.stderr))
  }
  if (output === '-') {
    io.stdout(JSON.stringify(convertSession(await readSession(sessions[0]))) + '\n')
    return 0
  }
  const paths = await targets(sessions, output, io)
  for (let index = 0; index < sessions.length; index++) {
    const document = convertSession(await readSession(sessions[index]))
    await writeFile(paths[index], JSON.stringify(document) + '\n')
    io.stdout(`${paths[index]}\n`)
  }
  return 0
}
async function importCommand (files: string[], share: boolean, io: Io): Promise<number> {
  if (files.length === 0) {
    throw new UsageError('import needs at least one converted file')
  }
  const client = new LibreChatClient(readCredentials(io.env), io.fetch)
  await client.login()
  let failed = 0
  for (const file of files) {
    try {
      const document: unknown = JSON.parse(await readFile(resolve(io.cwd, file), 'utf8'))
      if (!isRecord(document)) {
        throw new Error('not a LibreChat conversation file')
      }
      const result = await client.importFile(document, share,
        (text) => { io.stderr(`pi2lc: ${file}: warning: ${text}\n`) })
      io.stdout(`${file}\n  conversation: ${result.conversationUrl}\n`)
      if (result.shareUrl !== undefined) {
        io.stdout(`  share: ${result.shareUrl}\n`)
      }
    } catch (error) {
      failed += 1
      io.stderr(`pi2lc: ${file}: ${describeError(error)}\n`)
    }
  }
  return failed === 0 ? 0 : 1
}
export async function main (args: string[], io: Io): Promise<number> {
  try {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        output: { type: 'string', short: 'o' },
        share: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean' }
      }
    })
    if (values.help === true || positionals[0] === 'help') {
      io.stdout(usage())
      return 0
    }
    if (values.version === true) {
      io.stdout(`${version}\n`)
      return 0
    }
    const [command, ...rest] = positionals
    if (command === 'convert' && values.share !== true) {
      return await convertCommand(rest, values.output, io)
    }
    if (command === 'import' && values.output === undefined) {
      return await importCommand(rest, values.share === true, io)
    }
    throw new UsageError(command === undefined
      ? 'no command'
      : `wrong command or options: ${args.join(' ')}`)
  } catch (error) {
    const usageError = error instanceof UsageError ||
      (error as { code?: string }).code?.startsWith('ERR_PARSE_ARGS') === true
    io.stderr(`pi2lc: ${describeError(error)}\n`)
    if (usageError) {
      io.stderr('run pi2lc --help for usage\n')
    }
    return usageError ? 2 : 1
  }
}
