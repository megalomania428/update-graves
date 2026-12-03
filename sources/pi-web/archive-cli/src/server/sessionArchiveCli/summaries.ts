import { basename, dirname } from "node:path";
import { SUMMARY_VERSION } from "../sessions/sessionArchiveStore.js";
import { canonicalCwd, comparePaths, exists, textOf } from "./common.js";
import type { Say } from "./converter.js";
import { ArchiveEntry, entryMoment } from "./entries.js";
import { removeFile } from "./fileMoves.js";
import { readJson, writeJson } from "./files.js";
import type { FileContext } from "./fileTimes.js";
import { isObject } from "./json.js";
import { SessionFile } from "./sessionFile.js";
import { isoMs } from "./time.js";

// The keys whose file name a record of the flat index names, in the order Python tries.
const RECORD_PATH_KEYS = ["archivePath", "originalPath"];

// A record that cannot be read stops the run: no record of the summary is skipped. The
// ValueError of Python is a RangeError, as in layoutMoment. Python takes a version true
// as 1, which no producer writes.
export function readSummary(path: string): ArchiveEntry[] {
  if (!exists(path)) return [];
  const data = readJson(path);
  if (!isObject(data)) throw new TypeError(`summary ${path} is not an object`);
  if (data["version"] !== SUMMARY_VERSION) {
    throw new RangeError(`unsupported summary version in ${path}`);
  }
  const sessions: unknown = data["sessions"];
  if (!Array.isArray(sessions)) throw new TypeError(`summary without sessions ${path}`);
  const items: readonly unknown[] = sessions;
  return items.map((item) => ArchiveEntry.fromSummary(item));
}

// The records of the old flat index as they are; items that are not objects are dropped
// without a word, as in Python.
export function readIndex(path: string): Record<string, unknown>[] {
  if (!exists(path)) return [];
  const data = readJson(path);
  const sessions: unknown = isObject(data) ? data["sessions"] : undefined;
  if (!Array.isArray(sessions)) throw new TypeError(`unsupported archive index ${path}`);
  const items: readonly unknown[] = sessions;
  return items.filter(isObject);
}

// basename keeps a last "." part that Path drops: "/s/." gives "." and not "s". No
// producer writes such a path.
export function recordFileName(record: Record<string, unknown>): string {
  for (const key of RECORD_PATH_KEYS) {
    const value = textOf(record[key]);
    if (value !== undefined && value !== "") return basename(value);
  }
  return "";
}

// int of Python takes true and refuses 1.0, which JSON.parse gives as 1. No producer
// writes either, so both are environment differences, as in ArchiveEntry.fromSummary.
export function recordCount(
  context: FileContext,
  record: Record<string, unknown>,
  path: string,
): number {
  const count = record["messageCount"];
  if (typeof count === "number" && Number.isInteger(count)) return count;
  return new SessionFile(context, path).messageCount;
}

// The directory of the original files per project cwd: the first record wins. dirname
// keeps the "//" and "." parts Path.parent drops, which no producer writes.
export function originalDirs(
  records: readonly Record<string, unknown>[],
): Map<string, string> {
  const dirs = new Map<string, string>();
  for (const record of records) {
    const cwd = textOf(record["cwd"]);
    const original = textOf(record["originalPath"]);
    if (cwd === undefined || cwd === "" || original === undefined || original === "") {
      continue;
    }
    const key = canonicalCwd(cwd);
    if (!dirs.has(key)) dirs.set(key, dirname(original));
  }
  return dirs;
}

