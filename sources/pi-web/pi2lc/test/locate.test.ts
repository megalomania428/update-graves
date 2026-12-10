import assert from 'node:assert/strict'
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { locateSession, type Environment } from '../src/locate.ts'
import { header, tempDir, writeSession } from './helpers.ts'
const A = '019a0000-aaaa-7000-8000-000000000001'
const B = '019a0000-bbbb-7000-8000-000000000002'
const C = '019a0000-cccc-7000-8000-000000000003'
const D = '019a0000-dddd-7000-8000-000000000004'
const E = '019a0000-eeee-7000-8000-000000000005'
const F = '019a0000-ffff-7000-8000-000000000006'
const G = '019a0000-9999-7000-8000-000000000007'
const ROOT = E.replace('eeee', 'abab')
const A_LONG = A.replace('000001', '0000a1')
const HEADED = '7e570000-0001-7000-8000-000000000001'
const NAMED = '7e570000-0002-7000-8000-000000000002'
const LINKED = '7e570000-0003-7000-8000-000000000003'
let root = ''
let environment: Environment
let paths: Record<string, string> = {}
async function session (dir: string, second: number, id: string): Promise<string> {
  return await writeSession(join(dir, `2026-10-22T14-05-3${second}-000Z_${id}.jsonl`),
    [header(id)])
}
before(async () => {
  root = await tempDir()
  const home = join(root, 'home')
  const agent = join(home, '.pi', 'agent', 'sessions')
  const sessions = join(agent, '--work--')
  const archive = join(home, '.pi-web', 'archived-projects', 'work--', '2026', '10', '22')
  paths = {
    a: await session(sessions, 1, A),
    b: await session(sessions, 2, B),
    aCopy: await session(archive, 1, A),
    c: await session(archive, 3, C),
    d: await session(join(root, 'custom'), 4, D),
    e: await session(join(agent, '--other--'), 5, E),
    aOther: await session(join(agent, '--other--'), 6, A),
    f: await session(join(agent, '--home-me-my proj-v1-x--'), 7, F),
    root: await session(join(agent, '----'), 8, ROOT),
    fOther: await session(join(agent, '--other--'), 10, F),
    rootOther: await session(join(agent, '--other--'), 11, ROOT),
    g: await session(join(agent, '--other--'), 12, G),
    gLong: await session(archive, 13, `${G}1`),
    aLong: await session(join(agent, '--other--'), 14, A_LONG)
  }
  environment = { env: {}, cwd: '/work', home }
})
after(async () => {
  await rm(root, { recursive: true, force: true })
})
const quiet = (): void => {}
void test('a full id or a unique prefix finds the session', async () => {
  const warnings: string[] = []
  const warn = (text: string): void => { warnings.push(text) }
  assert.equal(await locateSession(A, environment, warn), paths.a)
  assert.equal(await locateSession('019A0000-CCCC', environment, warn), paths.c)
  assert.equal(await locateSession(paths.b, environment, warn), paths.b)
  assert.deepEqual(warnings, [])
})
void test('several files of one id warn within the level that found it', async () => {
  const warnings: string[] = []
  const warn = (text: string): void => { warnings.push(text) }
  const elsewhere = { ...environment, cwd: '/nowhere' }
  assert.equal(await locateSession(A, elsewhere, warn), paths.aOther)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /several files/)
  for (const path of [paths.a, paths.aCopy, paths.aOther]) {
    assert.ok(warnings[0].includes(path))
  }
})
void test('an ambiguous or unknown id fails', async () => {
  await assert.rejects(locateSession('019a0000', environment, quiet), (error: Error) => {
    assert.match(error.message, /ambiguous session prefix/)
    for (const path of [paths.a, paths.b]) {
      assert.ok(error.message.includes(path))
    }
    for (const path of [paths.c, paths.e, paths.aCopy, paths.aOther]) {
      assert.equal(error.message.includes(path), false)
    }
    return true
  })
  await assert.rejects(locateSession('missing', environment, quiet), /no session matches/)
  await assert.rejects(locateSession('missing.jsonl', environment, quiet),
    /no such session file/)
})
void test('an ambiguous prefix of the second level fails', async () => {
  const elsewhere = { ...environment, cwd: '/nowhere' }
  await assert.rejects(locateSession('019a0000-', elsewhere, quiet), (error: Error) => {
    assert.match(error.message, /ambiguous session prefix/)
    for (const path of [paths.b, paths.c, paths.e, paths.f]) {
      assert.ok(error.message.includes(path))
    }
    assert.equal(error.message.includes(paths.d), false)
    return true
  })
})
void test('a session directory override replaces the default one', async () => {
  await assert.rejects(locateSession(D, environment, quiet), /no session matches/)
  const custom = {
    ...environment,
    env: { PI_CODING_AGENT_SESSION_DIR: join(root, 'custom') }
  }
  assert.equal(await locateSession(D, custom, quiet), paths.d)
  await assert.rejects(locateSession(B, custom, quiet), /no session matches/)
  assert.equal(await locateSession(A, custom, quiet), paths.aCopy)
  const project = join(root, 'project')
  await mkdir(join(project, '.pi'), { recursive: true })
  await writeFile(join(project, '.pi', 'settings.json'),
    JSON.stringify({ sessionDir: join(root, 'custom') }))
  assert.equal(await locateSession(D, { ...environment, cwd: project }, quiet), paths.d)
  const moved = { ...environment, env: { PI_WEB_DATA_DIR: join(root, 'nowhere') } }
  await assert.rejects(locateSession(C, moved, quiet), /no session matches/)
})
void test('a session of another project is found when the current one has none',
  async () => {
    assert.equal(await locateSession(E, environment, quiet), paths.e)
    assert.equal(await locateSession('019a0000-eeee', environment, quiet), paths.e)
    assert.equal(await locateSession(B, { ...environment, cwd: '/other' }, quiet),
      paths.b)
    assert.equal(await locateSession('019a0000-bbbb', { ...environment, cwd: '/x' },
      quiet), paths.b)
  })
