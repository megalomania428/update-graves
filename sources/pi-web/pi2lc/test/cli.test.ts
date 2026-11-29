import assert from 'node:assert/strict'
import fsp, {
  link, mkdir, readdir, readFile, rm, symlink, writeFile
} from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join, relative } from 'node:path'
import { after, before, test, type TestContext } from 'node:test'
import { main, type Io } from '../src/main.ts'
import { version } from '../src/version.ts'
import { assistant, header, SESSION_ID, tempDir, user, writeSession } from './helpers.ts'
let root = ''
let first = ''
let second = ''
let twin = ''
before(async () => {
  root = await tempDir()
  const lines = [header(), user('u1', null, 1, 'hi'),
    assistant('a1', 'u1', 2, [{ type: 'text', text: 'yo' }])]
  const name = `2026-10-22T14-05-31-000Z_${SESSION_ID}.jsonl`
  first = await writeSession(join(root, 'in', name), lines)
  second = await writeSession(join(root, 'in', 'second.jsonl'), lines)
  twin = await writeSession(join(root, 'other', 'second.jsonl'), lines)
})
after(async () => {
  await rm(root, { recursive: true, force: true })
})
async function run (args: string[]): Promise<{ code: number, out: string, err: string }> {
  let out = ''
  let err = ''
  const io: Io = {
    env: {},
    cwd: root,
    home: join(root, 'home'),
    stdout: (text) => { out += text },
    stderr: (text) => { err += text },
    fetch
  }
  const code = await main(args, io)
  return { code, out, err }
}
function idOf (text: string): unknown {
  return (JSON.parse(text) as { conversationId: unknown }).conversationId
}
async function conversationId (path: string): Promise<unknown> {
  return idOf(await readFile(path, 'utf8'))
}
void test('convert writes next to the current directory by default', async () => {
  const result = await run(['convert', first])
  const target = join(root, `2026-10-22T14-05-31-000Z_${SESSION_ID}.librechat.json`)
  assert.deepEqual(result, { code: 0, out: `${target}\n`, err: '' })
  assert.equal(await conversationId(target), SESSION_ID)
})
void test('-o names a file, a directory or stdout', async () => {
  const file = join(root, 'one.json')
  assert.equal((await run(['convert', second, '-o', file])).code, 0)
  assert.equal(await conversationId(file), SESSION_ID)
  const dir = join(root, 'many')
  const many = await run(['convert', first, second, '-o', dir])
  assert.equal(many.code, 0)
  assert.equal(await conversationId(join(dir, 'second.librechat.json')), SESSION_ID)
  const printed = await run(['convert', first, '-o', '-'])
  assert.equal(printed.code, 0)
  assert.equal(idOf(printed.out), SESSION_ID)
})
void test('usage errors exit with code 2', async () => {
  const cases = [
    ['convert', first, second, '-o', '-'],
    ['convert', second, twin, '-o', 'x'],
    ['convert'],
    ['import', 'a.json', '-o', 'x'],
    ['convert', first, '--share'],
    ['bogus'],
    []
  ]
  for (const args of cases) {
    const result = await run(args)
    assert.equal(result.code, 2, args.join(' '))
    assert.match(result.err, /run pi2lc --help for usage/)
  }
})
async function snapshot (paths: string[]): Promise<string[]> {
  return await Promise.all(paths.map(async (path) => await readFile(path, 'latin1')))
}
async function refuses (args: string[], inputs: string[], dirs: string[],
  paths: string[]): Promise<void> {
  const bytes = await snapshot(inputs)
  const listed = await Promise.all(dirs.map(async (dir) => await readdir(dir)))
  const result = await run(args)
  const label = args.join(' ')
  assert.equal(result.code, 2, label)
  assert.equal(result.out, '', label)
  assert.match(result.err, /run pi2lc --help for usage/, label)
  for (const path of paths) {
    assert.ok(result.err.includes(path), `${label}: ${path} in ${result.err}`)
  }
  assert.deepEqual(await snapshot(inputs), bytes, label)
  assert.deepEqual(
    await Promise.all(dirs.map(async (dir) => await readdir(dir))), listed, label)
}
void test('-o never overwrites a session, however its path is spelled', async () => {
  const lines = [header(), user('u1', null, 1, 'hi')]
  const input = await writeSession(join(root, 'same', 'a.jsonl'), lines)
  const dirs = [join(root, 'same')]
  const spellings = [input, relative(root, input), `./${relative(root, input)}`,
    join(root, 'same', '..', 'same', 'a.jsonl')]
  for (const spelling of spellings) {
    await refuses(['convert', input, '-o', spelling], [input], dirs, [input])
  }
  const spelled = await run(['convert', relative(root, input), '-o', input])
  assert.equal(spelled.code, 2)
  const soft = join(root, 'same', 'soft.json')
  await symlink(input, soft)
  await refuses(['convert', input, '-o', soft], [input], dirs, [soft, input])
  const hard = join(root, 'same', 'hard.json')
  await link(input, hard)
  await refuses(['convert', input, '-o', hard], [input], dirs, [hard, input])
  const dangling = join(root, 'same', 'dangling.json')
  await symlink(join(root, 'same', 'nowhere.json'), dangling)
  assert.equal((await run(['convert', input, '-o', dangling])).code, 0)
})
void test('a directory or the current one holding the session as output', async () => {
  const lines = [header(), user('u1', null, 1, 'hi')]
  const a = await writeSession(join(root, 'dirs', 'src', 'a.jsonl'), lines)
  const b = await writeSession(join(root, 'dirs', 'src', 'b.jsonl'), lines)
  const out = join(root, 'dirs', 'out')
  await mkdir(out, { recursive: true })
  await link(b, join(out, 'b.librechat.json'))
  const dirs = [out, join(root, 'dirs', 'src')]
  await refuses(['convert', a, b, '-o', out], [a, b], dirs,
    [join(out, 'b.librechat.json'), b])
  await refuses(['convert', b, '-o', `${out}/`], [b], dirs,
    [join(out, 'b.librechat.json'), b])
  const solo = await writeSession(join(root, 'dirs', 'cwd', 'solo.jsonl'), lines)
  await symlink(solo, join(root, 'solo.librechat.json'))
  await refuses(['convert', solo], [solo], [root, join(root, 'dirs', 'cwd')],
    [join(root, 'solo.librechat.json'), solo])
})
void test('--version and --help print the version', async () => {
  assert.deepEqual(await run(['--version']), { code: 0, out: `${version}\n`, err: '' })
  const help = await run(['--help'])
  assert.equal(help.code, 0)
  assert.ok(help.out.startsWith(`pi2lc ${version} – export pi sessions to LibreChat\n`))
  assert.doesNotMatch(help.out, /public/)
  const flat = help.out.replaceAll('\n', ' ')
  assert.ok(flat.includes('--share also creates a share link to the whole conversation ' +
    'tree and warns if the link needs a login'), flat)
})
void test('outputs that differ only in case are one output', async () => {
  const lines = [header(), user('u1', null, 1, 'hi')]
  const upper = await writeSession(join(root, 'case', 'a', 'Aa.jsonl'), lines)
  const lower = await writeSession(join(root, 'case', 'b', 'aa.jsonl'), lines)
  const out = join(root, 'case', 'out')
  for (const sessions of [[upper, lower], [lower, upper]]) {
    const result = await run(['convert', ...sessions, '-o', out])
    assert.equal(result.code, 2)
    assert.equal(result.out, '')
    assert.ok(result.err.includes('differ only in case'), result.err)
    assert.ok(result.err.includes(join(out, 'Aa.librechat.json')), result.err)
    assert.ok(result.err.includes(join(out, 'aa.librechat.json')), result.err)
    await assert.rejects(readdir(out), { code: 'ENOENT' })
  }
  const same = await run(['convert', upper, upper, '-o', out])
  assert.equal(same.code, 2)
  assert.ok(same.err.includes(`several sessions would be written to ${join(out,
    'Aa.librechat.json')}`), same.err)
  const apart = await run(['convert', upper, '-o', join(out, 'x')])
  assert.equal(apart.code, 0)
})
// A stat with the option bigint or without it, as the code calls it, fails with EIO.
function failStat (t: TestContext, broken: string,
  kind: 'bigint' | 'plain' = 'bigint'): void {
  const real = fsp.stat
  const fake = async (path: string, options?: { bigint?: boolean }): Promise<unknown> => {
    if (path === broken && (options?.bigint === true) === (kind === 'bigint')) {
      throw Object.assign(new Error('EIO: i/o error, stat'), { code: 'EIO' })
    }
    return await (real as (...args: unknown[]) => Promise<unknown>)(path, options)
  }
  t.mock.method(fsp, 'stat', fake as unknown as typeof fsp.stat)
  syncBuiltinESMExports()
}
void test('a failed stat of the output or the session writes nothing', async (t) => {
  const lines = [header(), user('u1', null, 1, 'hi')]
  const input = await writeSession(join(root, 'eio', 'a.jsonl'), lines)
  const alias = join(root, 'eio', 'alias.json')
  await link(input, alias)
  const before = await readFile(input, 'latin1')
  const other = join(root, 'eio', 'other.json')
  for (const broken of [alias, input]) {
    failStat(t, broken)
    const result = await run(['convert', input, '-o', alias])
    t.mock.restoreAll()
    syncBuiltinESMExports()
    assert.equal(result.code, 1, broken)
    assert.equal(result.out, '', broken)
    assert.ok(result.err.includes('EIO'), result.err)
    assert.ok(result.err.includes(alias), result.err)
    assert.equal(await readFile(input, 'latin1'), before)
    assert.equal(await readFile(alias, 'latin1'), before)
  }
  const free = await run(['convert', input, '-o', other])
  assert.equal(free.code, 0)
  assert.equal(await conversationId(other), SESSION_ID)
})
void test('a failed stat of the output is an error for any kind of output', async (t) => {
  const lines = [header(), user('u1', null, 1, 'hi')]
  const input = await writeSession(join(root, 'eio2', 'a.jsonl'), lines)
  const old = join(root, 'eio2', 'old.json')
  await writeFile(old, 'old')
  const dir = join(root, 'eio2', 'dir')
  await mkdir(dir)
  const byDefault = join(root, 'a.librechat.json')
  const cases: Array<[string, string[], string, 'bigint' | 'plain']> = [
    ['file', ['-o', old], old, 'plain'],
    ['file', ['-o', old], old, 'bigint'],
    ['dir', ['-o', dir], dir, 'plain'],
    ['dir', ['-o', dir], join(dir, 'a.librechat.json'), 'bigint'],
    ['default', [], byDefault, 'bigint']
  ]
  for (const [name, options, broken, kind] of cases) {
    failStat(t, broken, kind)
    const result = await run(['convert', input, ...options])
    t.mock.restoreAll()
    syncBuiltinESMExports()
    const label = `${name} ${kind}`
    assert.equal(result.code, 1, `${label}: ${result.err}`)
    assert.equal(result.out, '', label)
    assert.ok(result.err.includes('EIO'), result.err)
    assert.ok(result.err.includes(broken), result.err)
    assert.equal(await readFile(old, 'utf8'), 'old', label)
    assert.deepEqual(await readdir(dir), [], label)
    await assert.rejects(readFile(byDefault), { code: 'ENOENT' }, label)
  }
  const free = await run(['convert', input, '-o', old])
  assert.equal(free.code, 0)
  assert.equal(await conversationId(old), SESSION_ID)
})
void test('a trailing backslash of -o is a directory only on Windows', async () => {
  const output = async (platform: string, name: string): Promise<string> => {
    let out = ''
    const io: Io = {
      env: {},
      cwd: root,
      home: join(root, 'home'),
      platform,
      stdout: (text) => { out += text },
      stderr: () => {},
      fetch
    }
    assert.equal(await main(['convert', second, '-o', `${name}\\`], io), 0)
    return out
  }
  const base = join(root, 'win32 out\\')
  const written = join(base, 'second.librechat.json')
  assert.equal(await output('win32', 'win32 out'), `${written}\n`)
  assert.equal(await conversationId(written), SESSION_ID)
  const plain = join(root, 'linux out\\')
  assert.equal(await output('linux', 'linux out'), `${plain}\n`)
  assert.equal(await conversationId(plain), SESSION_ID)
})
