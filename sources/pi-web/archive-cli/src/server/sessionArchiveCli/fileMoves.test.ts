import {
  chmodSync,
  closeSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import type * as Crypto from "node:crypto";
import type * as Fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Converter, ReadError } from "./converter.js";
import {
  appendLine,
  dropDuplicate,
  isPrefix,
  moveFile,
  removeFile,
  replaceHeader,
  sameContents,
  sameStream,
  settle,
  type Linker,
} from "./fileMoves.js";
import { NODE_READER, setTimes, timesOf, type Reader, type Times } from "./fileTimes.js";
import { Interrupted } from "./interrupt.js";
import { isObject } from "./json.js";
import type { Options } from "./options.js";

// What the copy writes does, in order: the real functions run, the tests only watch.
// A label names a descriptor of a .copying file: "write" for the one that created it,
// "temp" for one opened later.
const trace = vi.hoisted(
  (): {
    events: string[];
    labels: Map<number, string>;
    failNext: string | undefined;
  } => ({ events: [], labels: new Map(), failNext: undefined }),
);

vi.mock("node:crypto", async (importOriginal) => {
  const actual: typeof Crypto = await importOriginal();
  return { ...actual, randomUUID: vi.fn(actual.randomUUID) };
});

vi.mock("node:fs", async (importOriginal) => {
  const actual: typeof Fs = await importOriginal();
  const copying = (path: unknown): boolean =>
    typeof path === "string" && path.endsWith(".copying");
  return {
    ...actual,
    openSync: (...args: Parameters<typeof Fs.openSync>) => {
      const descriptor = actual.openSync(...args);
      if (copying(args[0])) {
        trace.labels.set(descriptor, args[1] === "wx" ? "write" : "temp");
      }
      return descriptor;
    },
    chmodSync: (...args: Parameters<typeof Fs.chmodSync>) => {
      if (copying(args[0])) trace.events.push("chmod:copying");
      actual.chmodSync(...args);
    },
    utimesSync: (...args: Parameters<typeof Fs.utimesSync>) => {
      if (copying(args[0])) trace.events.push("utimes:copying");
      actual.utimesSync(...args);
    },
    fsyncSync: (descriptor: number) => {
      const label = trace.labels.get(descriptor) ?? "other";
      trace.events.push(`fsync:${label}`);
      if (trace.failNext === label) {
        trace.failNext = undefined;
        throw Object.assign(new Error("EIO: test"), { errno: -5, code: "EIO" });
      }
      actual.fsyncSync(descriptor);
    },
    closeSync: (descriptor: number) => {
      const label = trace.labels.get(descriptor);
      if (label !== undefined) trace.events.push(`close:${label}`);
      trace.labels.delete(descriptor);
      actual.closeSync(descriptor);
    },
  };
});

const OPTIONS: Options = {
  dataDir: "/nonexistent/pi-web-archive-data",
  mode: "forward",
  dryRun: false,
  naming: undefined,
  opencode: undefined,
  fixMtime: false,
};
const NS = 1_000_000_000n;
// Whole seconds, which utimes() sets exactly.
const FIRST: Times = [1_600_000_000n * NS, 1_700_000_000n * NS];
// Nanoseconds that are not whole microseconds: a double of seconds cannot hold them, so
// the times read back differ from the ones given.
const NANOS: Times = [1_600_000_000_111_111_111n, 1_700_000_000_123_456_789n];
const READ = 1_650_000_000n * NS;
const MOMENT_MS = 1_760_000_000_123;
const AT_MOMENT = { momentMs: MOMENT_MS };
const NODE_LINKER: Linker = { link: linkSync };
const ROOT = process.getuid?.() === 0;

let dir: string | undefined;

beforeEach(() => {
  trace.events.length = 0;
  trace.labels.clear();
  trace.failNext = undefined;
});

afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function root(): string {
  dir ??= mkdtempSync(join(tmpdir(), "pi-web-archive-moves-"));
  return dir;
}