void test('the current project beats a file or a prefix of another one', async () => {
  const warnings: string[] = []
  const warn = (text: string): void => { warnings.push(text) }
  assert.equal(await locateSession(A, environment, warn), paths.a)
  assert.equal(await locateSession('019a0000-aaaa', environment, warn), paths.a)
  await assert.rejects(locateSession('019a0000-aaaa', { ...environment, cwd: '/x' },
    quiet), (error: Error) => {
    assert.match(error.message, /ambiguous session prefix/)
    assert.ok(error.message.includes(paths.aLong))
    return true
  })
  assert.equal(await locateSession(A, { ...environment, cwd: '/other' }, warn),
    paths.aOther)
  assert.deepEqual(warnings, [])
})
void test('a full id of a project beats a prefix of the archive', async () => {
  const warnings: string[] = []
  const warn = (text: string): void => { warnings.push(text) }
  assert.equal(await locateSession(G, environment, warn), paths.g)
  assert.deepEqual(warnings, [])
  assert.equal(await locateSession(`${G}1`, environment, warn), paths.gLong)
  await assert.rejects(locateSession(G.slice(0, -2), environment, quiet),
    /ambiguous session prefix/)
})
void test('the cwd is encoded as pi does it', async () => {
  const home = environment.home
  const project = '/home/me/my proj:v1\\x'
  const dotted = '/home/./me/../me/my proj:v1\\x'
  const warnings: string[] = []
  const warn = (text: string): void => { warnings.push(text) }
  for (const cwd of [project, `${project}/`, dotted]) {
    assert.equal(await locateSession(F, { ...environment, cwd }, warn), paths.f)
  }
  assert.equal(await locateSession(ROOT, { ...environment, cwd: '/' }, warn),
    paths.root)
  assert.deepEqual(warnings, [])
  const several: string[] = []
  assert.equal(await locateSession(F, { ...environment, cwd: '/home/me' },
    (text) => { several.push(text) }), paths.f)
  assert.equal(several.length, 1)
  assert.ok(several[0].includes(paths.f) && several[0].includes(paths.fOther))
  const env = { PI_CODING_AGENT_DIR: join(root, 'agent') }
  const agent = { ...environment, home, env }
  await assert.rejects(locateSession(B, agent, quiet), /no session matches/)
  await session(join(root, 'agent', 'sessions', '--work--'), 9, F)
  assert.equal(await locateSession(F, agent, quiet),
    join(root, 'agent', 'sessions', '--work--',
      `2026-10-22T14-05-39-000Z_${F}.jsonl`))
})
void test('an override searches no other project directory', async () => {
  const custom = {
    ...environment,
    env: { PI_CODING_AGENT_SESSION_DIR: join(root, 'custom') }
  }
  await assert.rejects(locateSession(E, custom, quiet), /no session matches/)
  await assert.rejects(locateSession(B, custom, quiet), /no session matches/)
})
void test('the id comes from the header and not from the file name', async () => {
  const dir = join(root, 'agent2', 'sessions', '--headers--')
  const file = await writeSession(join(dir, `2026-10-22T14-05-31-000Z_${NAMED}.jsonl`),
    [header(HEADED)])
  const env = { PI_CODING_AGENT_DIR: join(root, 'agent2') }
  const headers = { ...environment, cwd: '/headers', env }
  assert.equal(await locateSession(HEADED, headers, quiet), file)
  assert.equal(await locateSession('7e570000-0001', headers, quiet), file)
  await assert.rejects(locateSession(NAMED, headers, quiet), /no session matches/)
  await assert.rejects(locateSession('7e570000-0002', headers, quiet),
    /no session matches/)
})
void test('a file whose first non-empty line is no valid header is skipped', async () => {
  const dir = join(root, 'agent3', 'sessions', '--bad--')
  const id = (digit: number): string => `7e57000${digit}-0000-7000-8000-000000000009`
  const message = { type: 'message', id: 'x', parentId: null, timestamp: '2026-10-22' }
  await writeSession(join(dir, `a_${id(1)}.jsonl`), [message, header(id(1))])
  await writeSession(join(dir, `b_${id(2)}.jsonl`), [{ ...header(id(2)), id: 5 }])
  await writeSession(join(dir, `c_${id(3)}.jsonl`), [{ ...header(id(3)), id: '' }])
  const line = (digit: number): string => JSON.stringify(header(id(digit)))
  await writeFile(join(dir, `d_${id(4)}.jsonl`), `{broken\n${line(4)}\n`)
  await writeFile(join(dir, `e_${id(5)}.jsonl`), '')
  await writeFile(join(dir, `f_${id(6)}.jsonl`), `[1]\n${line(6)}\n`)
  await mkdir(join(dir, `g_${id(7)}.jsonl`))
  const env = { PI_CODING_AGENT_DIR: join(root, 'agent3') }
  const bad = { ...environment, cwd: '/bad', env }
  for (let digit = 1; digit <= 7; digit++) {
    await assert.rejects(locateSession(id(digit), bad, quiet), /no session matches/)
  }
  await assert.rejects(locateSession('7e57000', bad, quiet), /no session matches/)
  const good = await writeSession(join(dir, `h_${id(8)}.jsonl`), [{}, header(id(8))])
  await assert.rejects(locateSession(id(8), bad, quiet), /no session matches/)
  await writeFile(good, `\n  \n${JSON.stringify(header(id(8)))}\n`)
  assert.equal(await locateSession(id(8), bad, quiet), good)
})
void test('a link to a session file is followed and a broken one is skipped',
  async () => {
    const outside = await writeSession(join(root, 'outside', 'target.jsonl'),
      [header(LINKED)])
    const dir = join(root, 'agent4', 'sessions', '--links--')
    await mkdir(dir, { recursive: true })
    const link = join(dir, `2026-10-22T14-05-31-000Z_${LINKED}.jsonl`)
    await symlink(outside, link)
    const dead = '7e570000-0004-7000-8000-000000000004'
    await symlink(join(root, 'outside', 'missing.jsonl'), join(dir, `x_${dead}.jsonl`))
    const folder = '7e570000-0005-7000-8000-000000000005'
    await symlink(join(root, 'outside'), join(dir, `y_${folder}.jsonl`))
    const env = { PI_CODING_AGENT_DIR: join(root, 'agent4') }
    const links = { ...environment, cwd: '/links', env }
    assert.equal(await locateSession(LINKED, links, quiet), link)
    assert.equal(await locateSession('7e570000-0003', links, quiet), link)
    await assert.rejects(locateSession(dead, links, quiet), /no session matches/)
    await assert.rejects(locateSession(folder, links, quiet), /no session matches/)
  })
