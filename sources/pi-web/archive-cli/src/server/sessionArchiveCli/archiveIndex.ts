import { basename, dirname, join, relative, sep } from "node:path";
import { SESSION_FILE_TIME_PATTERN } from "../sessions/sessionArchiveStore.js";
import { archiveFiles, isUnder, projectDirs, summaryFiles } from "./archiveDirs.js";
import { canonicalCwd, comparePaths, textOf } from "./common.js";
import { ReadError } from "./converter.js";
import type { ArchiveEntry, TreeSlot } from "./entries.js";
import { fileKey, readHeader, reading } from "./files.js";
import type { FileContext } from "./fileTimes.js";
import type { Summaries } from "./summaries.js";

const SESSION_SUFFIX = ".jsonl";

// A record with the summary it is in. entry is the object the summary holds, not a copy:
// --repair and --opencode change it in place and compare it with others.
export interface ArchiveRecord {
  readonly summary: string;
  readonly entry: ArchiveEntry;
}

// A session file whose header could not be read, with the system error text.
export interface ScanFailure {
  readonly path: string;
  readonly reason: string;
}

// The session files and summary records of the archive projects by session id. A Map
// keeps the order of a Python dict, where an object puts an id like "123" first.
export class ArchiveIndex {
  readonly files = new Map<string, string[]>();
  readonly headers = new Map<string, Readonly<Record<string, unknown>>>();
  // The files whose header has no session id.
  readonly unreadable: string[] = [];
  readonly failed: ScanFailure[] = [];
  readonly blocked = new Map<string, string>();
  readonly records = new Map<string, ArchiveRecord[]>();

  constructor(
    private readonly context: FileContext,
    private readonly treeRoot: string,
    private readonly summaries: Summaries,
  ) {}

  // Once per run, as in Python: a second scan would add every file and record again.
  // The scan only reads, so Ctrl+C may stop it before any project, file or summary.
  scan(): void {
    for (const projectDir of projectDirs(this.treeRoot)) {
      this.context.checkInterrupt();
      for (const path of archiveFiles(projectDir)) {
        this.context.checkInterrupt();
        const header = this.headerOf(path);
        if (header !== undefined) this.add(path, header);
      }
      for (const summary of this.summaryPaths(projectDir)) {
        this.context.checkInterrupt();
        for (const entry of this.summaries.entries(summary)) {
          appendTo(this.records, entry.sessionId, { summary, entry });
        }
      }
    }
    this.blockUnreadable();
  }

  add(path: string, header: Readonly<Record<string, unknown>>): void {
    const sessionId = textOf(header["id"]);
    if (sessionId === undefined || sessionId === "") {
      this.unreadable.push(path);
      return;
    }
    this.headers.set(path, header);
    appendTo(this.files, sessionId, path);
  }

  // The first part of a path in the tree. relative_to() of Python fails outside the tree,
  // where relative() would give "..".
  projectOf(path: string): string {
    if (!isUnder(path, this.treeRoot)) {
      throw new RangeError(`${path} is not in ${this.treeRoot}`);
    }
    const [first = ""] = relative(this.treeRoot, path).split(sep);
    return join(this.treeRoot, first);
  }

  // The record in the project of the file wins over one in another project.
  recordOf(sessionId: string, path: string): ArchiveRecord | undefined {
    const records = this.records.get(sessionId) ?? [];
    const project = this.projectOf(path);
    const near = records.filter((record) => isUnder(record.summary, project));
    return (near.length > 0 ? near : records)[0];
  }

  // A file without a readable header still makes the directory a project to report.
  hasContent(projectDir: string): boolean {
    const paths = [
      ...[...this.files.values()].flat(),
      ...this.unreadable,
      ...this.failed.map((failure) => failure.path),
      ...this.allRecords().map((record) => record.summary),
    ];
    return paths.some((path) => isUnder(path, projectDir));
  }

