import { readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { removeDir } from "./archiveDirs.js";
import {
  canonicalCwd,
  comparePaths,
  exists,
  FLAT_DIR_NAME,
  INDEX_NAME,
  isDir,
  isFile,
  PLACED,
  textOf,
} from "./common.js";
import { ReadError } from "./converter.js";
import { ArchiveEntry, entryMoment, findProjectFile, TreeSlot } from "./entries.js";
import type { EnvContext } from "./env.js";
import { moveFile } from "./fileMoves.js";
import { createdMs, headerMs, reading, writeJson } from "./files.js";
import { nameEntry, type NamingContext } from "./naming.js";
import { pythonStrip } from "./options.js";
import { place, type PlaceContext } from "./place.js";
import { SessionFile } from "./sessionFile.js";
import {
  originalDirs,
  readIndex,
  recordCount,
  recordFileName,
  type Summaries,
} from "./summaries.js";
import { mtimeIso } from "./time.js";

const SESSION_SUFFIX = ".jsonl";

// The state of the Converter the default mode reads beyond a placement.
export interface ForwardContext extends PlaceContext, EnvContext, NamingContext {
  readonly treeRoot: string;
  readonly summaries: Summaries;
  flush(): void;
}

// The default mode: the records of the old flat index, then the session files of the flat
// directory it does not name, then the index itself.
export function forward(context: ForwardContext): void {
  // Until step 034 ports name_entry, a run that may name a session stops before any
  // write: even under --dry-run its counter of unnamed sessions would be wrong.
  if (context.options.naming !== undefined) {
    throw new Error("not implemented yet: name-unnamed");
  }
  const indexPath = join(context.options.dataDir, INDEX_NAME);
  const flatDir = join(context.options.dataDir, FLAT_DIR_NAME);
  const records = readIndex(indexPath);
  const sessionDirs = originalDirs(records);
  const referenced = new Set(records.map((record) => recordFileName(record)));
  // Listed before any move, as in Python.
  const orphans = flatFiles(flatDir).filter((path) => !referenced.has(basename(path)));
  context.progress.start(records.length + orphans.length);
  const remaining: Record<string, unknown>[] = [];
  for (const record of records) {
    context.checkInterrupt();
    if (!forwardRecord(context, record, flatDir)) remaining.push(record);
    context.progress.step();
  }
  for (const path of orphans) {
    context.checkInterrupt();
    forwardOrphan(context, path, sessionDirs);
    context.progress.step();
  }
  // The summaries are on disk before the index goes. Ctrl+C up to here keeps the index,
  // as KeyboardInterrupt does in Python.
  context.flush();
  context.checkInterrupt();
  finishIndex(context, indexPath, remaining);
}

// The record of summary.json for a session file the old index does not name. join folds
// the ".." parts Path keeps, which no producer writes.
export function entryFromFile(
  context: ForwardContext,
  path: string,
  sessionDirs: ReadonlyMap<string, string>,
): ArchiveEntry | undefined {
  const session = new SessionFile(context, path);
  const sessionId = textOf(session.header["id"]);
  const cwd = canonicalCwd(textOf(session.header["cwd"]) ?? "");
  if (sessionId === undefined || cwd === "" || cwd === "/") {
    context.problem(`${path} has no session header with an id and a cwd other than /`);
    return undefined;
  }
  // Python computes the default for a known cwd as well; the Converter caches it.
  const fallback = context.defaultSessionDir(cwd);
  const directory = sessionDirs.get(cwd) ?? fallback;
  return new ArchiveEntry({
    sessionId,
    cwd,
    archivedAt: mtimeIso(path),
    originalPath: join(directory, basename(path)),
    messageCount: session.messageCount,
    name: session.name,
    parentSessionPath: textOf(session.header["parentSession"]),
  });
}

// A record of the old flat index: its file goes to the day of the session in the tree and
// the record to the summary of that month. False keeps the record in the index.
export function forwardRecord(
  context: ForwardContext,
  record: Record<string, unknown>,
  flatDir: string,
): boolean {
  const sessionId = textOf(record["sessionId"]);
  const cwd = canonicalCwd(textOf(record["cwd"]) ?? "");
  const original = textOf(record["originalPath"]);
  const fileName = recordFileName(record);
  if (
    sessionId === undefined ||
    original === undefined ||
    fileName === "" ||
    cwd === "" ||
    cwd === "/"
  ) {
    context.problem(`index record ${shown(record["sessionId"])} is incomplete or of /`);
    return false;
  }
  const source = join(flatDir, fileName);
  // The tree, --reverse and PI WEB find a file by the name of its originalPath. By the
  // answer of the user a renamed flat file gets that name back, where Python keeps it.
  const treeName = basename(original) === "" ? fileName : basename(original);
  const moment = recordMoment(context, source, sessionId, cwd, treeName);
  if (moment === undefined) {
    context.problem(`cannot date session ${sessionId}`);
    return false;
  }
  const slot = TreeSlot.at(context.treeRoot, cwd, moment);
  const target = join(slot.dayDir, treeName);
  if (!PLACED.has(place(context, source, target, sessionId))) return false;
  // Under --dry-run the file has not moved.
  const readable = exists(target) ? target : source;
  const name = pythonStrip(textOf(record["name"]) ?? "");
  const archivedAt = textOf(record["archivedAt"]);
  const entry = new ArchiveEntry({
    sessionId,
    cwd,
    archivedAt:
      archivedAt === undefined || archivedAt === "" ? mtimeIso(readable) : archivedAt,
    originalPath: original,
    messageCount: recordCount(context, record, readable),
    name: name === "" ? undefined : name,
    parentSessionPath: textOf(record["parentSessionPath"]),
  });
  context.summaries.upsert(slot.summary, entry);
  nameEntry(context, entry, readable);
  return true;
}

// The time of the session: of its id or file name, else of the header of its file.
function recordMoment(
  context: ForwardContext,
  source: string,
  sessionId: string,
  cwd: string,
  fileName: string,
): number | undefined {
  const moment = createdMs(sessionId, fileName) ?? headerMs(context, source);
  if (moment !== undefined || exists(source)) return moment;
  // An interrupted run may have moved the file already: its header dates it.
  const placed = findProjectFile(context, context.treeRoot, cwd, sessionId, fileName);
  return placed === undefined ? undefined : headerMs(context, placed);
}

// !r of Python as JSON: a string in double quotes where Python puts single ones, a
// missing value as None. The message is a text golden does not compare.
function shown(value: unknown): string {
  return value === undefined ? "None" : JSON.stringify(value);
}

// glob("*.jsonl") of Python with is_file(), hidden names included. A missing directory or
// a file has none, while one that cannot be listed or searched stops the run: Python sees
// no files there and would rename the index over them.
function flatFiles(flatDir: string): string[] {
  try {
    return reading(flatDir, () => {
      if (!isDir(flatDir)) return [];
      return readdirSync(flatDir)
        .filter((name) => name.endsWith(SESSION_SUFFIX))
        .map((name) => join(flatDir, name))
        .sort(comparePaths)
        .filter((path) => isFile(path));
    });
  } catch (error) {
    if (!(error instanceof ReadError)) throw error;
    throw new Error(`cannot list ${flatDir}: ${error.reason}`, { cause: error });
  }
}

// PI WEB looks for the file of a record in the month of its summary, in the day that the
// time of the kept name gives, whatever the month and year of that time. A name without
// a time is searched in every day, so the day of the orphan is as good as any.
function dayDirOf(
  context: ForwardContext,
  entry: ArchiveEntry,
  slot: TreeSlot,
  keptName: string,
): string {
  const moment = keptName === "" ? undefined : createdMs(entry.sessionId, keptName);
  if (moment === undefined) return slot.dayDir;
  const named = TreeSlot.at(context.treeRoot, entry.cwd, moment);
  return join(slot.monthDir, basename(named.dayDir));
}

// A session file of the flat directory without an index record: its record comes from
// its header and is on disk before the file moves.
function forwardOrphan(
  context: ForwardContext,
  path: string,
  sessionDirs: ReadonlyMap<string, string>,
): void {
  const entry = entryFromFile(context, path, sessionDirs);
  if (entry === undefined) return;
  if (!sessionDirs.has(entry.cwd)) {
    context.warning(`${entry.originalPath} is only a guess of where ${path} came from`);
  }
  const moment = entryMoment(context, entry, path);
  if (moment === undefined) {
    context.problem(`cannot date session file ${path}`);
    return;
  }
  const slot = TreeSlot.at(context.treeRoot, entry.cwd, moment);
  const known = context.summaries
    .entries(slot.summary)
    .find((item) => item.sameSession(entry));
  // --reverse and PI WEB look for the file by the name of the original path it keeps.
  const keptName = known?.fileName ?? "";
  const name = keptName === "" ? basename(path) : keptName;
  const target = join(dayDirOf(context, entry, slot, keptName), name);
  if (known === undefined) {
    context.summaries.upsert(slot.summary, entry);
    context.flush();
  }
  if (!PLACED.has(place(context, path, target, entry.sessionId))) {
    if (known === undefined) context.summaries.remove(slot.summary, entry);
    return;
  }
  // A known record, as --reverse killed after its move leaves it, keeps where the session
  // came from and when it was archived. By the answer of the user; Python takes its guess.
  if (known !== undefined) {
    entry.originalPath = known.originalPath;
    entry.archivedAt = known.archivedAt;
  }
  context.summaries.upsert(slot.summary, entry);
  nameEntry(context, entry, exists(target) ? target : path);
  const done = `added ${name} that had no index record`;
  context.say(context.past(done, `add ${name} that has no index record`));
}

// After a run without problems the index is kept under the name migrated-<UTC> beside
// it; otherwise it keeps the records left for the next run.
function finishIndex(
  context: ForwardContext,
  indexPath: string,
  remaining: readonly Record<string, unknown>[],
): void {
  if (!exists(indexPath)) return;
  if (remaining.length > 0 || context.counts.get("problems") > 0) {
    const count = String(remaining.length);
    context.say(`${count} records stay in ${indexPath}, fix the problems, run again`);
    writeJson(context.say, indexPath, { sessions: remaining }, context.options.dryRun);
    return;
  }
  const migrated = freeName(`${indexPath}.migrated-${utcStamp()}`);
  if (context.options.dryRun) {
    context.say(`would rename ${indexPath} -> ${migrated}`);
    return;
  }
  moveFile(context, indexPath, migrated);
  removeDir(join(context.options.dataDir, FLAT_DIR_NAME));
}

// strftime("%Y%m%dT%H%M%SZ") of the current UTC time.
function utcStamp(): string {
  return `${new Date().toISOString().slice(0, 19).replaceAll(/[-:]/gu, "")}Z`;
}

// Python replaces an earlier index kept in the same second; by the answer of the user a
// taken name gets -2, -3 and so on instead.
function freeName(base: string): string {
  let candidate = base;
  for (let number = 2; exists(candidate); number += 1) {
    candidate = `${base}-${String(number)}`;
  }
  return candidate;
}
