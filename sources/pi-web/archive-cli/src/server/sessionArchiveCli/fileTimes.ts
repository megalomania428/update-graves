import { closeSync, openSync, readSync, statSync, utimesSync } from "node:fs";
import { absolute, comparePaths, NS_PER_MS, type Context } from "./common.js";

const NS_PER_SECOND = 1_000_000_000n;
const NS_PER_US = 1000n;
const [UV_MAJOR = 0, UV_MINOR = 0] = process.versions.uv.split(".").map(Number);
// libuv before 1.52 (Node 22) cuts the fraction of a time to microseconds towards zero.
const CUTS_TO_MICROSECONDS = UV_MAJOR === 1 && UV_MINOR < 52;

// Access and modification times in nanoseconds, as stat() with bigint: true gives them.
export type Times = readonly [atimeNs: bigint, mtimeNs: bigint];

// The file reads of a run, which tests replace to fail as a broken disk does.
export interface Reader {
  open(path: string): number;
  read(descriptor: number, buffer: Uint8Array): number;
  close(descriptor: number): void;
}

export const NODE_READER: Reader = {
  open: (path) => openSync(path, "r"),
  read: (descriptor, buffer) => readSync(descriptor, buffer),
  close: (descriptor) => {
    closeSync(descriptor);
  },
};

// The state of a run that reads and rewrites files: Python keeps it in globals.
export interface FileContext extends Context {
  readonly times: FileTimes;
  readonly reader: Reader;
}

export function timesOf(path: string): Times {
  const status = statSync(path, { bigint: true });
  return [status.atimeNs, status.mtimeNs];
}

// utimes() takes double seconds: that conversion errs under 1 µs in 1902–2242 (the
// golden limit), about 31 µs by 9999. The filesystem may coarsen or clamp times further,
// as for Python. Times set are read back.
export function setTimes(path: string, [atimeNs, mtimeNs]: Times): Times {
  // Node sets a negative number of seconds to now, but a numeric string as it is; the
  // string of a double reads back as the same double.
  utimesSync(path, String(seconds(atimeNs)), String(seconds(mtimeNs)));
  return timesOf(path);
}

// A double from which libuv sets the nearest reachable time not below ns, so a read back
// time is set again unchanged. It steps up from a few doubles below: near 1970 a
// nanosecond spans millions of doubles.
function seconds(ns: bigint): number {
  const target = CUTS_TO_MICROSECONDS ? microsecondsUp(ns) : ns;
  let value = Number(target / NS_PER_SECOND) + Number(target % NS_PER_SECOND) / 1e9;
  for (let step = 0; step < 4; step += 1) value = nextDouble(value, false);
  while (applied(value) < target) value = nextDouble(value, true);
  return value;
}

function microsecondsUp(ns: bigint): bigint {
  const rest = ((ns % NS_PER_US) + NS_PER_US) % NS_PER_US;
  return rest === 0n ? ns : ns - rest + NS_PER_US;
}

// The nanoseconds uv__fs_to_timespec of libuv makes of seconds; bigint % truncates
// towards zero, as C does.
function applied(value: number): bigint {
  const whole = Math.trunc(value);
  let fraction = BigInt(Math.trunc((value - whole) * 1e9));
  if (CUTS_TO_MICROSECONDS) fraction -= fraction % NS_PER_US;
  return BigInt(whole) * NS_PER_SECOND + fraction;
}

// The neighbor double above or below: the bits of a double grow with its magnitude.
function nextDouble(value: number, up: boolean): number {
  if (value === 0) return up ? Number.MIN_VALUE : -Number.MIN_VALUE;
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  view.setBigInt64(0, view.getBigInt64(0) + (value > 0 === up ? 1n : -1n));
  return view.getFloat64(0);
}

// FIRST_TIMES and REWRITTEN of Python for one run, keyed by absolute paths.
export class FileTimes {
  // The times a file has before the run first reads it: reading moves the access time
  // on relatime and strictatime file systems.
  private readonly first = new Map<string, Times>();
  // The files the run has rewritten, appended to or copied: their access time is given
  // back after the last read of the run.
  private readonly rewritten = new Set<string>();

  constructor(private readonly cwd: string) {}

  note(path: string): void {
    const key = absolute(this.cwd, path);
    if (this.first.has(key)) return;
    try {
      this.first.set(key, timesOf(key));
    } catch (error) {
      if (!isOsError(error)) throw error;
    }
  }

  // The noted times count while the modification time is still the noted one.
  original(path: string): Times {
    const key = absolute(this.cwd, path);
    const current = timesOf(key);
    const noted = this.first.get(key);
    if (noted?.[1] !== current[1]) {
      this.first.set(key, current);
      return current;
    }
    return noted;
  }

  rewrite(path: string): void {
    this.rewritten.add(absolute(this.cwd, path));
  }

  // Times the run has set itself, read back: Node sets them within 1 µs of the asked
  // ones, and restoreRewritten() compares the mtime exactly.
  remember(path: string, times: Times): void {
    const key = absolute(this.cwd, path);
    this.first.set(key, times);
    this.rewritten.add(key);
  }

  // A moved file keeps its noted times and its mark under the new name.
  move(source: string, target: string): void {
    const from = absolute(this.cwd, source);
    const to = absolute(this.cwd, target);
    const noted = this.first.get(from);
    this.first.delete(from);
    if (noted !== undefined) this.first.set(to, noted);
    if (this.rewritten.delete(from)) this.rewritten.add(to);
  }

  // The access time from before the first read stays and is noted for
  // restoreRewritten(); Python takes the one a read has moved, which the user rejected.
  setMtime(path: string, momentMs: number): void {
    const key = absolute(this.cwd, path);
    const [atimeNs] = this.original(key);
    this.first.set(key, setTimes(key, [atimeNs, BigInt(momentMs) * NS_PER_MS]));
  }

  // A rewritten file gets back the access time it had before the first read; a file
  // that is gone or fails is left as it is.
  restoreRewritten(): void {
    for (const path of [...this.rewritten].sort(comparePaths)) {
      try {
        this.restoreAccess(path);
      } catch (error) {
        if (!isOsError(error)) throw error;
      }
    }
  }

  private restoreAccess(path: string): void {
    const noted = this.first.get(path);
    const [atimeNs, mtimeNs] = timesOf(path);
    if (noted?.[1] !== mtimeNs) return;
    // Node cannot skip the mtime, so it is set again and may shift as at setTimes().
    if (noted[0] !== atimeNs) setTimes(path, noted);
  }
}

// An error of the system, as OSError of Python: Node gives it an errno.
export function isOsError(
  error: unknown,
): error is NodeJS.ErrnoException & { errno: number } {
  return error instanceof Error && "errno" in error && typeof error.errno === "number";
}
