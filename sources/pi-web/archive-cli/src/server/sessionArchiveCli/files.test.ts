import {
  chmodSync,
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Converter, ReadError } from "./converter.js";
import { NODE_READER, type Reader } from "./fileTimes.js";
import {
  createdMs,
  fileKey,
  fsyncDir,
  fsyncFile,
  headerMs,
  makeDirs,
  parseJsonLine,
  readHeader,
  readJson,
  reasonOf,
  writeJson,
} from "./files.js";
import { readFixtures } from "./fixtures.testSupport.js";
import { isObject } from "./json.js";
import type { Options } from "./options.js";

const OPTIONS: Options = {
  dataDir: "/nonexistent/pi-web-archive-data",
  mode: "forward",
  dryRun: false,
  naming: undefined,
  opencode: undefined,
  fixMtime: false,
};
const FUNCTIONS: Record<string, (...args: never[]) => unknown> = {
  created_ms: createdMs,
  file_key: fileKey,
  parse_json_line: parseJsonLine,
};
const ROOT = process.getuid?.() === 0;

let dir: string | undefined;

afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function tempDir(): string {
  dir = mkdtempSync(join(tmpdir(), "pi-web-archive-files-"));
  return dir;
}

function converter(reader: Reader = NODE_READER, lines: string[] = []): Converter {
  return new Converter(OPTIONS, (line) => lines.push(line), {}, dir ?? "/", reader);
}

// The error a broken disk gives, as BrokenFile of the Python tests raises it.
function ioError(path: string): Error {
  const message = `EIO: i/o error, open '${path}'`;
  return Object.assign(new Error(message), { errno: -5, code: "EIO", path });
}

// The code of the error an action throws.
function thrownCode(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return isObject(error) ? error["code"] : error;
  }
  return "nothing thrown";
}