// A file with the given times (FIRST) and mode.
function file(
  name: string,
  data: string | Uint8Array,
  mode = 0o644,
  times: Times = FIRST,
): string {
  const path = join(root(), name);
  writeFileSync(path, data);
  chmodSync(path, mode);
  exactTimes(path, times);
  return path;
}

// Whole seconds are set by utimes(); nanoseconds that a double of seconds cannot hold
// need touch, which sets them as they are, as a file from another program has them.
function exactTimes(path: string, times: Times): void {
  if (times.every((time) => time % NS === 0n)) {
    setTimes(path, times);
    return;
  }
  touch("-a", times[0], path);
  touch("-m", times[1], path);
}

function touch(flag: "-a" | "-m", time: bigint, path: string): void {
  const date = new Date(Number(time / NS) * 1000).toISOString().slice(0, 19);
  const fraction = String(time % NS).padStart(9, "0");
  execFileSync("touch", [flag, "-d", `${date}.${fraction}Z`, path]);
}

function converter(
  linker = NODE_LINKER,
  reader = NODE_READER,
  interrupted = (): boolean => false,
): Converter {
  return new Converter(OPTIONS, () => undefined, {}, root(), reader, linker, interrupted);
}

// The error a file system without hard links or a broken disk gives.
function systemError(code: string): Error {
  return Object.assign(new Error(`${code}: test`), { errno: -1, code });
}

function refusing(code: string): Linker {
  return {
    link: () => {
      throw systemError(code);
    },
  };
}

function thrown(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  return "nothing thrown";
}

function thrownCode(action: () => unknown): unknown {
  const error = thrown(action);
  return isObject(error) ? error["code"] : error;
}

function text(path: string): string {
  return readFileSync(path, "utf8");
}

function modeOf(path: string): number {
  return statSync(path).mode & 0o7777;
}

// The names in the directory: a stop or a failure must not leave a .copying file.
function names(): string[] {
  return readdirSync(root()).sort();
}

function within(actual: bigint, expected: bigint): void {
  // utimes() of Node takes double seconds: Python sets ns exactly, Node within 1 µs.
  expect(actual - expected).toBeGreaterThan(-1000n);
  expect(actual - expected).toBeLessThan(1000n);
}

// A later read moves the access time only, and the modification time stays as it is.
function readLater(path: string): void {
  touch("-a", READ, path);
}

describe("sameContents", () => {
  it("compares the bytes of two files", () => {
    const run = converter();
    const one = file("one", "same");
    expect(sameContents(run, one, file("two", "same"))).toBe(true);
    expect(sameContents(run, one, file("other", "diff"))).toBe(false);
    expect(sameContents(run, one, file("longer", "same!"))).toBe(false);
    expect(sameContents(run, file("empty", ""), file("blank", ""))).toBe(true);
  });

  it("finds a difference after the first chunk and equal files of many chunks", () => {
    const run = converter();
    const data = Buffer.alloc(3 * 8192 + 1, 0x61);
    const changed = Buffer.from(data);
    changed[8192] = 0x62;
    const one = file("one", data);
    expect(sameContents(run, one, file("two", data))).toBe(true);
    expect(sameContents(run, one, file("three", changed))).toBe(false);
  });

  it("takes one file under two names as the same and directories by identity", () => {
    const run = converter();
    const one = file("one", "x");
    const link = join(root(), "link");
    linkSync(one, link);
    expect(sameContents(run, one, link)).toBe(true);
    expect(sameContents(run, one, one)).toBe(true);
    const first = join(root(), "first");
    const second = join(root(), "second");
    mkdirSync(first);
    mkdirSync(second);
    expect(sameContents(run, first, first)).toBe(true);
    expect(sameContents(run, first, second)).toBe(false);
    expect(sameContents(run, one, first)).toBe(false);
  });

  it("does not keep a result across a rewrite with the same size and mtime", () => {
    const run = converter();
    const one = file("one", "abc");
    const two = file("two", "abc");
    expect(sameContents(run, one, two)).toBe(true);
    file("two", "xyz");
    // filecmp of Python caches by size and mtime and would say true again.
    expect(sameContents(run, one, two)).toBe(false);
  });

  it("notes the times before reading and names a missing file in the error", () => {
    const run = converter();
    const one = file("one", "x");
    const two = file("two", "x");
    sameContents(run, one, two);
    readLater(one);
    expect(run.times.original(one)).toEqual(FIRST);
    const missing = join(root(), "missing");
    const error = thrown(() => sameContents(run, one, missing));
    expect(error).toBeInstanceOf(ReadError);
    expect(error instanceof ReadError ? error.path : undefined).toBe(missing);
  });
});

