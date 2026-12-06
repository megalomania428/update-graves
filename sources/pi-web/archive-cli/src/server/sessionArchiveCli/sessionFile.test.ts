import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Converter, ReadError } from "./converter.js";
import { NODE_READER, timesOf, type Reader } from "./fileTimes.js";
import { readFixtures } from "./fixtures.testSupport.js";
import { compareText, isObject } from "./json.js";
import type { Options } from "./options.js";
import { ReadOnlyError, SessionFile } from "./sessionFile.js";
import { PiSessionWriter, chainId } from "./sessionWriter.js";

const OPTIONS: Options = {
  dataDir: "/nonexistent/pi-web-archive-data",
  mode: "forward",
  dryRun: false,
  naming: undefined,
  opencode: undefined,
  fixMtime: false,
};
const ROOT = process.getuid?.() === 0;
const HEADER =
  '{"type":"session","id":"019a1b2c-3d4e-7f60-8a7b-9c0d1e2f3a4b",' +
  '"timestamp":"2025-10-09T08:53:20.123Z"}\n';
const STAMP = "2025-10-09T08:53:21.000Z";
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
const SECOND_NS = 1_000_000_000n;

let dir: string | undefined;

afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function tempDir(): string {
  dir ??= mkdtempSync(join(tmpdir(), "pi-web-archive-session-"));
  return dir;
}

function file(contents: string | Uint8Array): string {
  const path = join(tempDir(), "session.jsonl");
  writeFileSync(path, contents);
  return path;
}

function converter(reader: Reader = NODE_READER, lines: string[] = []): Converter {
  return new Converter(OPTIONS, (line) => lines.push(line), {}, tempDir(), reader);
}

function message(role: string, extra = ""): string {
  return `{"type":"message","id":"m-${role}","message":{"role":"${role}"${extra}}}\n`;
}

// The error a broken disk gives, as BrokenFile of the Python tests raises it.
function ioError(path: string): Error {
  const text = `EIO: i/o error, read '${path}'`;
  return Object.assign(new Error(text), { errno: -5, code: "EIO", path });
}

// What the fixture writer of step 023 records of a SessionFile, None as null.
function recorded(stored: SessionFile): Record<string, unknown> {
  return {
    header: stored.header,
    message_count: stored.messageCount,
    name: stored.name ?? null,
    has_name_entry: stored.hasNameEntry,
    first_user_text: stored.firstUserText,
    entry_ids: [...stored.entryIds].sort(compareText),
    last_id: stored.lastId ?? null,
    latest_timestamp: stored.latestTimestamp ?? null,
    names: stored.names,
    foreign: [...stored.foreign].sort(compareText),
    carried: stored.carried(),
  };
}

function lastEntry(path: string): Record<string, unknown> {
  const lines = readFileSync(path, "utf8").split("\n");
  const value: unknown = JSON.parse(lines.at(-2) ?? "");
  if (!isObject(value)) throw new Error("the last line is not an object");
  return value;
}