void test('a hidden session file and a link to it are found, a bad one is not',
  async () => {
    const dir = join(root, 'agent5', 'sessions', '--hidden--')
    const id = (digit: number): string => `7e57100${digit}-0000-7000-8000-000000000009`
    const plain = await writeSession(join(dir, `.${id(1)}.jsonl`), [header(id(1))])
    const target = await writeSession(join(root, 'outside', `${id(2)}.jsonl`),
      [header(id(2))])
    const link = join(dir, `.${id(2)}.jsonl`)
    await symlink(target, link)
    await writeSession(join(dir, `.${id(3)}.jsonl`), [{ type: 'message' }, header(id(3))])
    await writeSession(join(dir, `.${id(4)}.jsonl`), [{ ...header(id(4)), id: '' }])
    const folder = join(dir, '.folder')
    await writeSession(join(folder, `${id(5)}.jsonl`), [header(id(5))])
    const env = { PI_CODING_AGENT_DIR: join(root, 'agent5') }
    const hidden = { ...environment, cwd: '/hidden', env }
    assert.equal(await locateSession(id(1), hidden, quiet), plain)
    assert.equal(await locateSession('7e571001', hidden, quiet), plain)
    assert.equal(await locateSession(id(2), hidden, quiet), link)
    assert.equal(await locateSession('7e571002', hidden, quiet), link)
    for (const digit of [3, 4, 5]) {
      await assert.rejects(locateSession(id(digit), hidden, quiet), /no session matches/)
    }
  })