describe("sameStream", () => {
  // A file written from its start and left open, as the dry run writes a session.
  function stream(name: string, data: Uint8Array): number {
    const descriptor = openSync(join(root(), name), "w+");
    writeFileSync(descriptor, data);
    return descriptor;
  }

  it("compares a written file with a path across chunks", () => {
    const run = converter();
    const data = Buffer.alloc((1 << 20) + 1, 0x61);
    const changed = Buffer.from(data);
    changed[1 << 20] = 0x62;
    const path = file("target", data);
    const same = stream("same", data);
    const other = stream("other", changed);
    try {
      expect(sameStream(run, same, path)).toBe(true);
      expect(sameStream(run, other, path)).toBe(false);
      expect(sameStream(run, same, file("short", "a"))).toBe(false);
      expect(sameStream(run, same, join(root(), "missing"))).toBe(false);
      expect(sameStream(run, same, root())).toBe(false);
    } finally {
      closeSync(same);
      closeSync(other);
    }
  });

  it("takes an empty stream as the same as an empty file", () => {
    const run = converter();
    const descriptor = stream("stream", new Uint8Array());
    try {
      expect(sameStream(run, descriptor, file("empty", ""))).toBe(true);
    } finally {
      closeSync(descriptor);
    }
  });
});

describe("isPrefix", () => {
  it("finds strict prefixes only", () => {
    const run = converter();
    const long = file("long", "abcdef");
    expect(isPrefix(run, file("start", "abc"), long)).toBe(true);
    expect(isPrefix(run, file("empty", ""), long)).toBe(true);
    expect(isPrefix(run, file("same", "abcdef"), long)).toBe(false);
    expect(isPrefix(run, file("other", "abd"), long)).toBe(false);
    expect(isPrefix(run, long, file("short", "abc"))).toBe(false);
    expect(isPrefix(run, file("none", ""), file("blank", ""))).toBe(false);
  });

  it("compares a prefix longer than one chunk", () => {
    const run = converter();
    const data = Buffer.alloc((1 << 20) + 5, 0x61);
    const longer = file("longer", Buffer.concat([data, Buffer.from("tail")]));
    expect(isPrefix(run, file("data", data), longer)).toBe(true);
    data[(1 << 20) + 1] = 0x62;
    expect(isPrefix(run, file("changed", data), longer)).toBe(false);
  });
});

