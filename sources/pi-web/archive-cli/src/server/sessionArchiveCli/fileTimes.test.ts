import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Converter } from "./converter.js";
import { FileTimes, setTimes, timesOf, type Times } from "./fileTimes.js";
import type { Options } from "./options.js";

const NS = 1_000_000_000n;
// Whole seconds, which utimes() sets exactly.
const FIRST: Times = [1_600_000_000n * NS, 1_700_000_000n * NS];
const READ = 1_650_000_000;
const [UV_MAJOR = 0, UV_MINOR = 0] = process.versions.uv.split(".").map(Number);
// libuv before 1.52 (Node 22) cuts times to microseconds: 1 ns cannot be set there.
const CUTS_TO_MICROSECONDS = UV_MAJOR === 1 && UV_MINOR < 52;

let dir: string | undefined;

afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function tempDir(): string {
  dir = mkdtempSync(join(tmpdir(), "pi-web-archive-times-"));
  return dir;
}

// A file with the FIRST times.
function file(name = "a.jsonl"): string {
  const path = join(dir ?? tempDir(), name);
  writeFileSync(path, "{}\n");
  utimesSync(path, Number(FIRST[0] / NS), Number(FIRST[1] / NS));
  return path;
}

// A read on relatime moves only the access time.
function read(path: string): void {
  utimesSync(path, READ, Number(FIRST[1] / NS));
}