void test('a tilde with a backslash expands only on Windows, like in pi', async () => {
  const home = join(root, 'home')
  const sessions = await session(join(home, 'tl-sessions'), 1, HEADED)
  const agent = await session(join(home, 'tl-agent', 'sessions', '--work--'), 2, NAMED)
  const archive = await session(join(home, 'tl-web', 'archived-projects', 'x'), 3, LINKED)
  const project = join(root, 'tl-project')
  await mkdir(join(project, '.pi'), { recursive: true })
  await writeFile(join(project, '.pi', 'settings.json'),
    JSON.stringify({ sessionDir: '~\\tl-sessions' }))
  const cases: Array<[Environment, string, string, boolean]> = [
    [{ ...environment, env: { PI_CODING_AGENT_SESSION_DIR: '~\\tl-sessions' } },
      HEADED, sessions, true],
    [{ ...environment, env: { PI_CODING_AGENT_SESSION_DIR: '~/tl-sessions' } },
      HEADED, sessions, false],
    [{ ...environment, env: { PI_CODING_AGENT_DIR: '~\\tl-agent' } },
      NAMED, agent, true],
    [{ ...environment, env: { PI_WEB_DATA_DIR: '~\\tl-web' } }, LINKED, archive, true],
    [{ ...environment, cwd: project }, HEADED, sessions, true]
  ]
  for (const [env, id, expected, backslash] of cases) {
    const label = JSON.stringify(env.env)
    const windows = { ...env, platform: 'win32' }
    assert.equal(await locateSession(id, windows, quiet), expected, `win32 ${label}`)
    const posix = { ...env, platform: 'linux' }
    if (backslash) {
      await assert.rejects(locateSession(id, posix, quiet), /no session matches/,
        `linux ${label}`)
    } else {
      assert.equal(await locateSession(id, posix, quiet), expected, `linux ${label}`)
    }
  }
})
void test('the archive of sessions with a parent is searched like the other one',
  async () => {
    const home = join(root, 'children-home')
    const day = join(home, '.pi-web', 'archived-children', 'work--', '2026', '10', '22')
    const child = await session(day, 1, HEADED)
    const own = { ...environment, home }
    assert.equal(await locateSession(HEADED, own, quiet), child)
    const custom = { ...own, env: { PI_CODING_AGENT_SESSION_DIR: join(root, 'custom') } }
    assert.equal(await locateSession(HEADED, custom, quiet), child)
  })
void test('a BOM before the header does not hide a session', async () => {
  const dir = join(root, 'agent4', 'sessions', '--bom--')
  const id = '7e570004-0001-7000-8000-000000000001'
  const line = JSON.stringify(header(id))
  const named = join(dir, `2026-10-22T14-05-31-000Z_${id}.jsonl`)
  await mkdir(dir, { recursive: true })
  await writeFile(named, `\uFEFF${line}\n`)
  const other = '7e570004-0002-7000-8000-000000000002'
  const spaced = join(dir, `2026-10-22T14-05-32-000Z_${other}.jsonl`)
  await writeFile(spaced, `\uFEFF\n${JSON.stringify(header(other))}\r\n`)
  const env = { PI_CODING_AGENT_DIR: join(root, 'agent4') }
  const bom = { ...environment, cwd: '/bom', env }
  assert.equal(await locateSession(id, bom, quiet), named)
  assert.equal(await locateSession('7e570004-0001', bom, quiet), named)
  assert.equal(await locateSession(other, bom, quiet), spaced)
  assert.equal(await locateSession('7E570004-0002', bom, quiet), spaced)
  const broken = '7e570004-0003-7000-8000-000000000003'
  await writeFile(join(dir, `z_${broken}.jsonl`), `\uFEFF{broken\n${line}\n`)
  await assert.rejects(locateSession(broken, bom, quiet), /no session matches/)
})