describe("replaceHeader", () => {
  it("replaces the first line and keeps the rest byte for byte", () => {
    const run = converter();
    const path = file("a.jsonl", '{"old":1}\n{"x":"\u0444"}\r\nlast');
    replaceHeader(run, path, { type: "session", cwd: "/\u0444" });
    expect(text(path)).toBe('{"type":"session","cwd":"/\u0444"}\n{"x":"\u0444"}\r\nlast');
  });

  it("writes only the header for an empty file and one without a line break", () => {
    const run = converter();
    const empty = file("empty.jsonl", "");
    const single = file("single.jsonl", '{"old":1}');
    const long = file("long.jsonl", `${"x".repeat(200_000)}\nrest\n`);
    replaceHeader(run, empty, { a: 1 });
    replaceHeader(run, single, { a: 1 });
    replaceHeader(run, long, { a: 1 });
    expect(text(empty)).toBe('{"a":1}\n');
    expect(text(single)).toBe('{"a":1}\n');
    expect(text(long)).toBe('{"a":1}\nrest\n');
  });

  it("replaces lone surrogates and keeps pairs, as Python does", () => {
    const run = converter();
    const path = file("a.jsonl", "{}\n");
    replaceHeader(run, path, { "k\uD800": "v\uDC00", pair: "\uD83D\uDE00" });
    expect(text(path)).toBe('{"k\uFFFD":"v\uFFFD","pair":"\uD83D\uDE00"}\n');
  });

  it("keeps the mode and times, gives back the access time and leaves no copy", () => {
    const run = converter();
    const path = file("a.jsonl", "{}\nrest\n", 0o640, NANOS);
    const before = statSync(path, { bigint: true });
    run.times.note(path);
    readLater(path);
    replaceHeader(run, path, { a: 1 });
    const after = statSync(path, { bigint: true });
    expect(after.ino).not.toBe(before.ino);
    expect(modeOf(path)).toBe(0o640);
    const [atime, mtime] = timesOf(path);
    within(atime, NANOS[0]);
    within(mtime, NANOS[1]);
    expect(names()).toEqual(["a.jsonl"]);
    // The pair read back right after the operation is the one to give back.
    readLater(path);
    run.times.restoreRewritten();
    expect(timesOf(path)).toEqual([atime, mtime]);
  });

  it("leaves the file as it is and no copy when a read fails", () => {
    const failRead: Reader = {
      ...NODE_READER,
      read: () => {
        throw systemError("EIO");
      },
    };
    const run = converter(NODE_LINKER, failRead);
    const path = file("a.jsonl", "{}\nrest\n");
    // Python raises the OSError of the copy as it is, not as a read error of a session.
    expect(thrownCode(() => {
      replaceHeader(run, path, { a: 1 });
    })).toBe("EIO");
    expect(text(path)).toBe("{}\nrest\n");
    expect(names()).toEqual(["a.jsonl"]);
  });

  it.skipIf(ROOT)("fails and removes nothing when the copy cannot be created", () => {
    const run = converter();
    const path = file("a.jsonl", "{}\n");
    chmodSync(root(), 0o555);
    try {
      expect(thrownCode(() => {
        replaceHeader(run, path, { a: 1 });
      })).toBe("EACCES");
    } finally {
      chmodSync(root(), 0o755);
    }
    expect(names()).toEqual(["a.jsonl"]);
  });
});

describe("appendLine", () => {
  it.each([
    ["", "line\n"],
    ["x", "x\nline\n"],
    ["x\n", "x\nline\n"],
    ["x\r\n", "x\r\nline\n"],
    ["\n", "\nline\n"],
  ])("appends to %j", (before, after) => {
    const run = converter();
    const path = file("a.jsonl", before, 0o600, NANOS);
    appendLine(run, path, Buffer.from("line"));
    // Times first: a read moves the access time on relatime file systems.
    const [atime, mtime] = timesOf(path);
    expect(text(path)).toBe(after);
    expect(modeOf(path)).toBe(0o600);
    within(mtime, NANOS[1]);
    expect(names()).toEqual(["a.jsonl"]);
    readLater(path);
    run.times.restoreRewritten();
    expect(timesOf(path)).toEqual([atime, mtime]);
  });

  it("finds the last byte of a file longer than one chunk", () => {
    const run = converter();
    const data = "y".repeat(64 * 1024);
    const path = file("a.jsonl", data);
    appendLine(run, path, Buffer.from("z"));
    expect(text(path)).toBe(`${data}\nz\n`);
  });
});

