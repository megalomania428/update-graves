import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { summaryPathFor } from "../sessions/sessionArchiveStore.js";
import { projectDirName } from "./common.js";
import { Converter, ReadError } from "./converter.js";
import {
  ArchiveEntry,
  entryFile,
  entryMoment,
  findProjectFile,
  layoutMoment,
  TreeSlot,
} from "./entries.js";
import { NODE_READER, type Reader } from "./fileTimes.js";
import { readFixtures, type Fixture } from "./fixtures.testSupport.js";
import type { Options } from "./options.js";

const OPTIONS: Options = {
  dataDir: "/nonexistent/pi-web-archive-data",
  mode: "forward",
  dryRun: false,
  naming: undefined,
  opencode: undefined,
  fixMtime: false,
};
// The tree root the fixtures of step 024 lay slots out under.
const ROOT = "/data/archived-projects";
const FIXTURES = readFixtures("entries.jsonl");
const FIELDS = {
  sessionId: "ses_p",
  cwd: "/work/p",
  archivedAt: "2025-10-09T09:00:00.000Z",
  originalPath: "/sessions/plain.jsonl",
  messageCount: 4,
  name: "Fix the build",
  parentSessionPath: "/sessions/parent.jsonl",
};
const HEADER = '{"type":"session","id":"ses_p"}\n';
// A UUIDv7 with the largest time, in the year 10889.
const LAST_UUID_V7 = "ffffffff-ffff-7fff-bfff-ffffffffffff";

let dir: string | undefined;

afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function tempDir(): string {
  dir ??= mkdtempSync(join(tmpdir(), "pi-web-archive-entries-"));
  return dir;
}

function converter(reader: Reader = NODE_READER): Converter {
  return new Converter(OPTIONS, () => undefined, {}, tempDir(), reader);
}

function cases(fn: string): Fixture[] {
  return FIXTURES.filter((fixture) => fixture.fn === fn);
}

function isList(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function text(value: unknown): string {
  if (typeof value !== "string") throw new Error("a fixture argument is not a string");
  return value;
}

// What the fixture writer of step 024 records of a record, None as null.
function recorded(entry: ArchiveEntry): Record<string, unknown> {
  return {
    session_id: entry.sessionId,
    cwd: entry.cwd,
    archived_at: entry.archivedAt,
    original_path: entry.originalPath,
    message_count: entry.messageCount,
    name: entry.name ?? null,
    parent_session_path: entry.parentSessionPath ?? null,
    file_name: entry.fileName,
    summary: entry.toSummary(),
  };
}

// The error of a call as the fixtures write it: "<class>: <text>".
function failure(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    if (error instanceof Error) return `${error.name}: ${error.message}`;
    throw error;
  }
  throw new Error("the call did not fail");
}

// A tree of the fixtures under a new directory: [path, bytes] is a file, [path, null]
// a directory.
function build(tree: unknown): string {
  const root = tempDir();
  for (const item of isList(tree) ? tree : []) {
    const [path, raw] = isList(item) ? item : [];
    const target = join(root, text(path));
    if (raw instanceof Uint8Array) {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, raw);
    } else {
      mkdirSync(target, { recursive: true });
    }
  }
  return root;
}

function local(root: string, path: string | undefined): string | null {
  return path === undefined ? null : relative(root, path);
}

function plainFile(contents: string): string {
  const path = join(tempDir(), "work-p--", "2025", "10", "05", "plain.jsonl");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
  return path;
}

// The error a broken disk gives, as BrokenFile of the Python tests raises it.
function brokenReader(): Reader {
  return {
    ...NODE_READER,
    read: () => {
      throw Object.assign(new Error("EIO: i/o error, read"), { errno: -5, code: "EIO" });
    },
  };
}