describe("SessionFile", () => {
  it.each(readFixtures("sessionFile.jsonl"))("reads as Python $args", (fixture) => {
    const [raw] = fixture.args;
    if (!(raw instanceof Uint8Array)) throw new Error("session_file takes bytes");
    expect(recorded(new SessionFile(converter(), file(raw)))).toEqual(fixture.result);
  });

  it("takes only the roles the import writes for imported messages", () => {
    // An agreed deviation from Python (step 023): Python takes every message but an
    // assistant one of another API for the import's, so a session continued in pi by a
    // !cmd or a user message without an answer would be overwritten.
    const imported = [
      message("user"),
      message("toolResult"),
      message("assistant", ',"api":"opencode"'),
    ];
    const stored = new SessionFile(converter(), file(HEADER + imported.join("")));
    expect(stored.foreign).toEqual(new Set());
    const foreign = [
      message("bashExecution", ',"command":"ls"'),
      message("custom"),
      message("branchSummary"),
      '{"type":"message","id":"m-none"}\n',
    ];
    for (const line of foreign) {
      expect(new SessionFile(converter(), file(HEADER + line)).foreign).toEqual(
        new Set(["message"]),
      );
    }
  });

  it("takes a user message with an id off the chain of the import for pi's", () => {
    // An agreed deviation from Python (step 076): pi writes the user message of a
    // continued session before its answer, with a random id.
    const head = `{"type":"session","id":"ses_a","timestamp":"${STAMP}"}\n`;
    const line = (id: string, role: string): string =>
      `{"type":"message","id":"${id}","message":{"role":"${role}"}}\n`;
    const own = line(chainId("ses_a", 1), "user") + line(chainId("ses_a", 2), "user");
    expect(new SessionFile(converter(), file(head + own)).foreign).toEqual(new Set());
    const continued = head + own + line("a1b2c3d4", "user");
    expect(new SessionFile(converter(), file(continued)).foreign).toEqual(
      new Set(["message"]),
    );
    // The import before p010 gave random ids: a file without an id of the chain is told
    // by the roles alone, as in Python.
    const old = head + line("0f1e2d3c", "user") + line("a1b2c3d4", "user");
    expect(new SessionFile(converter(), file(old)).foreign).toEqual(new Set());
  });

  it("takes an id of the chain only from a custom entry as the proof of the chain", () => {
    // The only user message has the id of pi, the chain ids belong to custom entries: the
    // user message is pi's, so the file is foreign.
    const head = `{"type":"session","id":"ses_a","timestamp":"${STAMP}"}\n`;
    const custom = `{"type":"custom","id":"${chainId("ses_a", 1)}","customType":"opencode-import.x"}\n`;
    const user = '{"type":"message","id":"a1b2c3d4","message":{"role":"user"}}\n';
    expect(new SessionFile(converter(), file(head + custom + user)).foreign).toEqual(
      new Set(["message"]),
    );
  });

  it("keeps the last user message of a file with an equal id in the chain", () => {
    // The ids of the numbers 482 and 1191 of the session ses_f6954 are equal, found once
    // by a script: the writer skips 1191, so 1200 entries reach the number 1201, which
    // lies beyond the count of ids.
    const lines: string[] = [];
    const writer = new PiSessionWriter(
      (bytes) => lines.push(new TextDecoder().decode(bytes)),
      { type: "session", version: 3, id: "ses_f6954", timestamp: STAMP, cwd: "/w" },
      [],
    );
    for (let at = 0; at < 1200; at += 1) {
      writer.add("message", 1_760_000_000_000 + at, { message: { role: "user" } });
    }
    expect(chainId("ses_f6954", 482)).toBe(chainId("ses_f6954", 1191));
    const stored = new SessionFile(converter(), file(lines.join("")));
    expect(stored.entryIds.size).toBe(1200);
    expect(stored.lastId).toBe(chainId("ses_f6954", 1201));
    expect(stored.foreign).toEqual(new Set());
    const piLast = `{"type":"message","id":"a1b2c3d4","message":{"role":"user"}}\n`;
    const continued = new SessionFile(converter(), file(lines.join("") + piLast));
    expect(continued.foreign).toEqual(new Set(["message"]));
  });

  it("names a type that is not a string by its JSON", () => {
    // str() of Python gives "5" and "None" as well; a list makes Python fail, and no
    // producer writes either, so this is an environment difference.
    const lines = '{"type":5}\n{"type":null}\n{"type":["a"]}\n';
    expect(new SessionFile(converter(), file(HEADER + lines)).foreign).toEqual(
      new Set(["5", "None", '["a"]']),
    );
  });

  it("reads lines across the chunks of a read", () => {
    const long = "x".repeat(200_000);
    const user = message("user", `,"content":"${long}"`);
    const filler = Array.from({ length: 3000 }, (_, at) => `{"id":"f${String(at)}"}`);
    const path = file(HEADER + user + filler.join("\n"));
    const stored = new SessionFile(converter(), path);
    expect(stored.firstUserText).toBe(long);
    // The ids of the user message and the filler lines, the last one without "\n".
    expect(stored.entryIds.size).toBe(3001);
    expect(stored.lastId).toBe("f2999");
  });

  it("notes the times before the read", () => {
    const path = file(HEADER);
    utimesSync(path, 1_600_000_000, 1_700_000_000);
    const run = converter();
    const stored = new SessionFile(run, path);
    utimesSync(path, 1_650_000_000, 1_700_000_000);
    expect(stored.header["id"]).toBe("019a1b2c-3d4e-7f60-8a7b-9c0d1e2f3a4b");
    expect(run.times.original(path)[0]).toBe(1_600_000_000n * SECOND_NS);
  });

  it("makes a file it cannot read a ReadError", () => {
    const root = tempDir();
    expect(() => new SessionFile(converter(), root)).toThrow(ReadError);
    expect(() => new SessionFile(converter(), join(root, "missing.jsonl"))).toThrow(
      ReadError,
    );
  });

  it("makes a failure after the header a problem of the session", () => {
    // BrokenFile of the Python tests: the header reads, the next read fails.
    const path = file(HEADER + message("user", ',"content":"hi"'));
    let reads = 0;
    const broken: Reader = {
      ...NODE_READER,
      read: (descriptor, buffer) => {
        reads += 1;
        if (reads > 1) throw ioError(path);
        return Buffer.from(HEADER).copy(buffer);
      },
    };
    const lines: string[] = [];
    const run = converter(broken, lines);
    run.unreadable("the session", () => new SessionFile(run, path));
    expect(lines).toEqual([
      `problem: cannot read ${path}: i/o error, the session left as is`,
    ]);
    const other: Reader = {
      ...NODE_READER,
      read: () => {
        throw new TypeError("not a read error");
      },
    };
    expect(() => new SessionFile(converter(other), path)).toThrow(TypeError);
  });
});

