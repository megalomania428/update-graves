import { statSync, type Stats } from "node:fs";
import { resolve } from "node:path";
import { isNodeErrorWithCode } from "../workspaces/pathSafety.js";
import type { Counts, Progress, Say } from "./converter.js";
import type { Options } from "./options.js";

export { canonicalizeStoredCwd as canonicalCwd } from "../workingDirectory.js";
export {
  archiveProjectDirName as projectDirName,
} from "../sessions/sessionArchiveStore.js";

// Names the session daemon has no constants for. summary.json, its version and the
// patterns of ids, file names and tree dirs are exports of sessionArchiveStore.ts.
export const INDEX_NAME = "archived-sessions.json";
export const FLAT_DIR_NAME = "archived-sessions";
export const PROJECTS_NAME = "projects.json";
export const PLACED: ReadonlySet<string> = new Set(["moved", "present"]);
export const MS_PER_SECOND = 1000;
// A bigint, since nanosecond times come from stat() with bigint: true.
export const NS_PER_MS = 1_000_000n;

// Path.exists() of Python 3.13 takes only these errors and a NUL in the path for a
// missing file; any other error, such as EACCES, stops the run.
const MISSING_CODES = ["ENOENT", "ENOTDIR", "EBADF", "ELOOP"];

// The state of a run the functions of the later steps get from the Converter, where
// Python reads globals and the methods of its converter.
export interface Context {
  readonly options: Options;
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly say: Say;
  readonly counts: Counts;
  readonly progress: Progress;
  past(done: string, would: string): string;
  problem(message: string): void;
  warning(message: string): void;
  unreadable(left: string, action: () => void): void;
  warnPrefix(shorter: string, longer: string): void;
  // Throws Interrupted once Ctrl+C has come.
  checkInterrupt(): void;
}

export function textOf(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

// absolute() of Python keeps exactly two leading slashes, as POSIX allows; resolve()
// leaves one, which names the same directory on Linux and macOS.
export function absolute(cwd: string, path: string): string {
  return resolve(cwd, path);
}

// sorted() of Python 3.13 splits str() of each path by "/", so "a/b" comes before
// "a-b", and compares the parts by code points, unpaired surrogates included, where
// JavaScript compares UTF-16 units.
export function comparePaths(first: string, second: string): number {
  const parts = (path: string): string[] => pathText(path).split("/");
  return compareLists(parts(first), parts(second), compareCodePoints);
}

// str() of a Python path drops empty and "." parts but keeps exactly two leading
// slashes, which POSIX leaves to the system.
export function pathText(path: string): string {
  const root = /^\/\/(?!\/)/.test(path) ? "//" : path.startsWith("/") ? "/" : "";
  const parts = path.split("/").filter((part) => part !== "" && part !== ".");
  return root + parts.join("/") || ".";
}

export function compareCodePoints(first: string, second: string): number {
  const code = (char: string): number => char.codePointAt(0) ?? 0;
  return compareLists(Array.from(first), Array.from(second), (a, b) => code(a) - code(b));
}

function compareLists<T>(
  left: readonly T[],
  right: readonly T[],
  compare: (first: T, second: T) => number,
): number {
  for (const [index, item] of left.entries()) {
    const other = right[index];
    if (other === undefined) return 1;
    const order = compare(item, other);
    if (order !== 0) return order;
  }
  return left.length - right.length;
}

export function exists(path: string): boolean {
  return statOf(path) !== undefined;
}

export function isFile(path: string): boolean {
  return statOf(path)?.isFile() ?? false;
}

export function isDir(path: string): boolean {
  return statOf(path)?.isDirectory() ?? false;
}

// Python calls stat() for str(Path(p)), which drops empty and "." parts: "file/" and
// "file/." are the file, and "" is ".". stat() of Node would fail with ENOTDIR or ENOENT.
function statOf(path: string): Stats | undefined {
  if (path.includes("\0")) return undefined;
  try {
    return statSync(pathText(path));
  } catch (error) {
    if (MISSING_CODES.some((code) => isNodeErrorWithCode(error, code))) return undefined;
    throw error;
  }
}