describe("ArchiveEntry", () => {
  it.each(cases("from_summary"))("reads a record as Python $args", (fixture) => {
    const [data] = fixture.args;
    if (fixture.error === undefined) {
      expect(recorded(ArchiveEntry.fromSummary(data))).toEqual(fixture.result);
    } else {
      expect(failure(() => ArchiveEntry.fromSummary(data))).toBe(fixture.error);
    }
  });

  it.each(cases("same_session"))("compares sessions as Python $args", (fixture) => {
    const [first, second] = fixture.args;
    const entry = ArchiveEntry.fromSummary(first);
    expect(entry.sameSession(ArchiveEntry.fromSummary(second))).toBe(fixture.result);
  });

  it("writes the keys of a record in the order of Python", () => {
    expect(Object.keys(new ArchiveEntry(FIELDS).toSummary())).toEqual([
      "sessionId",
      "cwd",
      "archivedAt",
      "originalPath",
      "messageCount",
      "name",
      "parentSessionPath",
    ]);
  });

  it("takes messageCount as JSON.parse gives it", () => {
    // int of Python takes true and refuses 1.0. JSON.parse gives 1.0 as the number 1 and
    // true as a boolean; no producer writes either, so this is an environment difference.
    const read: unknown = JSON.parse(
      '{"sessionId":"s","cwd":"/w","archivedAt":"a","originalPath":"/o.jsonl",' +
        '"messageCount":1.0}',
    );
    expect(ArchiveEntry.fromSummary(read).messageCount).toBe(1);
    expect(() => ArchiveEntry.fromSummary({ ...FIELDS, messageCount: true })).toThrow(
      new TypeError("summary entry needs an integer messageCount"),
    );
  });

  it("names a file as basename does", () => {
    // Path.name of Python gives "p" for "/o/p/."; no producer writes such a path, so
    // this is an environment difference.
    expect(new ArchiveEntry({ ...FIELDS, originalPath: "/o/p/." }).fileName).toBe(".");
  });

  it("copies a record apart from the one a summary keeps", () => {
    const kept = new ArchiveEntry(FIELDS);
    const changed = kept.copy();
    expect(changed).not.toBe(kept);
    expect(changed.equals(kept)).toBe(true);
    changed.name = "Other";
    changed.messageCount = 9;
    expect(kept.name).toBe(FIELDS.name);
    expect(kept.messageCount).toBe(FIELDS.messageCount);
    expect(changed.equals(kept)).toBe(false);
  });

  it("compares all seven fields, an empty text apart from a missing one", () => {
    const kept = new ArchiveEntry(FIELDS);
    const others = [
      { ...FIELDS, sessionId: "ses_q" },
      { ...FIELDS, cwd: "/work/q" },
      { ...FIELDS, archivedAt: "2025-10-10T09:00:00.000Z" },
      { ...FIELDS, originalPath: "/sessions/other.jsonl" },
      { ...FIELDS, messageCount: 5 },
      { ...FIELDS, name: "Other" },
      { ...FIELDS, parentSessionPath: undefined },
    ];
    for (const other of others) expect(new ArchiveEntry(other).equals(kept)).toBe(false);
    const empty = new ArchiveEntry({ ...FIELDS, name: "", parentSessionPath: "" });
    const noName = new ArchiveEntry({
      ...FIELDS,
      name: undefined,
      parentSessionPath: "",
    });
    expect(empty.equals(noName)).toBe(false);
    const parent = new ArchiveEntry({ ...FIELDS, parentSessionPath: "" });
    const noParent = new ArchiveEntry({ ...FIELDS, parentSessionPath: undefined });
    expect(parent.equals(noParent)).toBe(false);
  });
});