describe("moveFile", () => {
  it("moves by a hard link, creates the parents and keeps the times exactly", () => {
    const run = converter();
    const source = file("a.jsonl", "data\n", 0o640);
    const inode = statSync(source).ino;
    const target = join(root(), "x", "y", "a.jsonl");
    moveFile(run, source, target);
    // Times first: a read moves the access time on relatime file systems.
    expect(timesOf(target)).toEqual(FIRST);
    expect(text(target)).toBe("data\n");
    expect(statSync(target).nlink).toBe(1);
    // The same inode: a copy under the new name would not be a move.
    expect(statSync(target).ino).toBe(inode);
    expect(modeOf(target)).toBe(0o640);
    expect(names()).toEqual(["x"]);
  });

  it("carries the noted times and the mark of the source to the target", () => {
    const run = converter();
    const source = file("a.jsonl", "data\n");
    run.times.note(source);
    run.times.rewrite(source);
    readLater(source);
    const target = join(root(), "b.jsonl");
    moveFile(run, source, target);
    run.times.restoreRewritten();
    expect(timesOf(target)).toEqual(FIRST);
  });

  it("refuses an existing target and keeps the source", () => {
    const run = converter();
    const source = file("a.jsonl", "data\n");
    const target = file("b.jsonl", "other\n");
    expect(() => {
      moveFile(run, source, target);
    }).toThrow(`target already exists: ${target}`);
    expect(text(source)).toBe("data\n");
    expect(text(target)).toBe("other\n");
  });

  it.each(["EXDEV", "EPERM", "ENOTSUP"])("copies when link() fails with %s", (code) => {
    const run = converter(refusing(code));
    const source = file("a.jsonl", "data\n", 0o4750, NANOS);
    run.times.note(source);
    readLater(source);
    const target = join(root(), "x", "a.jsonl");
    moveFile(run, source, target);
    // Times first: a read moves the access time on relatime file systems.
    const [atime, mtime] = timesOf(target);
    within(atime, NANOS[0]);
    within(mtime, NANOS[1]);
    expect(text(target)).toBe("data\n");
    // The set-id bits stay, as copystat() of Python keeps them.
    expect(modeOf(target)).toBe(0o4750);
    expect(names()).toEqual(["x"]);
    expect(readdirSync(join(root(), "x"))).toEqual(["a.jsonl"]);
    readLater(target);
    run.times.restoreRewritten();
    expect(timesOf(target)).toEqual([atime, mtime]);
  });

  it("stops on any other link() error and keeps the source", () => {
    const run = converter(refusing("EIO"));
    const source = file("a.jsonl", "data\n");
    const target = join(root(), "b.jsonl");
    expect(thrownCode(() => {
      moveFile(run, source, target);
    })).toBe("EIO");
    expect(names()).toEqual(["a.jsonl"]);
  });

  it.skipIf(ROOT)("keeps both names when the source cannot be removed", () => {
    const run = converter();
    const from = join(root(), "from");
    mkdirSync(from);
    const source = join(from, "a.jsonl");
    writeFileSync(source, "data\n");
    const target = join(root(), "b.jsonl");
    chmodSync(from, 0o555);
    try {
      expect(thrownCode(() => {
        moveFile(run, source, target);
      })).toBe("EACCES");
    } finally {
      chmodSync(from, 0o755);
    }
    expect(text(source)).toBe("data\n");
    expect(text(target)).toBe("data\n");
  });
});