describe("FileTimes", () => {
  it("keeps the times from before the first read while the mtime stays", () => {
    const path = file();
    const times = new FileTimes(dir ?? "/");
    times.note(path);
    read(path);
    times.note(path);
    expect(times.original(path)).toEqual(FIRST);
    utimesSync(path, READ, 1_700_000_001);
    const changed: Times = [BigInt(READ) * NS, 1_700_000_001n * NS];
    expect(times.original(path)).toEqual(changed);
    expect(times.original(path)).toEqual(changed);
  });

  it("keys relative paths by the working directory and skips missing files", () => {
    const path = file();
    const times = new FileTimes(dir ?? "/");
    times.note("a.jsonl");
    times.note("missing.jsonl");
    read(path);
    expect(times.original(path)).toEqual(FIRST);
  });

  it("gives back the access time of rewritten files only", () => {
    const rewritten = file("a.jsonl");
    const changed = file("b.jsonl");
    const readOnly = file("c.jsonl");
    const gone = file("d.jsonl");
    const times = new FileTimes(dir ?? "/");
    for (const path of [rewritten, changed, readOnly, gone]) {
      times.note(path);
      read(path);
    }
    times.rewrite(rewritten);
    times.rewrite(changed);
    times.rewrite(gone);
    // The least change the system gives: under 1 µs, or exactly 1 µs on libuv before
    // 1.52, which cuts times to microseconds. Only an exact comparison of ns sees it.
    const moved = setTimes(changed, [BigInt(READ) * NS, FIRST[1] + 1n]);
    expect(moved[1]).not.toBe(FIRST[1]);
    expect(moved[1] - FIRST[1]).toBeGreaterThan(0n);
    expect(moved[1] - FIRST[1]).toBeLessThanOrEqual(1000n);
    if (!CUTS_TO_MICROSECONDS) expect(moved[1] - FIRST[1]).toBeLessThan(1000n);
    rmSync(gone);
    times.restoreRewritten();
    expect(timesOf(rewritten)).toEqual(FIRST);
    expect(timesOf(changed)).toEqual(moved);
    expect(timesOf(readOnly)).toEqual([BigInt(READ) * NS, FIRST[1]]);
  });

  it("sets the mtime and keeps the access time from before the first read", () => {
    const path = file();
    const times = new FileTimes(dir ?? "/");
    times.note(path);
    read(path);
    const momentMs = 1_760_000_000_123;
    times.setMtime(path, momentMs);
    const [atime, mtime] = timesOf(path);
    // Python sets the access time the read left; the user agreed to keep the first one.
    expect(atime).toBe(FIRST[0]);
    expect(mtime - BigInt(momentMs) * 1_000_000n).toBeGreaterThanOrEqual(0n);
    expect(mtime - BigInt(momentMs) * 1_000_000n).toBeLessThan(1000n);
    times.rewrite(path);
    // A later read of the rewritten file; setTimes() keeps a time it has set.
    setTimes(path, [BigInt(READ) * NS, mtime]);
    times.restoreRewritten();
    expect(timesOf(path)).toEqual([FIRST[0], mtime]);
  });

  it("keeps a first access time with nanoseconds within 1 µs in setMtime()", () => {
    // A new file has the nanoseconds of the clock, which a double cannot hold.
    const path = join(tempDir(), "a.jsonl");
    writeFileSync(path, "{}\n");
    const first = timesOf(path);
    const times = new FileTimes(dir ?? "/");
    times.note(path);
    times.setMtime(path, 1_760_000_000_123);
    const [atime, mtime] = timesOf(path);
    // Python sets the times exactly; utimes() of Node misses them by under 1 µs.
    expect(atime - first[0]).toBeGreaterThan(-1000n);
    expect(atime - first[0]).toBeLessThan(1000n);
    times.rewrite(path);
    setTimes(path, [BigInt(READ) * NS, mtime]);
    times.restoreRewritten();
    expect(timesOf(path)).toEqual([atime, mtime]);
  });

  it("sets any nanoseconds within 1 µs and the times it got again unchanged", () => {
    const path = file();
    // Times near 1970 are where a nanosecond spans the most doubles.
    const values = [
      1_700_000_000_987_654_321n,
      1_600_000_000_000_000_001n,
      999n,
      1n,
      0n,
      -1n,
      -100_000_000n,
      -86_400_123_456_789n,
      -1_400_000_000_987_654_321n,
    ];
    for (const wanted of values) {
      const got = setTimes(path, [wanted, wanted]);
      for (const value of got) {
        expect(value - wanted).toBeGreaterThan(-1000n);
        expect(value - wanted).toBeLessThan(1000n);
      }
      expect(setTimes(path, got)).toEqual(got);
    }
  });

  it("gives back the access time of a file from before 1970", () => {
    const path = file();
    // Node sets a negative number of seconds to now; Python keeps such times.
    const first = setTimes(path, [-1_500_000_000n * NS, -1_400_000_000_123_456_789n]);
    expect(first[0]).toBe(-1_500_000_000n * NS);
    const times = new FileTimes(dir ?? "/");
    times.note(path);
    setTimes(path, [BigInt(READ) * NS, first[1]]);
    times.rewrite(path);
    times.restoreRewritten();
    expect(timesOf(path)).toEqual(first);
  });

  it("sets whole milliseconds not below them and its own times again unchanged", () => {
    const path = file();
    for (let ms = 1_760_000_000_000; ms < 1_760_000_000_200; ms += 7) {
      const wanted = BigInt(ms) * 1_000_000n;
      const got = setTimes(path, [wanted, wanted]);
      for (const value of got) {
        expect(value - wanted).toBeGreaterThanOrEqual(0n);
        expect(value - wanted).toBeLessThan(1000n);
      }
      expect(setTimes(path, got)).toEqual(got);
    }
  });
});

describe("Converter", () => {
  const options: Options = {
    dataDir: "",
    mode: "forward",
    dryRun: false,
    naming: undefined,
    opencode: undefined,
    fixMtime: false,
  };

  it("gives back the access times when the run fails", () => {
    const path = file();
    const say = (): void => undefined;
    // An index that is not an object fails --reverse before any write.
    writeFileSync(join(dirname(path), "archived-sessions.json"), "[]\n");
    const reverse = { ...options, mode: "reverse" as const, dataDir: dirname(path) };
    const converter = new Converter(reverse, say, {}, "/");
    converter.times.note(path);
    read(path);
    converter.times.rewrite(path);
    expect(() => {
      converter.run();
    }).toThrow("unsupported archive index");
    expect(timesOf(path)).toEqual(FIRST);
  });
});
