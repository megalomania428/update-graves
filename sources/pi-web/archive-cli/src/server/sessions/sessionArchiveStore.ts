import { randomUUID } from "node:crypto";
import { constants, type Dirent, type Stats } from "node:fs";
import { access, appendFile, chmod, copyFile, link, mkdir, open, readdir, readFile, rename, rmdir, stat, truncate, unlink, utimes, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { piWebDataDir } from "../../config.js";
import { canonicalizeStoredCwd } from "../workingDirectory.js";

export interface ArchiveSessionInput {
  sessionId: string;
  cwd: string;
  path: string;
  created: string;
  modified: string;
  messageCount: number;
  firstMessage: string;
  name?: string;
  parentSessionPath?: string;
}

export interface ArchivedSessionRecord {
  sessionId: string;
  cwd: string;
  archivedAt: string;
  originalPath?: string;
  archivePath?: string;
  created?: string;
  modified?: string;
  messageCount?: number;
  firstMessage?: string;
  name?: string;
  parentSessionPath?: string;
}

/** An archived session file found from its id and cwd. */
export interface ArchivedSessionLocation {
  sessionId: string;
  cwd: string;
  archivePath: string;
}

/** Archives are laid out per project, so an archived session is identified by its id and cwd. */
export interface ArchivedSessionRef {
  sessionId: string;
  cwd: string;
}

/** A session of a batch delete whose archive file could not be removed. */
export interface ArchivedDeleteFailure {
  sessionId: string;
  error: string;
}

/** Outcome of a batch delete: the deleted sessions and the ones that failed. */
export interface ArchivedDeleteResult {
  deletedSessionIds: string[];
  failures: ArchivedDeleteFailure[];
}

/** One session of a monthly `summary.json`; the archive file path and the API-only fields are derived. */
interface SummaryEntry {
  sessionId: string;
  cwd: string;
  archivedAt: string;
  originalPath: string;
  messageCount: number;
  name?: string;
  parentSessionPath?: string;
}

interface CachedSummary {
  ino: number;
  size: number;
  mtimeMs: number;
  entries: readonly SummaryEntry[];
}

/** A summary entry with its summary file, the summary's entries and the archived session file. */
interface FoundSummaryEntry {
  entry: SummaryEntry;
  entries: readonly SummaryEntry[];
  summaryPath: string;
  archivePath: string;
}

/** A session file placed at its new path whose old path is not removed yet. */
interface PendingMove {
  source: string;
  destination: string;
  /** Source stats taken before copying; unset for a hard link, which shares the data. */
  copiedFrom?: Stats;
  /** The topmost directory created for `destination` outside the archive, whose entry must be flushed too. */
  createdDir?: string;
}

/** The old path of a placed file renamed aside until the operation is committed. */
interface ParkedSource {
  move: PendingMove;
  parkedPath: string;
}

/** One session of a batch delete. */
interface DeleteItem {
  sessionId: string;
  entry: SummaryEntry;
  archivePath: string;
}

/** The sessions of a batch delete that share one summary, and that summary's entries. */
interface DeleteGroup {
  entries: readonly SummaryEntry[];
  items: DeleteItem[];
}

export interface ArchiveDay {
  year: string;
  month: string;
  day: string;
}

export const SUMMARY_FILE_NAME = "summary.json";
export const SUMMARY_VERSION = 1;
export const UUID_V7_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** pi names session files `<ISO time with - instead of : and .>_<session id>.jsonl`. */
export const SESSION_FILE_TIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z_/;
export const YEAR_DIR_PATTERN = /^\d{4}$/;
export const MONTH_DIR_PATTERN = /^\d{2}$/;
const HEADER_READ_BYTES = 64 * 1024;
export const ENTRY_ID_ATTEMPTS = 100;
const COPY_CHUNK_BYTES = 1024 * 1024;
/** `link()` failures meaning another filesystem or one without hard links: copy instead. */
export const LINK_FALLBACK_CODES: ReadonlySet<string> = new Set(["EXDEV", "EPERM", "ENOTSUP"]);
export const DIR_SYNC_UNSUPPORTED_CODES: ReadonlySet<string> = new Set(["EISDIR", "EPERM", "EINVAL"]);
const REPAIR_HINT = "stop PI WEB and run the release asset pi-web-convert-session-archive-<version>.py with --repair";

export function defaultSessionArchiveRootDir(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): string {
  return join(piWebDataDir(env, cwd), "archived-projects");
}

/**
 * Archive tree `<root>/<project>/YYYY/MM/DD/<session file>` with one
 * `YYYY/MM/summary.json` per project month. The project directory is the cwd
 * encoded like pi session directories without the leading `--`, and the day is
 * the UTC creation time of the session. Session files are only moved; renaming
 * appends a pi `session_info` entry. A move places the file at its new path,
 * writes the summaries next to hard-linked backups, renames the old paths
 * aside and only then removes them, so a failure on any step undoes the whole
 * operation with renames that need no free space.
 */
export class SessionArchiveStore {
  private operationQueue: Promise<void> = Promise.resolve();
  private readonly summaryCache = new Map<string, CachedSummary>();

  constructor(private readonly rootDir = defaultSessionArchiveRootDir()) {}

  /** Archived sessions of one project, or of every project when `cwd` is omitted. */
  async list(cwd?: string): Promise<ArchivedSessionRecord[]> {
    const canonicalCwd = cwd === undefined ? undefined : canonicalizeStoredCwd(cwd);
    const projectDirs = canonicalCwd === undefined ? await this.projectDirs() : [this.projectDir(canonicalCwd)];
    const records: ArchivedSessionRecord[] = [];
    for (const projectDir of projectDirs) {
      for (const summaryPath of await summaryPaths(projectDir)) {
        for (const entry of await this.readSummary(summaryPath)) {
          if (canonicalCwd !== undefined && entry.cwd !== canonicalCwd) continue;
          const archivePath = await archivePathForEntry(entry, dirname(summaryPath));
          records.push(recordFromEntry(entry, archivePath, await entryCreatedMs(entry, archivePath)));
        }
      }
    }
    return records;
  }

  /**
   * Find an archived session by id and cwd. A full UUIDv7 id is looked up in
   * its project day directory without reading summaries, so the frequent
   * "is this session archived?" miss stays cheap; other ids and id prefixes
   * are matched against the project's summaries.
   */
  async get(sessionId: string, cwd: string): Promise<ArchivedSessionLocation | undefined> {
    if (sessionId === "") return undefined;
    const canonicalCwd = canonicalizeStoredCwd(cwd);
    const createdMs = sessionCreatedAtMs(sessionId);
    if (createdMs !== undefined) {
      const archivePath = await this.findArchivedFile(sessionId, canonicalCwd, createdMs);
      return archivePath === undefined ? undefined : { sessionId, cwd: canonicalCwd, archivePath };
    }
    const records = await this.list(canonicalCwd);
    const record = records.find((candidate) => candidate.sessionId === sessionId)
      ?? (UUID_PATTERN.test(sessionId) ? undefined : records.find((candidate) => candidate.sessionId.startsWith(sessionId)));
    if (record?.archivePath === undefined) return undefined;
    return { sessionId: record.sessionId, cwd: record.cwd, archivePath: record.archivePath };
  }

  async isArchived(sessionId: string, cwd: string): Promise<boolean> {
    return (await this.get(sessionId, cwd)) !== undefined;
  }

  async archive(session: ArchiveSessionInput): Promise<ArchivedSessionRecord> {
    const [record] = await this.archiveMany([session]);
    if (record === undefined) throw new Error("Archive operation did not produce a record");
    return record;
  }

  async archiveMany(sessions: readonly ArchiveSessionInput[]): Promise<ArchivedSessionRecord[]> {
    if (sessions.length === 0) return [];
    for (const session of sessions) {
      if (canonicalizeStoredCwd(session.cwd) === "/") throw new Error(`Sessions of the filesystem root / cannot be archived: ${session.sessionId}`);
    }
    return this.exclusive(async () => {
      const edits = new Map<string, SummaryEntry[]>();
      const moves: PendingMove[] = [];
      const records: ArchivedSessionRecord[] = [];
      try {
        for (const session of sessions) records.push(await this.planArchive(session, edits, moves));
      } catch (error: unknown) {
        if (await this.discardMoves(moves)) throw error;
        throw incompleteUndoError(error);
      }
      await this.commitMoves(moves, edits);
      return records;
    });
  }

  async restore(sessionId: string, cwd: string): Promise<void> {
    await this.exclusive(async () => {
      const found = await this.findEntry(sessionId, cwd);
      if (found === undefined) throw new Error(`Archived session not found in its summary; ${REPAIR_HINT}`);
      const { entry } = found;
      if (await pathExists(entry.originalPath)) throw new Error(`Cannot restore archived session because a session already exists at ${entry.originalPath}; ${REPAIR_HINT}`);
      const createdDir = await mkdir(dirname(entry.originalPath), { recursive: true });
      const move = await placeFile(found.archivePath, entry.originalPath, false);
      if (createdDir !== undefined) move.createdDir = createdDir;
      await this.commitMoves([move], new Map([[found.summaryPath, found.entries.filter((candidate) => candidate !== entry)]]));
    });
  }

  async deleteArchived(sessionId: string, cwd: string): Promise<void> {
    const [failure] = (await this.deleteArchivedMany([{ sessionId, cwd }])).failures;
    if (failure !== undefined) throw new Error(failure.error);
  }

  /**
   * Delete archived sessions. Per summary the entries of the deleted sessions
   * leave the summary first and their files go second, so a summary never
   * names a missing file: a failed summary write keeps its sessions, and a file
   * that cannot be removed gets its entry back. When even that fails the file
   * stays without an entry for the conversion script `--repair`, and the
   * session's error names it. After a failed write the summary on disk decides,
   * as the write may have replaced it before failing: sessions it no longer
   * lists lose their files, the others are refused.
   */
  async deleteArchivedMany(refs: readonly ArchivedSessionRef[]): Promise<ArchivedDeleteResult> {
    if (refs.length === 0) return { deletedSessionIds: [], failures: [] };
    return this.exclusive(async () => {
      const groups = new Map<string, DeleteGroup>();
      const deletedIds = new Set<string>();
      const failures = new Map<string, string>();
      for (const ref of refs) {
        try {
          const found = await this.findEntry(ref.sessionId, ref.cwd);
          if (found === undefined) {
            failures.set(ref.sessionId, `Archived session not found in its summary; ${REPAIR_HINT}`);
            continue;
          }
          let group = groups.get(found.summaryPath);
          if (group === undefined) {
            group = { entries: [...found.entries], items: [] };
            groups.set(found.summaryPath, group);
          }
          if (group.items.some((item) => item.entry === found.entry)) continue;
          group.items.push({ sessionId: ref.sessionId, entry: found.entry, archivePath: found.archivePath });
        } catch (error: unknown) {
          failures.set(ref.sessionId, errorText(error));
        }
      }
      const fileDirs = new Set<string>();
      for (const [summaryPath, group] of groups) {
        const removed = new Set<SummaryEntry>(group.items.map((item) => item.entry));
        let items = group.items;
        let present: DeleteItem[] = [];
        try {
          await this.writeSummary(summaryPath, group.entries.filter((entry) => !removed.has(entry)));
        } catch (error: unknown) {
          // The replacement or removal may have happened before the failure: the disk decides.
          const onDisk = await this.summaryOnDisk(summaryPath);
          if (onDisk === undefined) {
            for (const item of group.items) failures.set(item.sessionId, `${errorText(error)}; ${REPAIR_HINT}`);
            continue;
          }
          present = group.items.filter((item) => onDisk.some((entry) => sameSession(entry, item.entry)));
          items = group.items.filter((item) => !present.includes(item));
          for (const item of present) failures.set(item.sessionId, errorText(error));
        }
        const kept: DeleteItem[] = [];
        for (const item of items) {
          try {
            await unlinkIfExists(item.archivePath);
            deletedIds.add(item.sessionId);
            fileDirs.add(dirname(item.archivePath));
          } catch (error: unknown) {
            failures.set(item.sessionId, errorText(error));
            kept.push(item);
          }
        }
        if (kept.length === 0) continue;
        const returned = [...kept, ...present];
        const restored = new Set<SummaryEntry>(returned.map((item) => item.entry));
        try {
          await this.writeSummary(summaryPath, group.entries.filter((entry) => !removed.has(entry) || restored.has(entry)));
        } catch {
          // The files stay without entries: `--repair` adds them back, so no data is lost.
          const onDisk = await this.summaryOnDisk(summaryPath);
          for (const item of returned) {
            if (onDisk?.some((entry) => sameSession(entry, item.entry)) === true) continue;
            failures.set(item.sessionId, `${failures.get(item.sessionId) ?? ""}; ${REPAIR_HINT}`);
          }
        }
      }
      for (const fileDir of fileDirs) await this.removeEmptyDirs(fileDir);
      const sessionIds = uniqueStrings(refs.map((ref) => ref.sessionId));
      return {
        deletedSessionIds: sessionIds.filter((sessionId) => deletedIds.has(sessionId)),
        failures: sessionIds.filter((sessionId) => failures.has(sessionId) && !deletedIds.has(sessionId)).map((sessionId) => ({ sessionId, error: failures.get(sessionId) ?? "" })),
      };
    });
  }

  /**
   * Name an archived session the way pi does: append a `session_info` entry to
   * its file, then mirror the name in the monthly summary. An empty name clears
   * the session name. Resolves to the stored name.
   */
  async rename(sessionId: string, cwd: string, name: string): Promise<string | undefined> {
    const sessionName = sanitizeSessionName(name);
    return this.exclusive(async () => {
      const found = await this.findEntry(sessionId, cwd);
      if (found === undefined) throw new Error(`Archived session not found in its summary; ${REPAIR_HINT}`);
      const { size } = await stat(found.archivePath);
      const renamed: SummaryEntry = { ...found.entry };
      delete renamed.name;
      if (sessionName !== "") renamed.name = sessionName;
      // An archive file has no other writer, so its undo is a truncate. The file goes first:
      // after a crash before the summary is written `--repair` takes the name from the file.
      const backup = await backupSummary(found.summaryPath);
      try {
        await appendSessionInfo(found.archivePath, sessionName);
        await syncFile(found.archivePath);
        await this.writeSummary(found.summaryPath, found.entries.map((entry) => entry === found.entry ? renamed : entry));
      } catch (error: unknown) {
        if (await this.undoRename(found.archivePath, size, found.summaryPath, backup)) throw error;
        throw incompleteUndoError(error);
      }
      if (backup !== undefined) await unlinkIfExists(backup).catch(() => undefined);
      return sessionName === "" ? undefined : sessionName;
    });
  }

  /** Cut an appended name entry off and put the previous summary back; resolves to false when that fails. */
  private async undoRename(archivePath: string, size: number, summaryPath: string, backup: string | undefined): Promise<boolean> {
    try {
      // A refused append (e.g. a read-only file) left nothing to cut off.
      if ((await stat(archivePath)).size !== size) await truncate(archivePath, size);
      if (backup === undefined) await unlinkIfExists(summaryPath);
      else await restoreSummary(backup, summaryPath);
      return true;
    } catch {
      return false;
    } finally {
      this.summaryCache.delete(summaryPath);
    }
  }

  /** Place one session file in the archive tree and stage its summary entry. */
  private async planArchive(session: ArchiveSessionInput, edits: Map<string, SummaryEntry[]>, moves: PendingMove[]): Promise<ArchivedSessionRecord> {
    const cwd = canonicalizeStoredCwd(session.cwd);
    const fileName = basename(session.path);
    if (fileName === "") throw new Error(`Session ${session.sessionId} has no session file`);
    const createdMs = await sessionCreatedMs(session, fileName);
    const day = archiveDay(createdMs ?? archiveFallbackTimeMs(session));
    const monthDir = join(this.projectDir(cwd), day.year, day.month);
    const summaryPath = join(monthDir, SUMMARY_FILE_NAME);
    const archivePath = join(monthDir, day.day, fileName);
    const isArchiveFile = resolve(session.path) === archivePath;
    if (isArchiveFile) {
      // A session opened from its archive file is archived already: nothing is written.
      const archived = (edits.get(summaryPath) ?? await this.readSummary(summaryPath)).find((entry) => entry.sessionId === session.sessionId && entry.cwd === cwd);
      if (archived !== undefined) return recordFromEntry(archived, archivePath, await entryCreatedMs(archived, archivePath));
      // Its original path is unknown here: the record of such a file is what `--repair` restores.
      throw new Error(`Cannot archive session ${session.sessionId}: ${archivePath} has no summary entry; ${REPAIR_HINT}`);
    }
    const entries = await this.summaryEdit(edits, summaryPath);
    const existingIndex = entries.findIndex((entry) => entry.sessionId === session.sessionId && entry.cwd === cwd);
    const existing = existingIndex === -1 ? undefined : entries[existingIndex];
    await mkdir(dirname(archivePath), { recursive: true });
    try {
      moves.push(await placeFile(session.path, archivePath, true));
    } catch (error: unknown) {
      await this.removeEmptyDirs(dirname(archivePath));
      if (!isNodeErrorWithCode(error, "EEXIST")) throw error;
      throw new Error(`Cannot archive session ${session.sessionId}: ${archivePath} already exists; ${REPAIR_HINT}`, { cause: error });
    }
    const entry: SummaryEntry = {
      sessionId: session.sessionId,
      cwd,
      archivedAt: existing?.archivedAt ?? new Date().toISOString(),
      originalPath: existing?.originalPath ?? session.path,
      messageCount: session.messageCount,
      ...(session.name === undefined || session.name === "" ? {} : { name: session.name }),
      ...(session.parentSessionPath === undefined ? {} : { parentSessionPath: session.parentSessionPath }),
    };
    if (existing === undefined) entries.push(entry);
    else entries[existingIndex] = entry;
    return recordFromEntry(entry, archivePath, createdMs);
  }

  private async findEntry(sessionId: string, cwd: string): Promise<FoundSummaryEntry | undefined> {
    const canonicalCwd = canonicalizeStoredCwd(cwd);
    const projectDir = this.projectDir(canonicalCwd);
    const createdMs = sessionCreatedAtMs(sessionId);
    const paths = createdMs === undefined ? await summaryPaths(projectDir) : [summaryPathFor(projectDir, createdMs)];
    for (const summaryPath of paths) {
      const entries = await this.readSummary(summaryPath);
      const entry = entries.find((candidate) => candidate.sessionId === sessionId && candidate.cwd === canonicalCwd);
      if (entry !== undefined) return { entry, entries, summaryPath, archivePath: await archivePathForEntry(entry, dirname(summaryPath)) };
    }
    return undefined;
  }

  private async findArchivedFile(sessionId: string, cwd: string, createdMs: number): Promise<string | undefined> {
    const day = archiveDay(createdMs);
    const dayDir = join(this.projectDir(cwd), day.year, day.month, day.day);
    const standardPath = join(dayDir, `${sessionFileTimestamp(createdMs)}_${sessionId}.jsonl`);
    if (await isSessionFileOf(standardPath, sessionId, cwd)) return standardPath;
    // pi takes the file name time a few milliseconds after the UUIDv7 time.
    const suffix = `_${sessionId}.jsonl`;
    for (const name of await readFileNames(dayDir)) {
      const candidate = join(dayDir, name);
      if (name.endsWith(suffix) && candidate !== standardPath && await isSessionFileOf(candidate, sessionId, cwd)) return candidate;
    }
    return undefined;
  }

  private projectDir(cwd: string): string {
    return join(this.rootDir, archiveProjectDirName(cwd));
  }

  private async projectDirs(): Promise<string[]> {
    return (await readDirNames(this.rootDir)).map((name) => join(this.rootDir, name));
  }

  private async readSummary(path: string): Promise<readonly SummaryEntry[]> {
    let stats: Stats;
    try {
      stats = await stat(path);
    } catch (error: unknown) {
      if (!isNodeErrorWithCode(error, "ENOENT")) throw error;
      this.summaryCache.delete(path);
      return [];
    }
    const cached = this.summaryCache.get(path);
    if (cached?.ino === stats.ino && cached.size === stats.size && cached.mtimeMs === stats.mtimeMs) return cached.entries;
    const value: unknown = JSON.parse(await readFile(path, "utf8"));
    const entries = parseSummaryFile(value, path);
    this.summaryCache.set(path, { ino: stats.ino, size: stats.size, mtimeMs: stats.mtimeMs, entries });
    return entries;
  }

  /** The summary as it is on disk now, past the cache; undefined when it cannot be read. */
  private async summaryOnDisk(path: string): Promise<readonly SummaryEntry[] | undefined> {
    this.summaryCache.delete(path);
    try {
      return await this.readSummary(path);
    } catch {
      return undefined;
    }
  }

  private async summaryEdit(edits: Map<string, SummaryEntry[]>, path: string): Promise<SummaryEntry[]> {
    const current = edits.get(path);
    if (current !== undefined) return current;
    const entries = [...await this.readSummary(path)];
    edits.set(path, entries);
    return entries;
  }

  private async writeSummaries(edits: ReadonlyMap<string, readonly SummaryEntry[]>): Promise<void> {
    for (const [path, entries] of edits) await this.writeSummary(path, entries);
  }

  /**
   * Finish moves whose files are placed: flush them, write the summaries, then remove the
   * old paths. A failure undoes every move, so the sessions stay where they were.
   */
  private async commitMoves(moves: readonly PendingMove[], edits: ReadonlyMap<string, readonly SummaryEntry[]>): Promise<void> {
    // Summary path to its backup, or to undefined when the month had no summary.
    const backups = new Map<string, string | undefined>();
    const parked: ParkedSource[] = [];
    try {
      // A summary never names a file that a power loss could still take away.
      await this.syncPlacedFiles(moves);
      for (const [path, entries] of edits) {
        backups.set(path, await backupSummary(path));
        await this.writeSummary(path, entries);
      }
      for (const move of moves) parked.push({ move, parkedPath: await parkSource(move.source) });
      for (const source of parked) await assertCopiedSourceUnchanged(source);
    } catch (error: unknown) {
      if (await this.undoMoves(moves, parked, backups)) throw error;
      throw incompleteUndoError(error);
    }
    // Committed: a parked path left by a failed unlink is a duplicate of the placed file.
    for (const { parkedPath } of parked) await unlink(parkedPath).catch(() => undefined);
    for (const [path, backup] of backups) {
      if (backup !== undefined) await unlinkIfExists(backup).catch(() => undefined);
      await this.removeEmptyDirs(dirname(path));
    }
    for (const move of moves) await this.removeEmptyDirs(dirname(move.source));
  }

  /** Flush placed files and every directory up to the archive root, so they survive a power loss before the old names go. */
  private async syncPlacedFiles(moves: readonly PendingMove[]): Promise<void> {
    const dirs = new Set<string>();
    for (const move of moves) {
      // A hard link shares the inode of a file pi may have just written.
      await syncFile(move.destination);
      let dir = dirname(move.destination);
      dirs.add(dir);
      while (dir.startsWith(`${this.rootDir}${sep}`)) {
        dir = dirname(dir);
        dirs.add(dir);
      }
      if (dir === this.rootDir) dirs.add(dirname(dir));
      if (move.createdDir !== undefined) {
        // Directories created outside the archive, e.g. a missing pi session directory on restore.
        for (let created = dirname(move.destination); created.startsWith(move.createdDir); created = dirname(created)) dirs.add(dirname(created));
      }
    }
    for (const dir of dirs) await syncDir(dir);
  }

  /**
   * Undo a failed commit: parked old paths go back by a hard link and removal
   * of the parked name, which never replaces a file (on a filesystem without
   * hard links by an exclusive copy to the old path, which needs free space),
   * summary backups replace the summaries and the placed files are dropped.
   * Resolves to false when a step fails: the undo then stops where every
   * summary entry still has its file and every other file is a copy kept next
   * to its original, which the conversion script `--repair` resolves.
   */
  private async undoMoves(moves: readonly PendingMove[], parked: readonly ParkedSource[], backups: ReadonlyMap<string, string | undefined>): Promise<boolean> {
    let complete = true;
    for (const { move, parkedPath } of parked) {
      try {
        await moveWithoutReplacing(parkedPath, move.source);
      } catch {
        complete = false;
      }
    }
    if (!complete) return false;
    for (const [path, backup] of backups) {
      try {
        if (backup === undefined) await unlinkIfExists(path);
        else await restoreSummary(backup, path);
      } catch {
        complete = false;
      }
      this.summaryCache.delete(path);
    }
    if (!complete) return false;
    return this.discardMoves(moves);
  }

  /** Drop placed files of moves whose old paths are in place; resolves to false when one is kept. */
  private async discardMoves(moves: readonly PendingMove[]): Promise<boolean> {
    let complete = true;
    for (const move of moves) {
      try {
        // Without its old path the placed file is the only copy left.
        if (!await pathExists(move.source)) throw new Error(`Session file ${move.source} is missing`);
        await unlinkIfExists(move.destination);
      } catch {
        complete = false;
        continue;
      }
      await this.removeEmptyDirs(dirname(move.destination));
    }
    return complete;
  }

  /** Atomically replace a summary; the last entry leaving a month removes the summary and empty directories. */
  private async writeSummary(path: string, entries: readonly SummaryEntry[]): Promise<void> {
    if (entries.length === 0) {
      await unlinkIfExists(path);
      this.summaryCache.delete(path);
      await syncDir(dirname(path));
      await this.removeEmptyDirs(dirname(path));
      return;
    }
    await mkdir(dirname(path), { recursive: true });
    const tempPath = join(dirname(path), `.${SUMMARY_FILE_NAME}.${String(process.pid)}.${Date.now().toString()}.${randomUUID()}.tmp`);
    try {
      await writeFile(tempPath, `${JSON.stringify({ version: SUMMARY_VERSION, sessions: entries }, null, 2)}\n`, "utf8");
      await syncFile(tempPath);
      await rename(tempPath, path);
      await syncDir(dirname(path));
    } catch (error: unknown) {
      await unlink(tempPath).catch(() => undefined);
      throw error;
    }
    const stats = await stat(path);
    this.summaryCache.set(path, { ino: stats.ino, size: stats.size, mtimeMs: stats.mtimeMs, entries: [...entries] });
  }

  /** Remove `dir` and its parents below the archive root while they are empty. */
  private async removeEmptyDirs(dir: string): Promise<void> {
    let current = dir;
    while (current.startsWith(`${this.rootDir}${sep}`)) {
      try {
        await rmdir(current);
      } catch (error: unknown) {
        if (!isNodeErrorWithCode(error, "ENOENT")) return;
      }
      current = dirname(current);
    }
  }

  private async exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.operationQueue;
    let release = (): void => undefined;
    this.operationQueue = new Promise<void>((resolve) => { release = resolve; });
    await previous.catch(() => undefined);
    try {
      return await operation();
    } finally {
      release();
    }
  }
}

