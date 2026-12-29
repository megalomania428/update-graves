// 20261214-01-warming-sessions, check S10.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  boot, checkReply, observe, projectRow, row, waitFor, withBrowser, type Stand
} from '../lib/stand.ts'
import { containsSession, projectFlame, stopAll } from './helpers.ts'

const FLAMES_OUT_LIMIT_MS = 10_000
const NO_WARMING_FLAG_AFTER_STOP_MS = 5_000

async function hasWarmingFlag (s: Stand): Promise<boolean> {
  const reply = await s.api('GET', '/status')
  checkReply(reply, 'machine status')
  const { machine, projects, workspaces, unattributed } = reply.body
  return [machine, ...Object.values(projects), ...Object.values(workspaces),
    ...Object.values(unattributed ?? {})].some((flags) => flags?.['core:warming'] === true)
}

void test('stopping all warming sessions clears the flames and the status flags', async () => {
  const s = await boot(['p1', 'p2'])
  await withBrowser(s, async (page) => {
    const A = await s.freshSession('A', 'warm all A')
    const B = await s.freshSession('B', 'warm all B')
    const D = await s.freshSession('D', 'warm all D', 'p2')
    await waitFor('the warming list holds A, B and D', async () => {
      const list = await s.warmList()
      return [A, B, D].every((session) => containsSession(list, session))
    })
    await projectRow(page, 'p1').click()
    const a = row(page, 'sess-A')
    const p1 = projectFlame(page, 'p1')
    const p2 = projectFlame(page, 'p2')
    await a.waitFor()
    await p1.waitFor()
    await p2.waitFor()
    await waitFor('a warming flag in the machine status', async () => await hasWarmingFlag(s))
    await stopAll(s)
    assert.equal((await s.warmList()).length, 0)
    // The browser and the stand share the clock of the container.
    const deadline = Date.now() + FLAMES_OUT_LIMIT_MS
    // The row listens to session status; the projects listen to activity updates.
    const flames = p1.or(p2).or(a.locator('.cache-warming-indicator'))
    await waitFor('the flames of p1, p2 and A to be out together', async () => {
      const seen = await flames.evaluateAll((found) => ({ count: found.length, at: Date.now() }))
      return seen.count === 0 && seen.at <= deadline
    }, FLAMES_OUT_LIMIT_MS)
    assert.ok(await a.isVisible(), 'the session row stayed on the live page')
    for (const project of ['p1', 'p2']) await projectRow(page, project).waitFor()
    assert.equal(await hasWarmingFlag(s), false, 'no warming flag in the machine status')
    await observe(NO_WARMING_FLAG_AFTER_STOP_MS)
    assert.equal(await hasWarmingFlag(s), false, 'the warming flag stays off')
  })
})
