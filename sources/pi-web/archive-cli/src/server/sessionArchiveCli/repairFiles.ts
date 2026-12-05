import { basename, dirname, join } from "node:path";
import { archiveFiles } from "./archiveDirs.js";
import type { ArchiveRecord, OriginMap, Placement } from "./archiveIndex.js";
import {
  compareCodePoints,
  comparePaths,
  exists,
  FLAT_DIR_NAME,
  isDir,
  isFile,
  NS_PER_MS,
  pathText,
  PLACED,
  textOf,
} from "./common.js";
import type { ArchiveEntry } from "./entries.js";
import { replaceHeader } from "./fileMoves.js";
import { fileKey } from "./files.js";
import { timesOf } from "./fileTimes.js";
import { sameJson } from "./json.js";
import { place, type PlaceContext } from "./place.js";
import type { RepairPlanContext } from "./repairPlan.js";
import { SessionFile } from "./sessionFile.js";
import { isoMs, parseIsoMs } from "./time.js";

const NS_PER_US = 1000n;

// What --repair needs from the run to rewrite, move and record the archived files.
export interface RepairFilesContext extends PlaceContext, RepairPlanContext {
  // The files placed by the run, whose mtime --fix-mtime sets back.
  readonly settled: string[];
}

// The header gets the cwd of the project and the parent where it is now, the file goes
// to its day, the summary gets its record.
export function repairFile(
  context: RepairFilesContext,
  placement: Placement,
  origins: OriginMap,
): void {
  const { path, entry } = placement;
  const header: Record<string, unknown> = { ...placement.header, cwd: placement.cwd };
  const parent = textOf(header["parentSession"]);
  if (parent !== undefined) {
    const found = parentPath(context, parent, placement, origins);
    header["parentSession"] = found;
    entry.parentSessionPath = found;
  } else if (entry.parentSessionPath !== undefined) {
    const old = entry.parentSessionPath;
    entry.parentSessionPath = origins.moved.get(old) ?? old;
  }
  if (!sameJson(header, placement.header)) {
    rewriteHeader(context, path, header, placement.cwd);
  }
  const { target } = placement;
  if (target !== path) {
    if (!PLACED.has(place(context, path, target, entry.sessionId))) return;
    const folder = dirname(target);
    context.say(context.past(`moved ${path} to ${folder}`, `move ${path} to ${folder}`));
    context.counts.add("repaired");
  }
  const readable = exists(target) ? target : path;
  fileRecord(context, placement, readable);
  context.settled.push(readable);
}

// A record without a file anywhere in the tree goes, unless its project is unknown; a
// file with its name is still there and keeps it, readable, hidden or not.
export function dropLostRecords(
  context: RepairFilesContext,
  cwds: ReadonlyMap<string, string>,
): void {
  const { archive } = context;
  // rglob() of Python finds nothing under a missing tree; a directory in it that cannot
  // be listed stops the run, as in the scan.
  const files = isDir(context.treeRoot) ? archiveFiles(context.treeRoot) : [];
  const seen = new Set(files.map((path) => fileKey(basename(path))));
  const sessions = [...archive.records].sort(([first], [second]) =>
    compareCodePoints(first, second),
  );
  for (const [sessionId, records] of sessions) {
    if (archive.files.has(sessionId)) continue;
    const blocked = archive.blocked.get(sessionId);
    let held = false;
    for (const record of records) {
      if (seen.has(fileKey(record.entry.fileName))) continue;
      if (!cwds.has(archive.projectOf(record.summary))) continue;
      // A file the scan cannot read may hold the session, so its record stays where
      // Python drops it: the README says so.
      const inFlat = isFile(flatFile(context, record.entry));
      if (blocked !== undefined && !inFlat) held = true;
      else dropLost(context, record, inFlat);
    }
    if (blocked !== undefined && held) {
      context.problem(
        `session ${sessionId} may be in ${blocked}, which cannot be read, left as is`,
      );
    }
  }
}

// A copy of PI WEB or an earlier import got the time of the copy as its mtime.
export function fixMtime(context: RepairFilesContext, path: string): void {
  const moment = parseIsoMs(new SessionFile(context, path).latestTimestamp);
  if (moment === undefined) return;
  const [, mtimeNs] = timesOf(path);
  // setTimes() sets the nearest time it reaches not below the moment, up to 1 µs later
  // on Node 24, which Python would set back again on every run.
  if (mtimeNs - BigInt(moment) * NS_PER_MS < NS_PER_US) return;
  if (!context.options.dryRun) context.times.setMtime(path, moment);
  const line = `set the mtime of ${path} to ${isoMs(moment)}`;
  context.say(context.past(line, line));
  context.counts.add("repaired");
}

