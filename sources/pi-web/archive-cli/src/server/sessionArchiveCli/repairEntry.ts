import { realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { ArchiveIndex, ArchiveRecord } from "./archiveIndex.js";
import { absolute, compareCodePoints, exists, pathText, textOf } from "./common.js";
import { ArchiveEntry } from "./entries.js";
import type { EnvContext } from "./env.js";
import { dropDuplicate, isPrefix, sameContents } from "./fileMoves.js";
import { isOsError, type FileContext } from "./fileTimes.js";
import { COPYING, type Leftovers } from "./leftovers.js";
import { SessionFile } from "./sessionFile.js";
import type { Summaries } from "./summaries.js";
import { mtimeIso } from "./time.js";

// What --repair needs from the run to repair the record of a file and to drop an
// archived copy of an original that is back.
export interface RepairEntryContext extends FileContext, EnvContext {
  readonly archive: ArchiveIndex;
  readonly summaries: Summaries;
  readonly leftovers: Leftovers;
  readonly cleanup: Set<string>;
  readonly sessionDirs: Map<string, string>;
}

// The record of a file placed for cwd: a copy of its record, or one built from the
// file unless the file is settled next to its original.
export function repairedEntry(
  context: RepairEntryContext,
  record: ArchiveRecord | undefined,
  path: string,
  cwd: string,
): ArchiveEntry | undefined {
  if (record !== undefined) {
    // The index and the summary keep the old record, which later comparisons read.
    const entry = record.entry.copy();
    if (entry.cwd !== cwd) {
      entry.cwd = cwd;
      // join collapses ".." where Path / of Python keeps it; session dirs have none.
      entry.originalPath = join(sessionDir(context, cwd), basename(path));
    }
    return entry;
  }
  const session = new SessionFile(context, path);
  const entry = new ArchiveEntry({
    sessionId: textOf(session.header["id"]) ?? "",
    cwd,
    archivedAt: mtimeIso(path),
    originalPath: join(sessionDir(context, cwd), basename(path)),
    messageCount: session.messageCount,
    name: session.name,
    parentSessionPath: textOf(session.header["parentSession"]),
  });
  return orphanSettled(context, entry, path) ? undefined : entry;
}

// The archived file of a record whose original exists again with the same bytes goes
// with all records of its session; the leftovers next to the original go first.
export function dropIdentical(
  context: RepairEntryContext,
  records: readonly ArchiveRecord[],
  record: ArchiveRecord,
  path: string,
): boolean {
  const original = pathText(record.entry.originalPath);
  for (const leftover of context.leftovers.leftoversNear(original)) {
    // Each iteration may remove a file, also in a dry run.
    context.checkInterrupt();
    if (leftover.endsWith(COPYING)) context.leftovers.removeLeftover(leftover);
    else context.leftovers.resolveParked(leftover, path);
  }
  if (!exists(original) || realPath(context, original) === realPath(context, path)) {
    return false;
  }
  if (isPrefix(context, original, path)) {
    context.warnPrefix(original, path);
    return false;
  }
  if (isPrefix(context, path, original)) {
    context.warnPrefix(path, original);
    return false;
  }
  if (!sameContents(context, original, path)) {
    context.warning(`${original} exists again with other contents, both files are kept`);
    return false;
  }
  if (context.options.dryRun) {
    context.say(`would remove ${path}`);
  } else {
    dropDuplicate(original, path);
    context.cleanup.add(dirname(path));
    context.say(`removed ${path} and its record: ${original} has the same contents`);
  }
  // In a dry run too: the summaries only report then, as Python does.
  for (const item of records) context.summaries.remove(item.summary, item.entry);
  context.counts.add("repaired");
  return true;
}

// The pi session directory the other records of cwd name the most, once per run. The
// keys are str() of Path.parent, which drops "//" and "." parts, and a tie goes to the
// smaller one by code points.
function sessionDir(context: RepairEntryContext, cwd: string): string {
  let found = context.sessionDirs.get(cwd);
  if (found === undefined) {
    const parents = new Map<string, number>();
    for (const { entry } of context.archive.allRecords()) {
      if (entry.cwd !== cwd) continue;
      const parent = dirname(pathText(entry.originalPath));
      parents.set(parent, (parents.get(parent) ?? 0) + 1);
    }
    const [first] = [...parents].sort(
      ([dir, count], [other, otherCount]) =>
        otherCount - count || compareCodePoints(dir, other),
    );
    found = first === undefined ? context.defaultSessionDir(cwd) : first[0];
    context.sessionDirs.set(cwd, found);
  }
  return found;
}

// A file without a record whose original is there is left or dropped, not recorded.
function orphanSettled(
  context: RepairEntryContext,
  entry: ArchiveEntry,
  path: string,
): boolean {
  const original = entry.originalPath;
  if (!exists(original)) return false;
  if (realPath(context, original) === realPath(context, path)) {
    // A symbolic link to the file itself: the file is the only copy.
    context.warning(`${original} links to ${path}, both are kept`);
    return true;
  }
  if (isPrefix(context, path, original)) {
    // Left without a record: an archived copy is never preferred to a longer original.
    context.warnPrefix(path, original);
    return true;
  }
  if (sameContents(context, original, path)) {
    if (context.options.dryRun) {
      context.say(`would remove ${path}`);
    } else {
      dropDuplicate(original, path);
      context.cleanup.add(dirname(path));
      context.say(`removed ${path} without a record: ${original} has the same contents`);
    }
    context.counts.add("repaired");
    return true;
  }
  if (isPrefix(context, original, path)) {
    context.warnPrefix(original, path);
  } else {
    context.warning(`${original} exists with other contents, both files are kept`);
  }
  return false;
}

// Path.resolve() of Python ignores system errors of a file gone or changed between the
// checks and keeps the path. Native realpath(3) resolves links as the kernel does; the
// JS one joins a relative target lexically.
function realPath(context: RepairEntryContext, path: string): string {
  try {
    return realpathSync.native(path);
  } catch (error) {
    if (!isOsError(error)) throw error;
    return absolute(context.cwd, path);
  }
}