describe("file helpers", () => {
  it.each(readFixtures("files.jsonl"))("$fn matches Python for $args", (fixture) => {
    expect(fixture.error).toBeUndefined();
    // None of Python is undefined here.
    const expected = fixture.result === null ? undefined : fixture.result;
    if (fixture.fn === "header_ms") {
      // header_ms of Python read a file with these bytes.
      const path = join(tempDir(), "session.jsonl");
      const [raw] = fixture.args;
      if (!(raw instanceof Uint8Array)) throw new Error("header_ms takes bytes");
      writeFileSync(path, raw);
      expect(headerMs(converter(), path)).toEqual(expected);
      return;
    }
    const fn = FUNCTIONS[fixture.fn];
    if (fn === undefined) throw new Error(`no function for ${fixture.fn}`);
    expect(Reflect.apply(fn, undefined, fixture.args)).toEqual(expected);
  });

  it("reads the whole first line and notes the times before the read", () => {
    const path = join(tempDir(), "a.jsonl");
    const text = "x".repeat(200_000);
    writeFileSync(path, `{"text":"${text}"}`);
    utimesSync(path, 1_600_000_000, 1_700_000_000);
    const run = converter();
    expect(readHeader(run, path)).toEqual({ text });
    utimesSync(path, 1_650_000_000, 1_700_000_000);
    expect(run.times.original(path)[0]).toBe(1_600_000_000_000_000_000n);
    expect(readHeader(run, join(dir ?? "/", "missing.jsonl"))).toEqual({});
    expect(readHeader(run, dir ?? "/")).toEqual({});
  });

  it("makes a failed read a problem of the session", () => {
    const path = join(tempDir(), "a.jsonl");
    writeFileSync(path, "{}\n");
    const lines: string[] = [];
    const failOpen: Reader = {
      ...NODE_READER,
      open: (name) => {
        throw ioError(name);
      },
    };
    const run = converter(failOpen, lines);
    run.unreadable("the session", () => readHeader(run, path));
    // The reason is the text libuv gives, where Python prints "Input/output error" of
    // strerror(); the golden run does not compare stdout.
    expect(lines).toEqual([
      `problem: cannot read ${path}: i/o error, the session left as is`,
    ]);
    const failRead: Reader = {
      ...NODE_READER,
      read: () => {
        throw ioError(path);
      },
    };
    expect(() => readHeader(converter(failRead), path)).toThrow(ReadError);
    const failOther: Reader = {
      ...NODE_READER,
      open: () => {
        throw new TypeError("not a read error");
      },
    };
    expect(() => readHeader(converter(failOther), path)).toThrow(TypeError);
  });

  it("gives the code of a system error where the message function is absent", () => {
    const error = Object.assign(new Error("x"), { errno: -5, code: "EIO" });
    expect(reasonOf(error, undefined)).toBe("EIO");
    expect(reasonOf(error, () => "i/o error")).toBe("i/o error");
    const bare = Object.assign(new Error("x"), { errno: -5 });
    expect(reasonOf(bare, undefined)).toBe("error -5");
  });

  it("reads JSON as strict UTF-8 that may not start with a BOM", () => {
    const path = join(tempDir(), "a.json");
    writeFileSync(path, '{"a": [1, "\u0444"]}\n');
    expect(readJson(path)).toEqual({ a: [1, "\u0444"] });
    writeFileSync(path, '\ufeff{"a": 1}');
    expect(() => readJson(path)).toThrow(SyntaxError);
    writeFileSync(path, Buffer.from([0x22, 0xff, 0x22]));
    expect(() => readJson(path)).toThrow(TypeError);
    expect(thrownCode(() => readJson(join(dir ?? "/", "missing.json")))).toBe("ENOENT");
  });

  it("makes the missing directories and names the parents of the new ones", () => {
    const root = tempDir();
    const deep = join(root, "a", "b", "c");
    expect(makeDirs(deep)).toEqual([join(root, "a", "b"), join(root, "a"), root]);
    expect(makeDirs(deep)).toEqual([]);
  });

  it("writes JSON as Python with indent=2 in one step", () => {
    const root = tempDir();
    const path = join(root, "2025", "10", "summary.json");
    const lines: string[] = [];
    const say = (line: string): void => {
      lines.push(line);
    };
    writeJson(say, path, { a: 1 }, true);
    expect(lines).toEqual([`would write ${path}`]);
    expect(readdirSync(root)).toEqual([]);
    writeJson(say, path, { b: [1, { c: "\u0444" }], d: {}, e: [] }, false);
    const data = {
      b: [1, { c: "\u0444" }, undefined],
      d: {},
      e: [],
      f: "\ud800",
      g: undefined,
    };
    writeJson(say, path, data, false);
    const expected = [
      "{",
      '  "b": [',
      "    1,",
      "    {",
      '      "c": "\u0444"',
      "    },",
      "    null",
      "  ],",
      '  "d": {},',
      '  "e": [],',
      // A lone surrogate is escaped where Python fails to write it, as agreed.
      '  "f": "\\ud800",',
      // None of Python is undefined, which json.dumps() writes as null.
      '  "g": null',
      "}",
      "",
    ].join("\n");
    expect(readFileSync(path, "utf8")).toBe(expected);
    expect(readdirSync(join(root, "2025", "10"))).toEqual(["summary.json"]);
    expect(lines).toEqual([`would write ${path}`]);
    writeJson(say, path, undefined, false);
    expect(readFileSync(path, "utf8")).toBe("null\n");
  });

  it("replaces the file by a rename: a reader keeps the old content", () => {
    const path = join(tempDir(), "summary.json");
    const say = (): void => undefined;
    writeJson(say, path, { old: true }, false);
    const before = readFileSync(path, "utf8");
    const inode = statSync(path).ino;
    const descriptor = openSync(path, "r");
    try {
      writeJson(say, path, { fresh: 1 }, false);
      const buffer = Buffer.alloc(before.length + 100);
      const count = readSync(descriptor, buffer, 0, buffer.length, 0);
      expect(buffer.subarray(0, count).toString("utf8")).toBe(before);
    } finally {
      closeSync(descriptor);
    }
    expect(statSync(path).ino).not.toBe(inode);
    expect(readFileSync(path, "utf8")).toBe('{\n  "fresh": 1\n}\n');
  });

  it.each([
    ["a symbol", Symbol("x")],
    ["a function", () => 1],
    ["a symbol in an object", { a: Symbol("x") }],
    ["a function in an object", { a: () => 1 }],
    ["a symbol in an array", [1, Symbol("x")]],
    ["a function in an array", [() => 1]],
    ["a bigint", 1n],
  ])("throws TypeError for %s and leaves the file and the directory", (_name, value) => {
    const root = tempDir();
    const path = join(root, "summary.json");
    const say = (): void => undefined;
    writeJson(say, path, { keep: 1 }, false);
    expect(() => {
      writeJson(say, path, value, false);
    }).toThrow(TypeError);
    expect(readFileSync(path, "utf8")).toBe('{\n  "keep": 1\n}\n');
    expect(readdirSync(root)).toEqual(["summary.json"]);
  });

  it("flushes files and directories", () => {
    const root = tempDir();
    const path = join(root, "a.json");
    writeFileSync(path, "{}");
    fsyncFile(path);
    fsyncDir(root);
    expect(thrownCode(() => {
      fsyncDir(join(root, "missing"));
    })).toBe("ENOENT");
  });

  it.skipIf(ROOT)("flushes read-only files and skips closed directories", () => {
    const root = tempDir();
    const path = join(root, "a.json");
    writeFileSync(path, "{}");
    chmodSync(path, 0o444);
    fsyncFile(path);
    const closed = join(root, "closed");
    const writeOnly = join(root, "write-only");
    mkdirSync(closed);
    mkdirSync(writeOnly);
    chmodSync(closed, 0);
    chmodSync(writeOnly, 0o300);
    try {
      fsyncDir(closed);
      // A directory the command could change but cannot open is an error.
      expect(thrownCode(() => {
        fsyncDir(writeOnly);
      })).toBe("EACCES");
    } finally {
      chmodSync(closed, 0o700);
      chmodSync(writeOnly, 0o700);
    }
  });
});