describe("settle", () => {
  it("links a new file with the moment as its mtime and leaves the temp file", () => {
    const run = converter();
    const temp = file(".a.jsonl.copying", "data\n");
    const target = join(root(), "a.jsonl");
    const changed = settle(run, temp, target, { replaceTarget: false, ...AT_MOMENT });
    expect(changed).toBe(true);
    expect(text(target)).toBe("data\n");
    within(timesOf(target)[1], BigInt(MOMENT_MS) * 1_000_000n);
    expect(statSync(temp).ino).toBe(statSync(target).ino);
  });

  it("keeps the mtime of a new file without a moment", () => {
    const run = converter();
    const temp = file(".a.jsonl.copying", "data\n");
    const target = join(root(), "a.jsonl");
    settle(run, temp, target, { replaceTarget: false });
    expect(timesOf(target)).toEqual(FIRST);
  });

  it("renames a new file without hard links and refuses an existing target", () => {
    const run = converter(refusing("EXDEV"));
    const temp = file(".a.jsonl.copying", "data\n");
    const target = join(root(), "a.jsonl");
    settle(run, temp, target, { replaceTarget: false });
    expect(names()).toEqual(["a.jsonl"]);
    const again = file(".b.jsonl.copying", "new\n");
    expect(() => settle(run, again, target, { replaceTarget: false })).toThrow(
      `target already exists: ${target}`,
    );
    expect(text(target)).toBe("data\n");
  });

  it("leaves a target with the same contents as it is", () => {
    const run = converter();
    const target = file("a.jsonl", "data\n");
    const before = statSync(target).ino;
    const temp = file(".a.jsonl.copying", "data\n");
    const changed = settle(run, temp, target, { replaceTarget: true, ...AT_MOMENT });
    expect(changed).toBe(false);
    expect(statSync(target).ino).toBe(before);
    // The comparison has read the target: only its mtime is sure to stay.
    expect(timesOf(target)[1]).toBe(FIRST[1]);
  });

  it("replaces a changed target with its mode, first access time and the moment", () => {
    const run = converter();
    const target = file("a.jsonl", "old\n", 0o640, NANOS);
    run.times.note(target);
    readLater(target);
    const temp = file(".a.jsonl.copying", "new\n", 0o600);
    const changed = settle(run, temp, target, { replaceTarget: true, ...AT_MOMENT });
    expect(changed).toBe(true);
    const [atime, mtime] = timesOf(target);
    within(atime, NANOS[0]);
    within(mtime, BigInt(MOMENT_MS) * 1_000_000n);
    expect(text(target)).toBe("new\n");
    expect(modeOf(target)).toBe(0o640);
    expect(names()).toEqual(["a.jsonl"]);
    readLater(target);
    run.times.restoreRewritten();
    expect(timesOf(target)).toEqual([atime, mtime]);
  });

  it("keeps the mtime of a replaced target without a moment", () => {
    const run = converter();
    const target = file("a.jsonl", "old\n");
    const temp = file(".a.jsonl.copying", "new\n");
    settle(run, temp, target, { replaceTarget: true });
    expect(text(target)).toBe("new\n");
    within(timesOf(target)[1], FIRST[1]);
  });
});