  cwdsIn(projectDir: string): Set<string> {
    const cwds = new Set<string>();
    for (const record of this.allRecords()) {
      if (isUnder(record.summary, projectDir)) cwds.add(record.entry.cwd);
    }
    for (const [path, header] of this.headers) {
      const cwd = textOf(header["cwd"]);
      if (cwd !== undefined && cwd !== "" && isUnder(path, projectDir)) {
        cwds.add(canonicalCwd(cwd));
      }
    }
    return cwds;
  }

  allRecords(): ArchiveRecord[] {
    return [...this.records.values()].flat();
  }

  // dirname keeps the "//" and "." parts Path.parent drops, which no producer writes.
  originDirs(): string[] {
    const origins = this.allRecords().map((record) => record.entry.originalPath);
    const dirs = new Set(origins.map((origin) => dirname(origin)));
    return [...dirs].sort(comparePaths);
  }

  // A header error of a file is its failure; Ctrl+C and other errors stop the scan. The
  // stat before the read gives a system error that reading() turns into a ReadError.
  private headerOf(path: string): Readonly<Record<string, unknown>> | undefined {
    try {
      return reading(path, () => readHeader(this.context, path));
    } catch (error) {
      if (!(error instanceof ReadError)) throw error;
      this.failed.push({ path, reason: error.reason });
      return undefined;
    }
  }

  // The sessions an unreadable file may hold: the records with its file name and the id
  // in its name, which is <time>_<id>.jsonl. The first such file of an id stays.
  private blockUnreadable(): void {
    const byName = new Map<string, Set<string>>();
    for (const record of this.allRecords()) {
      const name = fileKey(record.entry.fileName);
      const known = byName.get(name) ?? new Set<string>();
      known.add(record.entry.sessionId);
      byName.set(name, known);
    }
    for (const { path } of this.failed) {
      this.context.checkInterrupt();
      const name = fileKey(basename(path));
      const ids = new Set(byName.get(name));
      const match = SESSION_FILE_TIME_PATTERN.exec(name);
      if (match !== null && name.endsWith(SESSION_SUFFIX)) {
        ids.add(name.slice(match[0].length, -SESSION_SUFFIX.length));
      }
      for (const sessionId of ids) {
        if (!this.blocked.has(sessionId)) this.blocked.set(sessionId, path);
      }
    }
  }

  // A summary read before the scan counts too, as one restored from its backup only in
  // memory by a dry run. Both lists build paths with join, so one summary is one key.
  private summaryPaths(projectDir: string): string[] {
    const found = new Set(summaryFiles(projectDir));
    for (const path of this.summaries.loaded.keys()) {
      if (isUnder(path, projectDir)) found.add(path);
    }
    return [...found].sort(comparePaths);
  }
}

// The fields of a placement, which Python passes by name.
interface PlacementFields {
  readonly path: string;
  readonly cwd: string;
  readonly slot: TreeSlot;
  readonly entry: ArchiveEntry;
  readonly records: readonly ArchiveRecord[];
  readonly header: Readonly<Record<string, unknown>>;
}

// Where --repair puts an archived session file and its record.
export class Placement {
  readonly path: string;
  readonly cwd: string;
  readonly slot: TreeSlot;
  readonly entry: ArchiveEntry;
  readonly records: readonly ArchiveRecord[];
  readonly header: Readonly<Record<string, unknown>>;

  constructor(fields: PlacementFields) {
    this.path = fields.path;
    this.cwd = fields.cwd;
    this.slot = fields.slot;
    this.entry = fields.entry;
    this.records = fields.records;
    this.header = fields.header;
  }

  // The file keeps the name it has now, not the one of its record.
  get target(): string {
    return join(this.slot.dayDir, basename(this.path));
  }
}

// The original paths the records have after --repair and the ones they had before.
export class OriginMap {
  readonly moved = new Map<string, string>();
  readonly known = new Set<string>();
  readonly byName = new Map<string, string[]>();

  add(origin: string): void {
    if (this.known.has(origin)) return;
    this.known.add(origin);
    appendTo(this.byName, fileKey(basename(origin)), origin);
  }
}

function appendTo<T>(map: Map<string, T[]>, key: string, value: T): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
}
