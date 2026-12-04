import { readdirSync, rmdirSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import {
  MONTH_DIR_PATTERN,
  SUMMARY_FILE_NAME,
  YEAR_DIR_PATTERN,
} from "../sessions/sessionArchiveStore.js";
import { comparePaths, exists, isDir, isFile } from "./common.js";
import { reasonOf, SYSTEM_MESSAGE } from "./files.js";
import { isOsError } from "./fileTimes.js";

const SESSION_SUFFIX = ".jsonl";

// A directory that is not empty, is missing or cannot be removed stays.
export function removeDir(path: string): boolean {
  try {
    rmdirSync(path);
  } catch (error) {
    if (!isOsError(error)) throw error;
    return false;
  }
  return true;
}

// The emptied directories from start up to root, root itself excluded: the first
// directory that stays stops the walk, a missing one is skipped. check runs before
// each directory and stops the walk by a throw, such as Ctrl+C does.
export function removeEmptyDirs(
  start: string,
  root: string,
  check: () => void = () => undefined,
): void {
  for (let current = start; isUnder(current, root); current = dirname(current)) {
    check();
    if (exists(current) && !removeDir(current)) return;
  }
}

// root in path.parents of Python compares whole parts: "/a/bc" is not under "/a/b".
export function isUnder(path: string, root: string): boolean {
  if (isAbsolute(path) !== isAbsolute(root)) return false;
  const rest = relative(root, path);
  if (rest === "" || isAbsolute(rest)) return false;
  return rest !== ".." && !rest.startsWith(`..${sep}`);
}

// Directories and links to directories in path, sorted as Python sorts paths. As in
// Python, the pattern is checked after the stat of the child, so its errors come first.
export function childDirs(path: string, pattern?: RegExp): string[] {
  if (!isDir(path)) return [];
  const stateless = pattern && withoutState(pattern);
  const accepted = (name: string): boolean =>
    stateless === undefined || stateless.exec(name)?.index === 0;
  return readdirSync(path)
    .filter((name) => isDir(join(path, name)) && accepted(name))
    .map((name) => join(path, name))
    .sort(comparePaths);
}

// A match at index 0 is what pattern.match of Python finds. The copy has no g or y flag,
// so it keeps no lastIndex between names and calls.
function withoutState(pattern: RegExp): RegExp {
  return new RegExp(pattern.source, pattern.flags.replace(/[gy]/gu, ""));
}

// Month directories year by year: a year is read only when the previous one is done, so a
// search that stops early does not read the later years.
export function* monthDirs(projectDir: string): Generator<string, void, undefined> {
  for (const yearDir of childDirs(projectDir, YEAR_DIR_PATTERN)) {
    yield* childDirs(yearDir, MONTH_DIR_PATTERN);
  }
}

// Session files at any depth, hidden names included, as rglob() of Python 3.13 finds
// them; a file that cannot be stat-ed stops the run.
export function archiveFiles(projectDir: string): string[] {
  return walked(projectDir, (name) => name.endsWith(SESSION_SUFFIX))
    .filter((path) => isFile(path))
    .sort(comparePaths);
}

// The summary.json names at any depth, as rglob() of Python 3.13 finds them: of any
// type, so a directory with that name fails when it is read, as in Python.
export function summaryFiles(projectDir: string): string[] {
  return walked(projectDir, (name) => name === SUMMARY_FILE_NAME).sort(comparePaths);
}

// The paths with the names matches takes at any depth of projectDir, hidden ones too.
function walked(projectDir: string, matches: (name: string) => boolean): string[] {
  const found: string[] = [];
  const pending: string[] = [];
  // readdirSync() with recursive: true enters links to directories, rglob() does not.
  let directory: string | undefined = projectDir;
  while (directory !== undefined) {
    for (const entry of listed(directory)) {
      const path = join(directory, entry.name);
      if (matches(entry.name)) found.push(path);
      if (entry.walk) pending.push(path);
    }
    directory = pending.pop();
  }
  return found;
}

interface Child {
  name: string;
  walk: boolean;
}

// One listing with entry types: a system error of it, such as the lstat of a child on a
// file system without types, stops the run and is not taken for "not a directory".
function listed(directory: string): Child[] {
  try {
    return readdirSync(directory, { withFileTypes: true }).map((entry) => ({
      name: entry.name,
      walk: entry.isDirectory(),
    }));
  } catch (error) {
    if (!isOsError(error)) throw error;
    // rglob() skips a directory it cannot list and hides its sessions from --repair and
    // --opencode, so here the run stops, for a directory that is gone as well.
    const reason = reasonOf(error, SYSTEM_MESSAGE);
    throw new Error(`cannot list ${directory}: ${reason}`, { cause: error });
  }
}