describe("the hidden copy", () => {
  const ORDER = ["chmod:copying", "utimes:copying", "fsync:write", "close:write"];
  const UUID = "00000000-0000-4000-8000-000000000000";

  function orderOfCopy(): string[] {
    return trace.events.filter((event) => ORDER.includes(event));
  }

  // The modes the .copying file has whenever the copy reads the source.
  function snooping(): { reader: Reader; modes: number[] } {
    const modes: number[] = [];
    const reader: Reader = {
      ...NODE_READER,
      read: (descriptor, buffer) => {
        for (const name of readdirSync(root())) {
          if (name.endsWith(".copying")) {
            modes.push(statSync(join(root(), name)).mode & 0o777);
          }
        }
        return NODE_READER.read(descriptor, buffer);
      },
    };
    return { reader, modes };
  }

  function withUmask022(action: () => void): void {
    const previous = process.umask(0o022);
    try {
      action();
    } finally {
      process.umask(previous);
    }
  }

  it("is private to its owner while the data is written, then takes the mode", () => {
    const spy = snooping();
    const path = file("a.jsonl", "{}\nrest\n");
    withUmask022(() => {
      replaceHeader(converter(NODE_LINKER, spy.reader), path, { a: 1 });
    });
    expect(spy.modes.length).toBeGreaterThan(0);
    expect(spy.modes.every((mode) => (mode & ~0o600) === 0)).toBe(true);
    expect(modeOf(path)).toBe(0o644);
  });

  it("is private to its owner in the fallback copy of a move as well", () => {
    const spy = snooping();
    const source = file("a.jsonl", "data\n");
    const target = join(root(), "b.jsonl");
    withUmask022(() => {
      moveFile(converter(refusing("EXDEV"), spy.reader), source, target);
    });
    expect(spy.modes.length).toBeGreaterThan(0);
    expect(spy.modes.every((mode) => (mode & ~0o600) === 0)).toBe(true);
    expect(modeOf(target)).toBe(0o644);
  });

  it("is flushed through its writing descriptor after the mode and times", () => {
    replaceHeader(converter(), file("a.jsonl", "{}\n"), { a: 1 });
    expect(orderOfCopy()).toEqual(ORDER);
    trace.events.length = 0;
    moveFile(converter(refusing("EXDEV")), file("b.jsonl", "x\n"), join(root(), "c"));
    expect(orderOfCopy()).toEqual(ORDER);
  });

  it("fails before any rename when the flush fails, in a rewrite", () => {
    const path = file("a.jsonl", "{}\nrest\n");
    trace.failNext = "write";
    expect(thrownCode(() => {
      replaceHeader(converter(), path, { a: 1 });
    })).toBe("EIO");
    expect(text(path)).toBe("{}\nrest\n");
    expect(names()).toEqual(["a.jsonl"]);
  });

  it("fails before the target exists when the flush fails, in a move", () => {
    const source = file("a.jsonl", "data\n");
    trace.failNext = "write";
    expect(thrownCode(() => {
      moveFile(converter(refusing("EXDEV")), source, join(root(), "b.jsonl"));
    })).toBe("EIO");
    expect(text(source)).toBe("data\n");
    expect(names()).toEqual(["a.jsonl"]);
  });

  it("flushes the temp file of a new target before it gets its name", () => {
    const temp = file(".a.jsonl.copying", "data\n");
    const target = join(root(), "a.jsonl");
    const linker: Linker = {
      link: (existing, path) => {
        trace.events.push("link");
        linkSync(existing, path);
      },
    };
    settle(converter(linker), temp, target, { replaceTarget: false, ...AT_MOMENT });
    const flushed = trace.events.indexOf("fsync:temp");
    expect(flushed).toBeGreaterThanOrEqual(0);
    expect(flushed).toBeLessThan(trace.events.indexOf("link"));
  });

  it("leaves no target when the flush of the temp file of a new target fails", () => {
    const temp = file(".a.jsonl.copying", "data\n");
    trace.failNext = "temp";
    expect(thrownCode(() => {
      settle(converter(), temp, join(root(), "a.jsonl"), { replaceTarget: false });
    })).toBe("EIO");
    expect(names()).toEqual([".a.jsonl.copying"]);
  });

  it("never removes a file of another one with the same name", () => {
    const path = file("a.jsonl", "{}\nrest\n");
    const alien = join(root(), `.a.jsonl.${UUID}.copying`);
    writeFileSync(alien, "alien");
    vi.mocked(randomUUID).mockReturnValueOnce(UUID);
    expect(thrownCode(() => {
      replaceHeader(converter(), path, { a: 1 });
    })).toBe("EEXIST");
    expect(text(alien)).toBe("alien");
    expect(text(path)).toBe("{}\nrest\n");
  });

  it("never removes a file of another one in the fallback copy of a move", () => {
    const source = file("a.jsonl", "data\n");
    const alien = join(root(), `.b.jsonl.${UUID}.copying`);
    writeFileSync(alien, "alien");
    vi.mocked(randomUUID).mockReturnValueOnce(UUID);
    expect(thrownCode(() => {
      moveFile(converter(refusing("EXDEV")), source, join(root(), "b.jsonl"));
    })).toBe("EEXIST");
    expect(text(alien)).toBe("alien");
    expect(text(source)).toBe("data\n");
    expect(names()).toEqual([`.b.jsonl.${UUID}.copying`, "a.jsonl"]);
  });

  it("leaves one target without a copy when only the link of the source fails", () => {
    let calls = 0;
    const linker: Linker = {
      link: (existing, path) => {
        calls += 1;
        if (calls === 1) throw systemError("EXDEV");
        linkSync(existing, path);
      },
    };
    const source = file("a.jsonl", "data\n");
    const target = join(root(), "b.jsonl");
    moveFile(converter(linker), source, target);
    expect(text(target)).toBe("data\n");
    expect(statSync(target).nlink).toBe(1);
    expect(names()).toEqual(["b.jsonl"]);
  });
});

