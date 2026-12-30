import { type Locator, type Page } from 'playwright'
import { row, waitFor, type Session, type Stand } from '../lib/stand.ts'
import { projectFlame } from './helpers.ts'

const STATUS_WARMING_MS = 60_000

export async function waitWarmStatus (s: Stand, session: Session): Promise<void> {
  await waitFor(`warming in the status of ${session.id}`, async () =>
    (await s.status(session)).cacheWarming !== undefined, STATUS_WARMING_MS)
}

export function promptStop (page: Page): Locator {
  return page.locator('prompt-editor .stop-button').first()
}

export async function flamesMatch (page: Page, name: string, on: boolean): Promise<boolean> {
  const session = row(page, name)
  const flame = session.locator('.cache-warming-indicator')
  const project = projectFlame(page, 'p1')
  return await session.isVisible() && (await flame.count() > 0) === on &&
    (await project.count() > 0) === on
}

export async function waitFlames (page: Page, name: string, on: boolean): Promise<void> {
  await waitFor(`${name} and its project ${on ? 'show' : 'hide'} the flame`, async () =>
    await flamesMatch(page, name, on), 30_000)
}

export async function stopMatches (page: Page, warming: boolean): Promise<boolean> {
  const stop = promptStop(page)
  return await stop.count() === 1 && await stop.isEnabled() &&
    await stop.evaluate((el) => el.classList.contains('cache-warming')) === warming
}