describe("TreeSlot", () => {
  it.each(cases("tree_slot"))("lays a slot out as Python $args", (fixture) => {
    const [cwd, moment] = fixture.args;
    if (typeof moment !== "number") throw new Error("tree_slot takes a moment");
    const slot = TreeSlot.at(ROOT, text(cwd), moment);
    const { monthDir, dayDir, summary } = slot;
    expect({ month_dir: monthDir, day_dir: dayDir, summary }).toEqual(fixture.result);
    // The daemon lays the summary out, so a change of its layout must show here.
    expect(summary).toBe(summaryPathFor(join(ROOT, projectDirName(text(cwd))), moment));
  });

  it("refuses a moment out of the years of Python", () => {
    // The rule agreed at step 024: datetime of Python fails out of the years 1-9999,
    // where archiveDay of the daemon gives the directory 0000 or a cut six-digit year.
    const outside: readonly (readonly [number, string])[] = [
      [-62135596800001, "year 0 is out of range"],
      [253402300800000, "year 10000 is out of range"],
      [281474976710655, "year 10889 is out of range"],
      [Number.NaN, "year NaN is out of range"],
    ];
    for (const [moment, message] of outside) {
      expect(() => TreeSlot.at(ROOT, "/work/p", moment)).toThrow(new RangeError(message));
      expect(() => layoutMoment(moment)).toThrow(RangeError);
    }
    expect(layoutMoment(-62135596800000)).toBe(-62135596800000);
    expect(layoutMoment(253402300799999)).toBe(253402300799999);
  });
});

describe("entryMoment", () => {
  it.each(cases("entry_moment"))("dates a session as Python $args", (fixture) => {
    const [sessionId, name, raw] = fixture.args;
    const path = join(tempDir(), text(name));
    if (raw instanceof Uint8Array) writeFileSync(path, raw);
    const entry = new ArchiveEntry({
      ...FIELDS,
      sessionId: text(sessionId),
      originalPath: "/old/other.jsonl",
    });
    expect(entryMoment(converter(), entry, path) ?? null).toBe(fixture.result);
  });

  it("stops on a header that cannot be read", () => {
    const path = plainFile(HEADER);
    const entry = new ArchiveEntry(FIELDS);
    expect(() => entryMoment(converter(brokenReader()), entry, path)).toThrow(ReadError);
  });
});

describe("findProjectFile", () => {
  it.each(cases("find_project_file"))("finds a file as Python $args", (fixture) => {
    const [tree, cwd, sessionId, name] = fixture.args;
    const root = build(tree);
    const id = text(sessionId);
    const found = findProjectFile(converter(), root, text(cwd), id, text(name));
    expect(local(root, found)).toBe(fixture.result);
  });
});

describe("entryFile", () => {
  it.each(cases("entry_file"))("finds a record file as Python $args", (fixture) => {
    const [tree, month, data] = fixture.args;
    const root = build(tree);
    const entry = ArchiveEntry.fromSummary(data);
    const found = entryFile(converter(), join(root, text(month)), entry);
    expect(local(root, found)).toBe(fixture.result);
  });

  it("follows a link to a day directory, as is_dir() of Python does", () => {
    const root = tempDir();
    const real = join(root, "elsewhere");
    mkdirSync(real);
    writeFileSync(join(real, "plain.jsonl"), HEADER);
    const month = join(root, "work-p--", "2025", "10");
    mkdirSync(month, { recursive: true });
    symlinkSync(real, join(month, "12"));
    const found = entryFile(converter(), month, new ArchiveEntry(FIELDS));
    expect(found).toBe(join(month, "12", "plain.jsonl"));
  });

  it("stops on a file of the record that cannot be read", () => {
    const path = plainFile(HEADER);
    const month = dirname(dirname(path));
    const entry = new ArchiveEntry(FIELDS);
    expect(() => entryFile(converter(brokenReader()), month, entry)).toThrow(ReadError);
  });

  it("refuses a record whose id dates it out of the years of Python", () => {
    const entry = new ArchiveEntry({ ...FIELDS, sessionId: LAST_UUID_V7 });
    expect(() => entryFile(converter(), join(tempDir(), "month"), entry)).toThrow(
      new RangeError("year 10889 is out of range"),
    );
  });
});