describe("Ctrl+C during a copy", () => {
  // The flag rises after the first check: the one before the first chunk is written.
  function afterFirstCheck(): () => boolean {
    let checks = 0;
    return () => {
      checks += 1;
      return checks > 1;
    };
  }

  // The bytes the copy has read: a stop between chunks leaves the end of the source
  // unread, while one after the whole copy has read all of it.
  function counting(): { reader: Reader; bytes: () => number } {
    let total = 0;
    const reader: Reader = {
      ...NODE_READER,
      read: (descriptor, buffer) => {
        const got = NODE_READER.read(descriptor, buffer);
        total += got;
        return got;
      },
    };
    return { reader, bytes: () => total };
  }

  it("stops the fallback copy of a move and leaves the source alone", () => {
    const data = "a".repeat(3 * 64 * 1024);
    const source = file("a.jsonl", data);
    const target = join(root(), "x", "a.jsonl");
    const read = counting();
    const run = converter(refusing("EXDEV"), read.reader, afterFirstCheck());
    expect(thrown(() => {
      moveFile(run, source, target);
    })).toBeInstanceOf(Interrupted);
    expect(read.bytes()).toBeLessThan(data.length);
    expect(text(source)).toBe(data);
    expect(timesOf(source)[1]).toBe(FIRST[1]);
    expect(readdirSync(join(root(), "x"))).toEqual([]);
  });

  it("stops a rewrite and leaves the file as it is", () => {
    const data = `{}\n${"b".repeat(3 * 64 * 1024)}`;
    const path = file("a.jsonl", data, 0o640);
    const inode = statSync(path).ino;
    const read = counting();
    const run = converter(NODE_LINKER, read.reader, afterFirstCheck());
    expect(thrown(() => {
      replaceHeader(run, path, { a: 1 });
    })).toBeInstanceOf(Interrupted);
    expect(read.bytes()).toBeLessThan(data.length);
    expect(text(path)).toBe(data);
    expect(statSync(path).ino).toBe(inode);
    expect(modeOf(path)).toBe(0o640);
    expect(timesOf(path)[1]).toBe(FIRST[1]);
    expect(names()).toEqual(["a.jsonl"]);
  });

  it("stops a copy after its last chunk, before it gets the name of the target", () => {
    const source = file("a.jsonl", "data\n");
    const target = join(root(), "b.jsonl");
    const run = converter(refusing("EXDEV"), NODE_READER, afterFirstCheck());
    expect(thrown(() => {
      moveFile(run, source, target);
    })).toBeInstanceOf(Interrupted);
    expect(text(source)).toBe("data\n");
    expect(names()).toEqual(["a.jsonl"]);
  });
});

describe("dropDuplicate and removeFile", () => {
  it("drops the duplicate and keeps the other file", () => {
    const keep = file("keep", "x");
    const drop = file("drop", "x");
    dropDuplicate(keep, drop);
    expect(names()).toEqual(["keep"]);
  });

  it("removes a file and lets only a missing one pass when asked", () => {
    const path = file("a", "x");
    removeFile(path);
    expect(names()).toEqual([]);
    expect(thrownCode(() => {
      removeFile(path);
    })).toBe("ENOENT");
    removeFile(path, { missingOk: true });
    const inside = join(file("plain", "x"), "child");
    expect(thrownCode(() => {
      removeFile(inside, { missingOk: true });
    })).toBe("ENOTDIR");
    expect(thrownCode(() => {
      removeFile(root());
    })).not.toBe("nothing thrown");
  });
});