// The parent where the run puts it, else a file with its name in the session dirs.
function parentPath(
  context: RepairFilesContext,
  parent: string,
  placement: Placement,
  origins: OriginMap,
): string {
  const moved = origins.moved.get(parent);
  if (moved !== undefined) return moved;
  if (origins.known.has(parent) || isFile(parent)) return parent;
  const name = basename(pathText(parent));
  const named = origins.byName.get(fileKey(name)) ?? [];
  const [only] = named;
  if (only !== undefined && named.length === 1) return only;
  // A set of Path in Python: one key per directory, however its path is written.
  const dirs = new Map<string, string>();
  const sessionDir = context.defaultSessionDir(placement.cwd);
  for (const dir of [...context.leftovers.knownDirs, sessionDir]) {
    const key = pathText(dir);
    if (!dirs.has(key)) dirs.set(key, dir);
  }
  // Plain concatenation: join() would collapse ".." before symlinks are resolved.
  const found = [...dirs.keys()]
    .sort(comparePaths)
    .map((dir) => (dir.endsWith("/") ? `${dir}${name}` : `${dir}/${name}`))
    .filter((path) => isFile(path));
  const [first] = found;
  if (first !== undefined && found.length > 1) {
    context.warning(`${name} is in several session directories, took ${first}`);
  }
  if (first !== undefined) return first;
  context.warning(`parent ${parent} of ${placement.path} is not found, left as is`);
  return parent;
}

// The modification time stays, so the session keeps its place in the list.
function rewriteHeader(
  context: RepairFilesContext,
  path: string,
  header: Record<string, unknown>,
  cwd: string,
): void {
  if (!context.options.dryRun) replaceHeader(context, path, header);
  context.say(
    context.past(
      `rewrote the header of ${path} for cwd ${cwd}`,
      `rewrite the header of ${path} for cwd ${cwd}`,
    ),
  );
  context.counts.add("repaired");
}

// The records of the session in other summaries or of another cwd go, the summary of
// its slot gets the record.
function fileRecord(
  context: RepairFilesContext,
  placement: Placement,
  readable: string,
): void {
  const { entry, records } = placement;
  const { summary } = placement.slot;
  const unchanged = records.some(
    (record) => record.summary === summary && record.entry.equals(entry),
  );
  if (records.length === 1 && unchanged) {
    syncName(context, entry, summary, readable);
    return;
  }
  for (const record of records) {
    if (record.summary !== summary || !record.entry.sameSession(entry)) {
      context.summaries.remove(record.summary, record.entry);
    }
  }
  context.summaries.upsert(summary, entry);
  const name = basename(readable);
  if (records.length === 0) {
    context.say(
      context.past(`added a record of ${readable}`, `add a record of ${readable}`),
    );
  } else if (records.every((record) => record.summary === summary)) {
    context.say(
      context.past(
        `updated the record of ${name} in ${summary}`,
        `update the record of ${name} in ${summary}`,
      ),
    );
  } else {
    context.say(
      context.past(
        `moved the record of ${name} to ${summary}`,
        `move the record of ${name} to ${summary}`,
      ),
    );
  }
  context.counts.add("repaired");
  syncName(context, entry, summary, readable);
}

function flatFile(context: RepairFilesContext, entry: ArchiveEntry): string {
  return join(context.options.dataDir, FLAT_DIR_NAME, entry.fileName);
}

function dropLost(
  context: RepairFilesContext,
  record: ArchiveRecord,
  inFlat: boolean,
): void {
  const { entry } = record;
  if (inFlat) {
    context.problem(`${entry.fileName} is in ${FLAT_DIR_NAME}/, run --reverse again`);
    return;
  }
  context.summaries.remove(record.summary, entry);
  context.say(
    context.past(
      `removed the record of missing ${entry.fileName} from ${record.summary}`,
      `remove the record of missing ${entry.fileName} from ${record.summary}`,
    ),
  );
  context.counts.add("repaired");
}

// The last session_info of the file names the record; without one the name stays.
function syncName(
  context: RepairFilesContext,
  entry: ArchiveEntry,
  summary: string,
  path: string,
): void {
  const session = new SessionFile(context, path);
  if (!session.hasNameEntry || session.name === entry.name) return;
  entry.name = session.name;
  context.summaries.upsert(summary, entry);
  context.say(
    context.past(
      `took the name of ${basename(path)} from its session_info`,
      `take the name of ${basename(path)} from its session_info`,
    ),
  );
  context.counts.add("repaired");
}
