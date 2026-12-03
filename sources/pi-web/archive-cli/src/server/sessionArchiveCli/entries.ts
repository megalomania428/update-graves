import { basename, join } from "node:path";
import { archiveDay, SUMMARY_FILE_NAME } from "../sessions/sessionArchiveStore.js";
import { childDirs, monthDirs } from "./archiveDirs.js";
import { canonicalCwd, exists, isFile, projectDirName, textOf } from "./common.js";
import { createdMs, headerMs, readHeader } from "./files.js";
import type { FileContext } from "./fileTimes.js";
import { isObject } from "./json.js";

// The fields of a record, which Python passes by name.
interface EntryFields {
  readonly sessionId: string;
  readonly cwd: string;
  readonly archivedAt: string;
  readonly originalPath: string;
  readonly messageCount: number;
  readonly name?: string | undefined;
  readonly parentSessionPath?: string | undefined;
}

// A moment the layout functions of the daemon may take. archiveDay, summaryPathFor and
// sessionFileTimestamp cut toISOString(), which gives the year 0 and six-digit years
// where datetime of Python fails: the rule agreed at step 024.
export function layoutMoment(momentMs: number): number {
  const year = new Date(momentMs).getUTCFullYear();
  if (!(year >= 1 && year <= 9999)) {
    throw new RangeError(`year ${String(year)} is out of range`);
  }
  return momentMs;
}

function requiredText(data: Record<string, unknown>, key: string): string {
  const value = data[key];
  if (typeof value !== "string") {
    throw new TypeError(`summary entry needs a string ${key}`);
  }
  return value;
}

// A record of summary.json. Its fields change in place: Summaries keeps the object, and
// later steps rename it or set its parent after the upsert.
export class ArchiveEntry {
  sessionId: string;
  cwd: string;
  archivedAt: string;
  originalPath: string;
  messageCount: number;
  name: string | undefined;
  parentSessionPath: string | undefined;

  constructor(fields: EntryFields) {
    this.sessionId = fields.sessionId;
    this.cwd = fields.cwd;
    this.archivedAt = fields.archivedAt;
    this.originalPath = fields.originalPath;
    this.messageCount = fields.messageCount;
    this.name = fields.name;
    this.parentSessionPath = fields.parentSessionPath;
  }

  static fromSummary(data: unknown): ArchiveEntry {
    if (!isObject(data)) throw new TypeError("summary entry must be an object");
    const count = data["messageCount"];
    // int of Python takes true and refuses 1.0, which JSON.parse gives as 1. No producer
    // writes either, so both are environment differences.
    if (typeof count !== "number" || !Number.isInteger(count)) {
      throw new TypeError("summary entry needs an integer messageCount");
    }
    return new ArchiveEntry({
      sessionId: requiredText(data, "sessionId"),
      cwd: canonicalCwd(requiredText(data, "cwd")),
      archivedAt: requiredText(data, "archivedAt"),
      originalPath: requiredText(data, "originalPath"),
      messageCount: count,
      name: textOf(data["name"]),
      parentSessionPath: textOf(data["parentSessionPath"]),
    });
  }

  // basename differs from Path.name on paths ending in "." or "..", which no
  // producer writes.
  get fileName(): string {
    return basename(this.originalPath);
  }

  toSummary(): Record<string, unknown> {
    const data: Record<string, unknown> = {
      sessionId: this.sessionId,
      cwd: this.cwd,
      archivedAt: this.archivedAt,
      originalPath: this.originalPath,
      messageCount: this.messageCount,
    };
    if (this.name !== undefined && this.name !== "") data["name"] = this.name;
    if (this.parentSessionPath !== undefined) {
      data["parentSessionPath"] = this.parentSessionPath;
    }
    return data;
  }

  sameSession(other: ArchiveEntry): boolean {
    return this.sessionId === other.sessionId && this.cwd === other.cwd;
  }

  // dataclasses.replace() of Python: a record to change while the summary keeps the old
  // one, which the comparison and the removal still read.
  copy(): ArchiveEntry {
    return new ArchiveEntry(this);
  }

  // == of the Python dataclass compares all seven fields: an empty name is not a missing
  // one.
  equals(other: ArchiveEntry): boolean {
    return (
      this.sessionId === other.sessionId &&
      this.cwd === other.cwd &&
      this.archivedAt === other.archivedAt &&
      this.originalPath === other.originalPath &&
      this.messageCount === other.messageCount &&
      this.name === other.name &&
      this.parentSessionPath === other.parentSessionPath
    );
  }
}

// The month and day directories of a session in the tree, laid out by the daemon.
export class TreeSlot {
  constructor(
    readonly monthDir: string,
    readonly dayDir: string,
  ) {}

  static at(root: string, cwd: string, momentMs: number): TreeSlot {
    const day = archiveDay(layoutMoment(momentMs));
    const monthDir = join(root, projectDirName(cwd), day.year, day.month);
    return new TreeSlot(monthDir, join(monthDir, day.day));
  }

  get summary(): string {
    return join(this.monthDir, SUMMARY_FILE_NAME);
  }
}

// The time of a session: of its id, else of the name its file has now, else of its
// header.
export function entryMoment(
  context: FileContext,
  entry: ArchiveEntry,
  path: string,
): number | undefined {
  return createdMs(entry.sessionId, basename(path)) ?? headerMs(context, path);
}

// A file of the session anywhere in the project tree, whatever month and day it is in.
export function findProjectFile(
  context: FileContext,
  treeRoot: string,
  cwd: string,
  sessionId: string,
  name: string,
): string | undefined {
  const ownId = (id: unknown): boolean => id === sessionId;
  for (const monthDir of monthDirs(join(treeRoot, projectDirName(cwd)))) {
    const found = namedFile(context, childDirs(monthDir), name, ownId);
    if (found !== undefined) return found;
  }
  return undefined;
}

// The file of a record in its month: the expected day, any day with the session's id, a
// same-named file without an id, the expected day first. With none, the path it would
// have: the expected day when that path is free, else the month itself.
export function entryFile(
  context: FileContext,
  monthDir: string,
  entry: ArchiveEntry,
): string {
  const name = entry.fileName;
  const ownId = (id: unknown): boolean => id === entry.sessionId;
  const moment = createdMs(entry.sessionId, name);
  const day = moment === undefined ? undefined : archiveDay(layoutMoment(moment)).day;
  const expected = day === undefined ? undefined : join(monthDir, day);
  const first = expected === undefined ? [] : [expected];
  const own = namedFile(context, first, name, ownId);
  if (own !== undefined) return own;
  const dayDirs = childDirs(monthDir);
  const found =
    namedFile(context, dayDirs, name, ownId) ??
    namedFile(context, [...first, ...dayDirs], name, withoutId);
  if (found !== undefined) return found;
  const free = expected === undefined ? undefined : join(expected, name);
  return free === undefined || exists(free) ? join(monthDir, name) : free;
}

// An empty or broken first line has no id either, as an id of null.
function withoutId(id: unknown): boolean {
  return id === undefined || id === null;
}

// The first file of this name in the day directories whose header id passes the test.
function namedFile(
  context: FileContext,
  dayDirs: readonly string[],
  name: string,
  accepts: (id: unknown) => boolean,
): string | undefined {
  for (const dayDir of dayDirs) {
    const candidate = join(dayDir, name);
    if (isFile(candidate) && accepts(readHeader(context, candidate)["id"])) {
      return candidate;
    }
  }
  return undefined;
}