export function archiveProjectDirName(cwd: string): string {
  return `${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
}

/** Session creation time: from a UUIDv7 id, else from a pi session file name. */
export function sessionCreatedAtMs(sessionId: string, fileName?: string): number | undefined {
  if (UUID_V7_PATTERN.test(sessionId)) return Number.parseInt(`${sessionId.slice(0, 8)}${sessionId.slice(9, 13)}`, 16);
  const match = fileName === undefined ? null : SESSION_FILE_TIME_PATTERN.exec(fileName);
  if (match === null) return undefined;
  const [, year, month, day, hour, minute, second, millisecond] = match;
  return Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second), Number(millisecond));
}

async function sessionCreatedMs(session: ArchiveSessionInput, fileName: string): Promise<number | undefined> {
  return sessionCreatedAtMs(session.sessionId, fileName) ?? await readHeaderTimestampMs(session.path);
}

/** Creation time of an archived session: from its id or file name, else from its header. */
async function entryCreatedMs(entry: SummaryEntry, archivePath: string): Promise<number | undefined> {
  return sessionCreatedAtMs(entry.sessionId, basename(entry.originalPath)) ?? await readHeaderTimestampMs(archivePath);
}

function archiveFallbackTimeMs(session: ArchiveSessionInput): number {
  const created = Date.parse(session.created);
  return Number.isNaN(created) ? Date.now() : created;
}

export function archiveDay(timeMs: number): ArchiveDay {
  const iso = new Date(timeMs).toISOString();
  return { year: iso.slice(0, 4), month: iso.slice(5, 7), day: iso.slice(8, 10) };
}

export function sessionFileTimestamp(timeMs: number): string {
  return new Date(timeMs).toISOString().replace(/[:.]/g, "-");
}

export function summaryPathFor(projectDir: string, createdMs: number): string {
  const day = archiveDay(createdMs);
  return join(projectDir, day.year, day.month, SUMMARY_FILE_NAME);
}

async function summaryPaths(projectDir: string): Promise<string[]> {
  const paths: string[] = [];
  for (const year of await readDirNames(projectDir)) {
    if (!YEAR_DIR_PATTERN.test(year)) continue;
    for (const month of await readDirNames(join(projectDir, year))) {
      if (MONTH_DIR_PATTERN.test(month)) paths.push(join(projectDir, year, month, SUMMARY_FILE_NAME));
    }
  }
  return paths;
}

async function archivePathForEntry(entry: SummaryEntry, monthDir: string): Promise<string> {
  const fileName = basename(entry.originalPath);
  const createdMs = sessionCreatedAtMs(entry.sessionId, fileName);
  if (createdMs !== undefined) return join(monthDir, archiveDay(createdMs).day, fileName);
  for (const day of await readDirNames(monthDir)) {
    const candidate = join(monthDir, day, fileName);
    if (await pathExists(candidate)) return candidate;
  }
  return join(monthDir, fileName);
}

function recordFromEntry(entry: SummaryEntry, archivePath: string, createdMs: number | undefined): ArchivedSessionRecord {
  return {
    sessionId: entry.sessionId,
    cwd: entry.cwd,
    archivedAt: entry.archivedAt,
    originalPath: entry.originalPath,
    archivePath,
    created: createdMs === undefined ? entry.archivedAt : new Date(createdMs).toISOString(),
    modified: entry.archivedAt,
    messageCount: entry.messageCount,
    firstMessage: "",
    ...(entry.name === undefined ? {} : { name: entry.name }),
    ...(entry.parentSessionPath === undefined ? {} : { parentSessionPath: entry.parentSessionPath }),
  };
}

/** Whether `path` is a session file whose header names `sessionId` and `cwd`: project directory and file names can mislead, session headers cannot. */
async function isSessionFileOf(path: string, sessionId: string, cwd: string): Promise<boolean> {
  let stats: Stats;
  try {
    stats = await stat(path);
  } catch (error: unknown) {
    if (isNodeErrorWithCode(error, "ENOENT") || isNodeErrorWithCode(error, "ENOTDIR")) return false;
    throw error;
  }
  if (!stats.isFile()) return false;
  const header = await readHeader(path);
  const headerCwd = header?.["cwd"];
  return header?.["id"] === sessionId && typeof headerCwd === "string" && canonicalizeStoredCwd(headerCwd) === cwd;
}

async function readHeader(path: string): Promise<Record<string, unknown> | undefined> {
  try {
    const handle = await open(path, "r");
    try {
      const buffer = Buffer.alloc(HEADER_READ_BYTES);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const text = buffer.subarray(0, bytesRead).toString("utf8");
      const newline = text.indexOf("\n");
      const value: unknown = JSON.parse(newline === -1 ? text : text.slice(0, newline));
      return isRecord(value) ? value : undefined;
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}

async function readHeaderTimestampMs(path: string): Promise<number | undefined> {
  const timestamp = (await readHeader(path))?.["timestamp"];
  if (typeof timestamp !== "string") return undefined;
  const time = Date.parse(timestamp);
  return Number.isNaN(time) ? undefined : time;
}

/** Same normalization as pi `appendSessionInfo`. */
function sanitizeSessionName(name: string): string {
  return name.replace(/[\r\n]+/g, " ").trim();
}

/** Append `{"type":"session_info","id","parentId","timestamp","name"}` like pi `appendSessionInfo`. */
async function appendSessionInfo(path: string, name: string): Promise<void> {
  const text = await readFile(path, "utf8");
  const ids = new Set<string>();
  let lastId: string | null = null;
  for (const line of text.split("\n")) {
    const value = parseJsonLine(line);
    if (value === undefined || value["type"] === "session") continue;
    const id = value["id"];
    if (typeof id !== "string") continue;
    ids.add(id);
    lastId = id;
  }
  const entry = { type: "session_info", id: uniqueEntryId(ids), parentId: lastId, timestamp: new Date().toISOString(), name };
  const separator = text === "" || text.endsWith("\n") ? "" : "\n";
  await appendFile(path, `${separator}${JSON.stringify(entry)}\n`, "utf8");
}

function parseJsonLine(line: string): Record<string, unknown> | undefined {
  if (line.trim() === "") return undefined;
  try {
    const value: unknown = JSON.parse(line);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** pi entry ids: the first 8 hex digits of a random UUID, unique within the file. */
export function uniqueEntryId(ids: ReadonlySet<string>): string {
  for (let attempt = 0; attempt < ENTRY_ID_ATTEMPTS; attempt += 1) {
    const id = randomUUID().slice(0, 8);
    if (!ids.has(id)) return id;
  }
  return randomUUID();
}

/** Make `destination` a hard link to `source`, or an exclusive copy keeping the file times; never overwrites. */
async function placeFile(source: string, destination: string, insideArchive: boolean): Promise<PendingMove> {
  try {
    await link(source, destination);
    return { source, destination };
  } catch (error: unknown) {
    if (!isLinkFallbackError(error)) throw error;
  }
  const copiedFrom = await stat(source);
  // A copy appears at its path only when complete; a crash leaves a hidden `.copying` file.
  const tempPath = join(dirname(destination), `.${basename(destination)}.${randomUUID()}.copying`);
  try {
    await copyFile(source, tempPath, constants.COPYFILE_EXCL);
    await utimes(tempPath, copiedFrom.atime, copiedFrom.mtime);
    // The source goes away once the operation commits, so the copy must be on disk first.
    await syncFile(tempPath);
    if (insideArchive) await renameIntoArchive(tempPath, destination);
    else await moveWithoutReplacing(tempPath, destination);
  } finally {
    await unlinkIfExists(tempPath).catch(() => undefined);
  }
  return { source, destination, copiedFrom };
}

/** Rename the old path of a placed file aside: pi appends by path, so from then on it writes a new file instead. */
async function parkSource(source: string): Promise<string> {
  const parkedPath = `${source}.${randomUUID()}.moving`;
  await rename(source, parkedPath);
  return parkedPath;
}

/** A copied source must not have changed since the copy, or the archive would miss its newer entries. */
async function assertCopiedSourceUnchanged({ move, parkedPath }: ParkedSource): Promise<void> {
  if (move.copiedFrom === undefined) return;
  const current = await stat(parkedPath);
  if (current.size !== move.copiedFrom.size || current.mtimeMs !== move.copiedFrom.mtimeMs) throw new Error(`Session file ${move.source} changed while it was being moved`);
}

/** Like `moveWithoutReplacing`, but a rename after a check is enough without hard links: only PI WEB writes the archive, under its lock. */
async function renameIntoArchive(from: string, to: string): Promise<void> {
  try {
    await link(from, to);
  } catch (error: unknown) {
    if (!isLinkFallbackError(error)) throw error;
    if (await pathExists(to)) throw Object.assign(new Error(`${to} already exists`), { code: "EEXIST" });
    await rename(from, to);
  }
}

/** Rename `from` to `to` failing with EEXIST instead of replacing a file at `to`, e.g. one pi created meanwhile. */
async function moveWithoutReplacing(from: string, to: string): Promise<void> {
  try {
    await link(from, to);
  } catch (error: unknown) {
    if (!isLinkFallbackError(error)) throw error;
    // Without hard links only an exclusive copy never replaces a file; it needs free space.
    await copyExclusively(from, to);
  }
  await unlink(from).catch(() => undefined);
}

/** Copy `from` into a file this call creates exclusively, keeping mode and times; on a failure only that file is removed. */
async function copyExclusively(from: string, to: string): Promise<void> {
  const source = await open(from, "r");
  try {
    const times = await source.stat();
    const target = await open(to, "wx", times.mode & 0o777);
    let created: Stats | undefined;
    let copied = 0;
    let failed = false;
    let failure: unknown;
    try {
      created = await target.stat();
      const buffer = Buffer.allocUnsafe(COPY_CHUNK_BYTES);
      for (;;) {
        const { bytesRead } = await source.read(buffer, 0, buffer.length, null);
        if (bytesRead === 0) break;
        let written = 0;
        while (written < bytesRead) {
          const { bytesWritten } = await target.write(buffer, written, bytesRead - written);
          written += bytesWritten;
          copied += bytesWritten;
        }
      }
      await target.chmod(times.mode & 0o777);
      await target.utimes(times.atime, times.mtime);
      await target.sync();
    } catch (error: unknown) {
      failed = true;
      failure = error;
      created ??= await target.stat().catch(() => undefined);
    }
    try {
      await target.close();
    } catch (error: unknown) {
      if (!failed) {
        failed = true;
        failure = error;
      }
    }
    if (failed) throw await dropOwnCopy(to, created, copied, failure);
  } finally {
    // A descriptor opened only for reading cannot change the copy, so its close failure is no failure of the copy.
    await source.close().catch(() => undefined);
  }
}

/** Remove the file a failed copy created, unless it cannot be shown to be that file untouched; resolves to the error to throw. */
async function dropOwnCopy(path: string, created: Stats | undefined, copied: number, cause: unknown): Promise<unknown> {
  const left = (reason: string): Error => {
    const message = cause instanceof Error ? cause.message : String(cause);
    return new Error(`${message}; ${reason}: a file stays at ${path}`, { cause });
  };
  let current: Stats | undefined;
  try {
    current = await stat(path);
  } catch (error: unknown) {
    // Only a missing file is known to be gone; any other refusal leaves a file of unknown state.
    if (!isNodeErrorWithCode(error, "ENOENT")) return left("its state could not be determined");
  }
  if (created === undefined) return current === undefined ? cause : left("its owner could not be determined");
  // The name may belong to another file by now: drop it only when it is the one created here.
  if (current?.ino !== created.ino || current.dev !== created.dev) return cause;
  // More bytes than this call wrote mean another process appended to the file.
  if (current.size !== copied) return left("it holds data this copy did not write");
  try {
    await unlink(path);
  } catch (error: unknown) {
    if (!isNodeErrorWithCode(error, "ENOENT")) return left("it could not be removed");
  }
  return cause;
}

/** Flush a file written by this process to disk before a step that relies on it. */
async function syncFile(path: string): Promise<void> {
  // Windows flushes only handles open for writing; nothing is written through this one.
  const handle = await open(path, "r+").catch(async (error: unknown) => {
    if (!isNodeErrorWithCode(error, "EISDIR") && !isNodeErrorWithCode(error, "EACCES") && !isNodeErrorWithCode(error, "EPERM")) throw error;
    // POSIX flushes a read-only file through a read-only handle as well.
    if (process.platform !== "win32") return open(path, "r");
    // Windows: the read-only attribute is lifted for the open and put back.
    const { mode } = await stat(path);
    await chmod(path, mode | 0o200);
    try {
      return await open(path, "r+");
    } finally {
      await chmod(path, mode);
    }
  });
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Flush the entries of a directory; platforms that cannot open or flush a directory skip it. */
async function syncDir(dir: string): Promise<void> {
  try {
    await syncFile(dir);
  } catch (error: unknown) {
    if (!(error instanceof Error && "code" in error && typeof error.code === "string" && DIR_SYNC_UNSUPPORTED_CODES.has(error.code))) throw error;
  }
}

/** Put a summary backup back; a hard link to the unchanged summary is only removed, as rename onto the same file keeps both names. */
async function restoreSummary(backup: string, path: string): Promise<void> {
  const [backupStats, current] = await Promise.all([stat(backup), stat(path).catch(() => undefined)]);
  if (current?.ino === backupStats.ino && current.dev === backupStats.dev) await unlink(backup);
  else await rename(backup, path);
}

/** Keep the current summary as a hidden hard link, or a copy without hard links, so an undo needs no free space. */
async function backupSummary(path: string): Promise<string | undefined> {
  const backupPath = join(dirname(path), `.${SUMMARY_FILE_NAME}.${randomUUID()}.previous`);
  try {
    await link(path, backupPath);
  } catch (error: unknown) {
    if (isNodeErrorWithCode(error, "ENOENT")) return undefined;
    if (!isLinkFallbackError(error)) throw error;
    try {
      await copyFile(path, backupPath, constants.COPYFILE_EXCL);
    } catch (copyError: unknown) {
      if (isNodeErrorWithCode(copyError, "ENOENT")) return undefined;
      throw copyError;
    }
  }
  return backupPath;
}

function incompleteUndoError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  return new Error(`${message}; undoing the operation failed too, ${REPAIR_HINT}`, { cause: error });
}

function isLinkFallbackError(error: unknown): boolean {
  return error instanceof Error && "code" in error && typeof error.code === "string" && LINK_FALLBACK_CODES.has(error.code);
}

async function readEntries(dir: string): Promise<Dirent[]> {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch (error: unknown) {
    if (isNodeErrorWithCode(error, "ENOENT") || isNodeErrorWithCode(error, "ENOTDIR")) return [];
    throw error;
  }
}

async function readDirNames(dir: string): Promise<string[]> {
  return (await readEntries(dir)).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

async function readFileNames(dir: string): Promise<string[]> {
  return (await readEntries(dir)).filter((entry) => entry.isFile()).map((entry) => entry.name);
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch (error: unknown) {
    if (isNodeErrorWithCode(error, "ENOENT")) return false;
    throw error;
  }
}

async function unlinkIfExists(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (error: unknown) {
    if (!isNodeErrorWithCode(error, "ENOENT")) throw error;
  }
}

function parseSummaryFile(value: unknown, path: string): SummaryEntry[] {
  if (!isRecord(value) || value["version"] !== SUMMARY_VERSION || !Array.isArray(value["sessions"])) throw new Error(`Invalid archive summary ${path}`);
  return value["sessions"].map((entry: unknown) => parseSummaryEntry(entry, path));
}

function parseSummaryEntry(value: unknown, path: string): SummaryEntry {
  if (!isRecord(value)) throw new Error(`Invalid archive summary ${path}`);
  const sessionId = value["sessionId"];
  const cwd = value["cwd"];
  const archivedAt = value["archivedAt"];
  const originalPath = value["originalPath"];
  const messageCount = value["messageCount"];
  if (typeof sessionId !== "string" || typeof cwd !== "string" || typeof archivedAt !== "string" || typeof originalPath !== "string" || typeof messageCount !== "number") {
    throw new Error(`Invalid archive summary ${path}`);
  }
  const name = optionalString(value, "name", path);
  const parentSessionPath = optionalString(value, "parentSessionPath", path);
  return {
    sessionId,
    cwd: canonicalizeStoredCwd(cwd),
    archivedAt,
    originalPath,
    messageCount,
    ...(name === undefined ? {} : { name }),
    ...(parentSessionPath === undefined ? {} : { parentSessionPath }),
  };
}

function optionalString(record: Record<string, unknown>, key: string, path: string): string | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error(`Invalid archive summary ${path}`);
  return value;
}

function sameSession(a: SummaryEntry, b: SummaryEntry): boolean {
  return a.sessionId === b.sessionId && a.cwd === b.cwd;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isNodeErrorWithCode(error: unknown, code: string): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === code;
}