describe("SessionFile.appendName", () => {
  it("adds a name as old as the latest entry and keeps the file times", () => {
    const path = file(
      `${HEADER}{"type":"message","id":"m1","timestamp":"${STAMP}",` +
        `"message":{"role":"user","content":"hi"}}`,
    );
    utimesSync(path, 1_600_000_000, 1_700_000_000);
    const run = converter();
    const stored = new SessionFile(run, path);
    stored.appendName("Fix the build");
    // Times first: a read moves the access time on relatime file systems.
    expect(timesOf(path)).toEqual([
      1_600_000_000n * SECOND_NS,
      1_700_000_000n * SECOND_NS,
    ]);
    const entry = lastEntry(path);
    expect(Object.keys(entry)).toEqual(["type", "id", "parentId", "timestamp", "name"]);
    expect(entry).toMatchObject({
      type: "session_info",
      parentId: "m1",
      timestamp: STAMP,
      name: "Fix the build",
    });
    const id = entry["id"];
    if (typeof id !== "string") throw new Error("the id is not a string");
    expect(id).toMatch(/^[0-9a-f]{8}$/u);
    // The file had no "\n" at its end: the old last line stays whole.
    expect(readFileSync(path, "utf8").split("\n")).toHaveLength(4);
    expect(stored.lastId).toBe(id);
    expect(stored.entryIds.has(id)).toBe(true);
    expect(stored.name).toBe("Fix the build");
    expect(stored.hasNameEntry).toBe(true);
    // As in Python, the names read from the file and the latest time stay as they were.
    expect(stored.names).toEqual([]);
    expect(stored.latestTimestamp).toBe(STAMP);
    stored.appendName("");
    expect(lastEntry(path)["parentId"]).toBe(id);
    expect(stored.name).toBeUndefined();
  });

  it("gives a file without entries the current time and no parent", () => {
    const path = file("");
    const stored = new SessionFile(converter(), path);
    const before = Date.now();
    stored.appendName("A");
    const after = Date.now();
    const entry = lastEntry(path);
    expect(entry["parentId"]).toBeNull();
    expect(entry["timestamp"]).toMatch(ISO);
    const written = Date.parse(String(entry["timestamp"]));
    expect(written).toBeGreaterThanOrEqual(before);
    expect(written).toBeLessThanOrEqual(after);
    expect(readFileSync(path, "utf8").split("\n")).toHaveLength(2);
  });

  it("writes a lone surrogate of a name as a replacement character", () => {
    // Python fails on it; the other session lines replace it as well.
    const path = file(HEADER);
    const stored = new SessionFile(converter(), path);
    stored.appendName("a\uD800b");
    expect(lastEntry(path)["name"]).toBe("a\uFFFDb");
    expect(stored.name).toBe("a\uFFFDb");
  });

  it.skipIf(ROOT)("refuses a read-only file before any write", () => {
    const path = file(HEADER);
    chmodSync(path, 0o444);
    const stored = new SessionFile(converter(), path);
    expect(() => {
      stored.appendName("A");
    }).toThrow(new ReadOnlyError(path));
    expect(readFileSync(path, "utf8")).toBe(HEADER);
    expect(stored.hasNameEntry).toBe(false);
  });
});
