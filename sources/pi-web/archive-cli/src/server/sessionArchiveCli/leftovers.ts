import { opendirSync, readdirSync, renameSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { SUMMARY_FILE_NAME } from "../sessions/sessionArchiveStore.js";
import { childDirs } from "./archiveDirs.js";
import { canonicalCwd, comparePaths, exists, isFile, textOf } from "./common.js";
import type { EnvContext } from "./env.js";
import { dropDuplicate, removeFile, sameContents } from "./fileMoves.js";
import { readHeader } from "./files.js";
import { isOsError, type FileContext } from "./fileTimes.js";
import { readSummary, type Summaries } from "./summaries.js";

// The suffixes of the files an interrupted operation of PI WEB or the command leaves.
const PREVIOUS = ".previous";
const TEMP = ".tmp";
const MOVING = ".moving";
export const COPYING = ".copying";
const SUMMARY_PREFIX = `.${SUMMARY_FILE_NAME}.`;

// What the leftovers of interrupted operations need from the run.
export interface LeftoversContext extends FileContext, EnvContext {
  readonly summaries: Summaries;
  readonly cleanup: Set<string>;
}

// The leftovers of interrupted operations that --repair resolves, with the state the
// Python converter keeps in its fields parked, unplaced_parked and known_dirs.
export class Leftovers {
  // The .moving files whose original is looked for once the session directories are
  // known.
  readonly unplacedParked: string[] = [];
  // The directories of the original files of the records; --repair sets them after the
  // scan of the archive.
  knownDirs: readonly string[] = [];
  // The .moving and .copying files of a directory, listed once per run.
  private readonly parked = new Map<string, string[]>();

  constructor(private readonly context: LeftoversContext) {}

  // The records of a summary a failed undo removed come from its newest backup, so the
  // scan of the archive sees them; nothing is written.
  readBackup(monthDir: string): void {
    const summary = join(monthDir, SUMMARY_FILE_NAME);
    const newest = backupsOf(monthDir).at(-1);
    if (newest !== undefined && !exists(summary)) {
      this.context.summaries.loaded.set(summary, readSummary(newest));
    }
  }

  clean(monthDir: string): void {
    const { context } = this;
    const summary = join(monthDir, SUMMARY_FILE_NAME);
    const backups = backupsOf(monthDir);
    // An undo failed after the last record of the month was removed; the index has
    // already read its records from the backup.
    const newest = backups.length > 0 && !exists(summary) ? backups.pop() : undefined;
    if (newest !== undefined) {
      if (context.options.dryRun) {
        context.say(`would restore ${summary} from ${newest}`);
      } else {
        renameSync(newest, summary);
        context.say(`restored ${summary} from ${newest}`);
      }
      context.counts.add("repaired");
    }
    const leftovers = [...backups, ...matching(monthDir, SUMMARY_PREFIX, TEMP)];
    for (const dayDir of childDirs(monthDir)) {
      for (const parked of matching(dayDir, "", MOVING).sort(comparePaths)) {
        context.checkInterrupt();
        const kept = join(dayDir, originalName(basename(parked)));
        if (isFile(kept)) {
          context.unreadable(parked, () => {
            this.resolveParked(parked, kept);
          });
        } else {
          // Its original is looked for once the session directories are known.
          this.unplacedParked.push(parked);
        }
      }
    }
    for (const leftover of leftovers.sort(comparePaths)) {
      context.checkInterrupt();
      this.removeLeftover(leftover);
    }
  }

  removeLeftover(leftover: string): void {
    const { context } = this;
    if (context.options.dryRun) {
      context.say(`would remove ${leftover}`);
    } else {
      removeFile(leftover);
      context.say(`removed ${leftover} left by an interrupted operation`);
      context.cleanup.add(dirname(leftover));
    }
    context.counts.add("repaired");
  }

  // A restore parks the archived file; its copy at the original path is the survivor.
  // The first candidate with the session id decides, even when its bytes differ.
  resolveUnplaced(parked: string): void {
    const { context } = this;
    const name = originalName(basename(parked));
    const header = readHeader(context, parked);
    const dirs = [...this.knownDirs];
    const cwd = textOf(header["cwd"]);
    if (cwd !== undefined && cwd !== "") {
      dirs.push(context.defaultSessionDir(canonicalCwd(cwd)));
    }
    const candidates = unique(dirs.map((directory) => join(directory, name)));
    for (const original of candidates) {
      if (!isFile(original)) continue;
      if (sameId(readHeader(context, original)["id"], header["id"])) {
        this.resolveParked(parked, original);
        return;
      }
    }
    const searched = unique(dirs).join(", ");
    context.warning(
      `${parked} is left by an interrupted operation, its original is not ` +
        `in ${searched === "" ? "any known directory" : searched}, the file is kept`,
    );
  }

  resolveParked(parked: string, kept: string): void {
    const { context } = this;
    if (!sameContents(context, parked, kept)) {
      context.warning(
        `${parked} is left by an interrupted operation, compare with ${kept}`,
      );
      return;
    }
    if (context.options.dryRun) {
      context.say(`would remove ${parked}, identical to ${kept}`);
    } else {
      dropDuplicate(kept, parked);
      context.cleanup.add(dirname(parked));
      context.say(`removed ${parked}, identical to ${kept}`);
    }
    context.counts.add("repaired");
  }

  // The listing is not refreshed after a removal, as in Python.
  leftoversNear(original: string): string[] {
    const parent = dirname(original);
    let found = this.parked.get(parent);
    if (found === undefined) {
      found = namesIn(parent)
        .filter((name) => name.endsWith(MOVING) || name.endsWith(COPYING))
        .map((name) => join(parent, name))
        .sort(comparePaths);
      this.parked.set(parent, found);
    }
    const name = basename(original);
    const prefixes = [`${name}.`, `.${name}.`];
    return found.filter((path) =>
      prefixes.some((prefix) => basename(path).startsWith(prefix)),
    );
  }
}

// _backups of Python, the oldest first by the nanoseconds of their mtime. Between equal
// times the order of the directory listing decides, as the stable sort of Python does.
function backupsOf(monthDir: string): string[] {
  const timed = listing(monthDir)
    .filter((name) => isOfKind(name, SUMMARY_PREFIX, PREVIOUS))
    .map((name) => join(monthDir, name))
    .map((path) => ({ path, mtimeNs: statSync(path, { bigint: true }).mtimeNs }));
  timed.sort((first, second) => Number(first.mtimeNs - second.mtimeNs));
  return timed.map(({ path }) => path);
}

// The names of a directory in the order the file system lists them, like os.scandir();
// readdirSync() sorts them.
function listing(directory: string): string[] {
  const names: string[] = [];
  try {
    const dir = opendirSync(directory);
    try {
      for (let entry = dir.readSync(); entry !== null; entry = dir.readSync()) {
        names.push(entry.name);
      }
    } finally {
      dir.closeSync();
    }
  } catch (error) {
    if (isOsError(error)) return [];
    throw error;
  }
  return names;
}

function isOfKind(name: string, prefix: string, suffix: string): boolean {
  return (
    name.length >= prefix.length + suffix.length &&
    name.startsWith(prefix) &&
    name.endsWith(suffix)
  );
}

// The paths of glob("<prefix>*<suffix>") of Python 3.13: hidden names included and the
// star possibly empty, so the prefix and the suffix must not overlap.
function matching(directory: string, prefix: string, suffix: string): string[] {
  return namesIn(directory)
    .filter((name) => isOfKind(name, prefix, suffix))
    .map((name) => join(directory, name));
}

// glob() of Python 3.13 takes a directory it cannot list for an empty one.
function namesIn(directory: string): string[] {
  try {
    return readdirSync(directory);
  } catch (error) {
    if (isOsError(error)) return [];
    throw error;
  }
}

// name.rsplit('.', 2)[0] of Python: "a.jsonl.<uuid>.moving" is "a.jsonl", "a.moving" is
// "a" and ".moving" is "".
function originalName(name: string): string {
  const last = name.lastIndexOf(".");
  if (last < 0) return name;
  const before = last > 0 ? name.lastIndexOf(".", last - 1) : -1;
  return name.slice(0, before < 0 ? last : before);
}

function unique(paths: readonly string[]): string[] {
  return [...new Set(paths)].sort(comparePaths);
}

// Header ids as Python compares them: a missing id and null are both None, so two
// headers without an id match. Python also takes true for 1, but pi writes string ids.
function sameId(first: unknown, second: unknown): boolean {
  return isDeepStrictEqual(first ?? null, second ?? null);
}