// The record of the old flat index for a session file the reverse mode moves to target.
export function flatRecord(
  context: FileContext,
  entry: ArchiveEntry,
  readable: string,
  target: string,
): Record<string, unknown> {
  const moment = entryMoment(context, entry, readable);
  const record: Record<string, unknown> = {
    sessionId: entry.sessionId,
    cwd: entry.cwd,
    archivedAt: entry.archivedAt,
    originalPath: entry.originalPath,
    archivePath: target,
    created: moment === undefined ? entry.archivedAt : isoMs(moment),
    modified: entry.archivedAt,
    messageCount: entry.messageCount,
    firstMessage: new SessionFile(context, readable).firstUserText,
  };
  if (entry.name !== undefined && entry.name !== "") record["name"] = entry.name;
  if (entry.parentSessionPath !== undefined) {
    record["parentSessionPath"] = entry.parentSessionPath;
  }
  return record;
}

// The summaries a run reads and changes, written together by flush().
export class Summaries {
  // The records by summary path; a later step puts a summary from its backup here.
  // Paths are keys as they are, without the normalization of Python Path: callers
  // build them with join from treeRoot, so one summary is one key.
  readonly loaded = new Map<string, ArchiveEntry[]>();
  private readonly dirty = new Set<string>();
  private readonly added = new Set<string>();
  private readonly removed = new Map<string, ArchiveEntry[]>();

  constructor(
    private readonly say: Say,
    private readonly dryRun: boolean,
  ) {}

  // The list itself, not a copy, as in Python (M:1069-1072). upsert changes it in
  // place, remove puts a new one in loaded, so a caller that changes a summary while
  // walking gets a copy, as reverse_month of Python (M:3433).
  entries(path: string): ArchiveEntry[] {
    let entries = this.loaded.get(path);
    if (entries === undefined) {
      entries = readSummary(path);
      this.loaded.set(path, entries);
    }
    return entries;
  }

  upsert(path: string, entry: ArchiveEntry): void {
    const entries = this.entries(path);
    const index = entries.findIndex((current) => current.sameSession(entry));
    if (index === -1) entries.push(entry);
    else entries[index] = entry;
    this.dirty.add(path);
    this.added.add(path);
  }

  remove(path: string, entry: ArchiveEntry): void {
    const current = this.entries(path);
    const gone = current.filter((item) => item.sameSession(entry));
    this.removed.set(path, [...(this.removed.get(path) ?? []), ...gone]);
    this.loaded.set(path, current.filter((item) => !item.sameSession(entry)));
    this.dirty.add(path);
  }

  // Forgets the pending changes; the records in loaded stay as they are.
  discard(): void {
    this.dirty.clear();
    this.added.clear();
    this.removed.clear();
  }

  // The one place a summary is written: a test replaces it on an instance to fail the
  // write of one summary, as the Python tests patch write_json.
  write(path: string, entries: readonly ArchiveEntry[]): void {
    const data = {
      version: SUMMARY_VERSION,
      sessions: entries.map((item) => item.toSummary()),
    };
    writeJson(this.say, path, data, this.dryRun);
  }

  // A record is on disk in some summary at every moment: the summaries that gain
  // records go first, still with those they lose, then the final ones, the emptied last.
  // Returns the directories of the removed summaries.
  flush(): string[] {
    const paths = [...this.dirty].sort(comparePaths);
    const written = new Set<string>();
    const losing = paths.some((path) => (this.removed.get(path) ?? []).length > 0);
    if (!this.dryRun && losing) {
      for (const path of paths) {
        const entries = this.entries(path);
        if (!this.added.has(path) || entries.length === 0) continue;
        const lost = (this.removed.get(path) ?? []).filter(
          (item) => !entries.some((kept) => item.sameSession(kept)),
        );
        if (lost.length > 0) {
          this.write(path, [...entries, ...lost]);
        } else {
          this.write(path, entries);
          written.add(path);
        }
      }
    }
    for (const path of paths) {
      const entries = this.entries(path);
      if (entries.length > 0 && !written.has(path)) this.write(path, entries);
    }
    const emptied: string[] = [];
    for (const path of paths) {
      if (this.entries(path).length > 0) continue;
      if (this.dryRun) {
        this.say(`would remove ${path}`);
      } else {
        removeFile(path, { missingOk: true });
        emptied.push(dirname(path));
      }
    }
    this.discard();
    return emptied;
  }
}
