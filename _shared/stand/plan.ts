// Plans the scenarios of a stand: the files a run selects, their split into batches by
// the seconds of durations.json and the record of new measurements.
//   plan.ts select <stand dir> <slots> <all|k/N> [file or directory under the stand]...
//   plan.ts record <stand dir> <tsv of "file<TAB>seconds">
import * as fs from 'node:fs'
import * as path from 'node:path'

// A scenario that has never been measured is planned as a middling one.
const UNKNOWN_SECONDS = 60

type Durations = Record<string, number>

function fail (message: string): never {
  process.stderr.write(`plan.ts: ${message}\n`)
  process.exit(1)
}

function durationsFile (dir: string): string {
  return path.join(dir, 'durations.json')
}

function readDurations (dir: string): Durations {
  const file = durationsFile(dir)
  if (!fs.existsSync(file)) return {}
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Durations
}

function scenarios (dir: string): string[] {
  const found: string[] = []
  const walk = (relative: string): void => {
    for (const entry of fs.readdirSync(path.join(dir, relative), { withFileTypes: true })) {
      const next = path.posix.join(relative, entry.name)
      if (entry.isDirectory()) walk(next)
      else if (entry.name.endsWith('.test.ts')) found.push(next)
    }
  }
  walk('')
  return found.sort()
}

function select (all: string[], selectors: string[]): string[] {
  if (selectors.length === 0) return all
  const chosen = new Set<string>()
  for (const selector of selectors) {
    const clean = selector.replace(/\/+$/, '')
    const matched = all.filter((file) => file === clean || file.startsWith(`${clean}/`))
    if (matched.length === 0) fail(`no scenario matches ${selector}`)
    for (const file of matched) chosen.add(file)
  }
  return all.filter((file) => chosen.has(file))
}

// Longest first, every scenario goes to the batch whose end grows least when it takes
// the least loaded slot there, so the batches end close to each other.
function batches (files: string[], durations: Durations, count: number, slots: number): string[][] {
  const seconds = (file: string): number => durations[file] ?? UNKNOWN_SECONDS
  const order = [...files].sort((a, b) => {
    const longer = seconds(b) - seconds(a)
    return longer !== 0 ? longer : a.localeCompare(b)
  })
  const loads = Array.from({ length: count }, () => new Array<number>(slots).fill(0))
  const result = Array.from({ length: count }, () => new Array<string>())
  for (const file of order) {
    let best = 0
    let bestEnd = Infinity
    let bestTotal = Infinity
    loads.forEach((slotLoads, index) => {
      const after = [...slotLoads].sort((a, b) => a - b)
      after[0] += seconds(file)
      const end = Math.max(...after)
      const total = slotLoads.reduce((sum, value) => sum + value, 0)
      if (end < bestEnd || (end === bestEnd && total < bestTotal)) {
        best = index
        bestEnd = end
        bestTotal = total
      }
    })
    const slotLoads = loads[best]
    const slot = slotLoads.indexOf(Math.min(...slotLoads))
    slotLoads[slot] += seconds(file)
    result[best].push(file)
  }
  result.forEach((batch, index) => {
    process.stderr.write(`batch ${index + 1}/${count}: ${batch.length} scenarios, ` +
      `about ${Math.max(...loads[index])} s\n`)
  })
  return result
}

function commandSelect (dir: string, slotsText: string, batchText: string, selectors: string[]): void {
  const slots = Number(slotsText)
  if (!Number.isInteger(slots) || slots < 1) fail(`bad number of slots ${slotsText}`)
  const files = select(scenarios(dir), selectors)
  if (files.length === 0) fail(`no scenarios under ${dir}`)
  let chosen = files
  if (batchText !== 'all') {
    const match = /^([1-9][0-9]*)\/([1-9][0-9]*)$/.exec(batchText)
    if (match === null) fail(`bad batch ${batchText}, expected k/N`)
    const index = Number(match[1])
    const count = Number(match[2])
    if (index > count) fail(`bad batch ${batchText}, k is above N`)
    chosen = batches(files, readDurations(dir), count, slots)[index - 1]
    if (chosen.length === 0) fail(`batch ${batchText} has no scenarios, lower N`)
  }
  process.stdout.write(`${chosen.join('\n')}\n`)
}

// Measured scenarios replace their seconds, scenarios that no longer exist are dropped.
function commandRecord (dir: string, tsv: string): void {
  const all = new Set(scenarios(dir))
  const durations = readDurations(dir)
  for (const line of fs.readFileSync(tsv, 'utf8').split('\n')) {
    if (line === '') continue
    const [file, secondsText] = line.split('\t')
    const seconds = Number(secondsText)
    if (!all.has(file) || !Number.isInteger(seconds) || seconds < 0) fail(`bad record ${line}`)
    durations[file] = seconds
  }
  const kept: Durations = {}
  for (const file of Object.keys(durations).sort()) {
    if (all.has(file)) kept[file] = durations[file]
  }
  fs.writeFileSync(durationsFile(dir), `${JSON.stringify(kept, null, 2)}\n`)
}

const [command, dir, ...rest] = process.argv.slice(2)
if (command === 'select' && dir !== undefined && rest.length >= 2) {
  commandSelect(dir, rest[0], rest[1], rest.slice(2))
} else if (command === 'record' && dir !== undefined && rest.length === 1) {
  commandRecord(dir, rest[0])
} else {
  fail('usage: plan.ts select <stand dir> <slots> <all|k/N> [path]... | ' +
    'record <stand dir> <tsv>')
}
