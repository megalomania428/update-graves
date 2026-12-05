import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Converter, ReadError, type Say } from "./converter.js";
import { ArchiveEntry } from "./entries.js";
import { writeJson } from "./files.js";
import { readFixtures, type Fixture } from "./fixtures.testSupport.js";
import { Interrupted } from "./interrupt.js";
import { isObject } from "./json.js";
import type { Options } from "./options.js";
import {
  flatRecord,
  originalDirs,
  readIndex,
  readSummary,
  recordCount,
  recordFileName,
  Summaries,
} from "./summaries.js";

const OPTIONS: Options = {
  dataDir: "/nonexistent/pi-web-archive-data",
  mode: "forward",
  dryRun: false,
  naming: undefined,
  opencode: undefined,
  fixMtime: false,
};
const FIXTURES = readFixtures("summaries.jsonl");
const FIELDS = {
  sessionId: "ses_a",
  cwd: "/work/p",
  archivedAt: "2025-10-09T09:00:00.000Z",
  originalPath: "/sessions/a.jsonl",
  messageCount: 4,
};
const HEADER = '{"type":"session","id":"ses_a"}\n';
const FLAT_KEYS = [
  "sessionId",
  "cwd",
  "archivedAt",
  "originalPath",
  "archivePath",
  "created",
  "modified",
  "messageCount",
  "firstMessage",
];

let dir: string | undefined;

afterEach(() => {
  vi.restoreAllMocks();
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function tempDir(): string {
  dir ??= mkdtempSync(join(tmpdir(), "pi-web-archive-summaries-"));
  return dir;
}

function converter(
  options: Partial<Options> = {},
  say: Say = () => undefined,
  interrupted = (): boolean => false,
): Converter {
  const all = { ...OPTIONS, ...options };
  return new Converter(all, say, {}, tempDir(), undefined, undefined, interrupted);
}

function cases(fn: string): Fixture[] {
  const found = FIXTURES.filter((fixture) => fixture.fn === fn);
  expect(found.length).toBeGreaterThan(0);
  return found;
}

function record(value: unknown): Record<string, unknown> {
  if (!isObject(value)) throw new Error("a fixture record is not an object");
  return value;
}

function text(value: unknown): string {
  if (typeof value !== "string") throw new Error("a fixture argument is not a string");
  return value;
}

function entry(fields: Partial<typeof FIELDS & { name: string }> = {}): ArchiveEntry {
  return new ArchiveEntry({ ...FIELDS, ...fields });
}

function first(entries: readonly ArchiveEntry[]): ArchiveEntry {
  const found = entries[0];
  if (found === undefined) throw new Error("the summary has no record");
  return found;
}

// A session file in its own directory per fixture; null of a fixture is a missing file.
function sessionPath(index: number, name: string, raw: unknown): string {
  const path = join(tempDir(), String(index), name);
  mkdirSync(dirname(path), { recursive: true });
  if (raw instanceof Uint8Array || typeof raw === "string") writeFileSync(path, raw);
  return path;
}

function summaryFile(path: string, entries: readonly ArchiveEntry[]): void {
  mkdirSync(dirname(path), { recursive: true });
  const data = { version: 1, sessions: entries.map((item) => item.toSummary()) };
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
}

function written(path: string, contents: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
  return path;
}

// The session ids a summary on disk holds, none for a missing one.
function onDisk(path: string): string[] {
  return existsSync(path) ? readSummary(path).map((item) => item.sessionId) : [];
}

// The error of a call as "<class>: <text>".
function failure(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    if (error instanceof Error) return `${error.name}: ${error.message}`;
    throw error;
  }
  throw new Error("the call did not fail");
}

function noSpace(): Error {
  return Object.assign(new Error("No space left on device"), { code: "ENOSPC" });
}

describe("fixtures of the Python functions", () => {
  it("names the file of an index record", () => {
    for (const fixture of cases("record_file_name")) {
      expect(recordFileName(record(fixture.args[0]))).toBe(fixture.result);
    }
  });

  it("takes the message count of a record or of its file", () => {
    cases("record_count").forEach((fixture, index) => {
      const [data, raw] = fixture.args;
      const path = sessionPath(index, "count.jsonl", raw);
      const count = (): number => recordCount(converter(), record(data), path);
      if (fixture.error === "ReadError") expect(count).toThrow(ReadError);
      else expect(count()).toBe(fixture.result);
    });
  });

  it("builds the flat record of a session file", () => {
    cases("flat_record").forEach((fixture, index) => {
      const [data, name, raw, target] = fixture.args;
      const path = sessionPath(index, text(name), raw);
      const archived = ArchiveEntry.fromSummary(data);
      const build = (): unknown => flatRecord(converter(), archived, path, text(target));
      if (fixture.error === "ReadError") expect(build).toThrow(ReadError);
      else expect(build()).toEqual(fixture.result);
    });
  });
});

describe("readSummary", () => {
  it("reads the records of a summary in their order", () => {
    const path = join(tempDir(), "summary.json");
    summaryFile(path, [entry({ sessionId: "ses_b" }), entry({ cwd: "/work//p" })]);
    const read = readSummary(path);
    expect(read.map((item) => [item.sessionId, item.cwd])).toEqual([
      ["ses_b", "/work/p"],
      ["ses_a", "/work/p"],
    ]);
  });

  it("takes a missing summary as empty", () => {
    expect(readSummary(join(tempDir(), "missing", "summary.json"))).toEqual([]);
  });

  it("refuses a summary it cannot read as a whole", () => {
    const path = join(tempDir(), "summary.json");
    const version = `unsupported summary version in ${path}`;
    const refused: [string, string][] = [
      ["[]", `TypeError: summary ${path} is not an object`],
      ['{"version":2,"sessions":[]}', `RangeError: ${version}`],
      ['{"sessions":[]}', `RangeError: ${version}`],
      ['{"version":1}', `TypeError: summary without sessions ${path}`],
      ['{"version":1,"sessions":{}}', `TypeError: summary without sessions ${path}`],
      [
        '{"version":1,"sessions":[{"sessionId":"ses_a"}]}',
        "TypeError: summary entry needs an integer messageCount",
      ],
    ];
    for (const [contents, error] of refused) {
      written(path, contents);
      expect(failure(() => readSummary(path))).toBe(error);
    }
    written(path, "not json");
    expect(failure(() => readSummary(path))).toMatch(/^SyntaxError: /u);
  });
});

describe("readIndex", () => {
  it("keeps the object records as they are and drops the rest", () => {
    const path = written(
      join(tempDir(), "archived-sessions.json"),
      '{"version":7,"sessions":[{"sessionId":"a","extra":1},5,null,[],"x",{}]}',
    );
    expect(readIndex(path)).toEqual([{ sessionId: "a", extra: 1 }, {}]);
  });

  it("takes a missing index as empty", () => {
    expect(readIndex(join(tempDir(), "archived-sessions.json"))).toEqual([]);
  });

  it("refuses an index without a list of sessions", () => {
    const path = join(tempDir(), "archived-sessions.json");
    for (const contents of ["[]", '"x"', "{}", '{"sessions":{}}', '{"sessions":null}']) {
      written(path, contents);
      expect(failure(() => readIndex(path))).toBe(
        `TypeError: unsupported archive index ${path}`,
      );
    }
  });
});

describe("originalDirs", () => {
  it("keeps the directory of the first record of every project", () => {
    const dirs = originalDirs([
      { cwd: "/work/p", originalPath: "/s/p/a.jsonl" },
      { cwd: "/work//p", originalPath: "/s/other/b.jsonl" },
      { cwd: "/work/q", originalPath: "" },
      { cwd: "", originalPath: "/s/x/c.jsonl" },
      { cwd: 5, originalPath: "/s/x/c.jsonl" },
      { cwd: "/work/s", originalPath: 5 },
      { cwd: "/work/r", originalPath: "d.jsonl" },
    ]);
    expect([...dirs]).toEqual([
      ["/work/p", "/s/p"],
      ["/work/r", "."],
    ]);
  });
});

// Differences of Node from Python that no producer of the archive meets, so they are
// not emulated: Path drops "." and "//" parts that basename and dirname keep, int
// takes true and refuses 1.0, which JSON.parse gives as 1.
describe("differences of the environment from Python", () => {
  // No golden case runs these functions on their own, so these expectations hold them.
  it("keeps the parts of a path that Path drops", () => {
    expect(recordFileName({ archivePath: "/s/." })).toBe(".");
    const dirs = originalDirs([
      { cwd: "/work/p", originalPath: "/s//p/a.jsonl" },
      { cwd: "/work/q", originalPath: "/s/./q/b.jsonl" },
    ]);
    expect([...dirs]).toEqual([
      ["/work/p", "/s//p"],
      ["/work/q", "/s/./q"],
    ]);
  });

  it("reads the file for a count true and takes a count 1.0 as it is", () => {
    const user = '{"type":"message","message":{"role":"user","content":"x"}}\n';
    const path = sessionPath(0, "a.jsonl", `${HEADER}${user}${user}`);
    expect(recordCount(converter(), { messageCount: true }, path)).toBe(2);
    const index = written(
      join(tempDir(), "archived-sessions.json"),
      '{"sessions":[{"messageCount":1.0}]}',
    );
    const missing = join(tempDir(), "missing.jsonl");
    const count = (item: Record<string, unknown>): number =>
      recordCount(converter(), item, missing);
    expect(readIndex(index).map(count)).toEqual([1]);
  });

  it("refuses a summary version true", () => {
    const contents = '{"version":true,"sessions":[]}';
    const path = written(join(tempDir(), "summary.json"), contents);
    expect(failure(() => readSummary(path))).toBe(
      `RangeError: unsupported summary version in ${path}`,
    );
  });
});

describe("flatRecord", () => {
  it("writes the keys of a flat record in the order of Python", () => {
    const path = sessionPath(0, "a.jsonl", HEADER);
    const full = flatRecord(
      converter(),
      entry({ name: "Named" }),
      path,
      "/data/archived-sessions/a.jsonl",
    );
    expect(Object.keys(full)).toEqual([...FLAT_KEYS, "name"]);
    const parent = entry();
    parent.parentSessionPath = "";
    const bare = flatRecord(converter(), parent, path, "/data/archived-sessions/a.jsonl");
    expect(Object.keys(bare)).toEqual([...FLAT_KEYS, "parentSessionPath"]);
  });
});

// The script exits with code 2 on a lone surrogate it writes to JSON. The command
// escapes it as JSON.stringify does: the user's answer in "Decisions" of the roadmap,
// listed in the differences in sources/pi-web/README.md.
describe("a lone surrogate", () => {
  it("is written escaped in the name of a summary record", () => {
    const path = join(tempDir(), "work-p--", "2025", "10", "summary.json");
    const summaries = new Summaries(() => undefined, false);
    summaries.upsert(path, entry({ name: "cut \ud800" }));
    summaries.flush();
    expect(readFileSync(path, "utf8")).toContain('"name": "cut \\ud800"');
    expect(first(readSummary(path)).name).toBe("cut \ud800");
  });

  it("is written escaped in the first message of a flat record", () => {
    const user = '{"type":"message","message":{"role":"user","content":"cut \\ud800"}}\n';
    const path = sessionPath(0, "a.jsonl", `${HEADER}${user}`);
    const target = "/data/archived-sessions/a.jsonl";
    const flat = flatRecord(converter(), entry(), path, target);
    expect(flat["firstMessage"]).toBe("cut \ud800");
    const index = join(tempDir(), "archived-sessions.json");
    writeJson(() => undefined, index, { sessions: [flat] }, false);
    expect(readFileSync(index, "utf8")).toContain('"firstMessage": "cut \\ud800"');
  });
});

describe("Summaries", () => {
  it("reads a summary once and hands out the same list", () => {
    const path = join(tempDir(), "summary.json");
    summaryFile(path, [entry()]);
    const summaries = new Summaries(() => undefined, false);
    const read = summaries.entries(path);
    rmSync(path);
    expect(summaries.entries(path)).toBe(read);
    expect(summaries.loaded.get(path)).toBe(read);
  });

  it("replaces the record of the same session in place and appends the others", () => {
    const path = join(tempDir(), "summary.json");
    summaryFile(path, [entry(), entry({ sessionId: "ses_b" })]);
    const summaries = new Summaries(() => undefined, false);
    summaries.upsert(path, entry({ messageCount: 9 }));
    summaries.upsert(path, entry({ cwd: "/work/q" }));
    summaries.upsert(path, entry({ sessionId: "ses_c" }));
    const expected = [
      ["ses_a", "/work/p", 9],
      ["ses_b", "/work/p", 4],
      ["ses_a", "/work/q", 4],
      ["ses_c", "/work/p", 4],
    ];
    const fields = (item: ArchiveEntry): unknown[] => [
      item.sessionId,
      item.cwd,
      item.messageCount,
    ];
    expect(summaries.entries(path).map(fields)).toEqual(expected);
    expect(summaries.flush()).toEqual([]);
    expect(readSummary(path).map(fields)).toEqual(expected);
    const sessions = summaries.entries(path).map((item) => item.toSummary());
    const text = `${JSON.stringify({ version: 1, sessions }, null, 2)}\n`;
    expect(readFileSync(path, "utf8")).toBe(text);
  });

  it("removes every record of the session and rewrites a summary without it", () => {
    const path = join(tempDir(), "summary.json");
    summaryFile(path, [entry(), entry({ sessionId: "ses_b" })]);
    const summaries = new Summaries(() => undefined, false);
    const write = vi.spyOn(summaries, "write");
    summaries.remove(path, entry({ sessionId: "ses_x" }));
    summaries.flush();
    expect(write).toHaveBeenCalledTimes(1);
    summaries.remove(path, entry({ messageCount: 1 }));
    summaries.flush();
    expect(onDisk(path)).toEqual(["ses_b"]);
  });

  it("forgets the pending changes but keeps the records on discard and flush", () => {
    const path = join(tempDir(), "summary.json");
    const summaries = new Summaries(() => undefined, false);
    const write = vi.spyOn(summaries, "write");
    summaries.upsert(path, entry());
    summaries.discard();
    expect(summaries.flush()).toEqual([]);
    expect(write).not.toHaveBeenCalled();
    expect(summaries.entries(path).map((item) => item.sessionId)).toEqual(["ses_a"]);
    summaries.upsert(path, entry());
    summaries.flush();
    summaries.flush();
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("removes an emptied summary, also a missing one, and returns its directory", () => {
    const gone = join(tempDir(), "work-p--", "2025", "10", "summary.json");
    const missing = join(tempDir(), "work-p--", "2025", "11", "summary.json");
    summaryFile(gone, [entry()]);
    const summaries = new Summaries(() => undefined, false);
    summaries.remove(gone, entry());
    summaries.remove(missing, entry());
    expect(summaries.flush()).toEqual([dirname(gone), dirname(missing)]);
    expect(existsSync(gone)).toBe(false);
  });

  // SummaryWriteFailureTest of the Python tests: a record moved to another project or
  // month stays in some summary on disk whichever write fails.
  describe.each([
    ["another project", join("work-q--", "2025", "10"), "/work/q"],
    ["another month", join("work-p--", "2001", "01"), "/work/p"],
  ])("moving a record to %s", (_where, targetDir, cwd) => {
    function moved(summaries: Summaries): { source: string; target: string } {
      const source = join(tempDir(), "work-p--", "2025", "10", "summary.json");
      const target = join(tempDir(), targetDir, "summary.json");
      summaryFile(source, [entry({ messageCount: 7 })]);
      const old = first(summaries.entries(source));
      const next = old.copy();
      next.cwd = cwd;
      summaries.remove(source, old);
      summaries.upsert(target, next);
      return { source, target };
    }

    it("keeps the record on disk at every moment", () => {
      const summaries = new Summaries(() => undefined, false);
      const { source, target } = moved(summaries);
      const everywhere = (): string[] => [...onDisk(source), ...onDisk(target)];
      const seen: string[][] = [];
      const write = summaries.write.bind(summaries);
      vi.spyOn(summaries, "write").mockImplementation((path, entries) => {
        seen.push(everywhere());
        write(path, entries);
        seen.push(everywhere());
      });
      expect(summaries.flush()).toEqual([dirname(source)]);
      seen.push(everywhere());
      for (const ids of seen) expect(ids).toContain("ses_a");
      expect(existsSync(source)).toBe(false);
      expect(onDisk(target)).toEqual(["ses_a"]);
      expect(first(readSummary(target)).messageCount).toBe(7);
    });

    it("leaves the record in the old summary when the new one fails", () => {
      const summaries = new Summaries(() => undefined, false);
      const { source, target } = moved(summaries);
      const write = summaries.write.bind(summaries);
      const spy = vi.spyOn(summaries, "write").mockImplementation((path, entries) => {
        if (path === target) throw noSpace();
        write(path, entries);
      });
      expect(() => summaries.flush()).toThrow("No space left on device");
      expect(onDisk(source)).toEqual(["ses_a"]);
      expect(existsSync(target)).toBe(false);
      // The changes stay pending, so the next flush finishes the move.
      spy.mockRestore();
      expect(summaries.flush()).toEqual([dirname(source)]);
      expect(existsSync(source)).toBe(false);
      expect(onDisk(target)).toEqual(["ses_a"]);
    });
  });

  describe("moving a record out of a summary that keeps others to a later month", () => {
    function partial(summaries: Summaries): { source: string; target: string } {
      const source = join(tempDir(), "work-p--", "2025", "10", "summary.json");
      const target = join(tempDir(), "work-p--", "2025", "11", "summary.json");
      summaryFile(source, [entry(), entry({ sessionId: "ses_b" })]);
      const moving = first(summaries.entries(source));
      summaries.remove(source, moving);
      summaries.upsert(target, moving.copy());
      return { source, target };
    }

    it("leaves the record in the source when the write of the target fails", () => {
      const summaries = new Summaries(() => undefined, false);
      const { source, target } = partial(summaries);
      const write = summaries.write.bind(summaries);
      vi.spyOn(summaries, "write").mockImplementation((path, entries) => {
        if (path === target) throw noSpace();
        write(path, entries);
      });
      expect(() => summaries.flush()).toThrow("No space left on device");
      expect(onDisk(source)).toEqual(["ses_a", "ses_b"]);
      expect(existsSync(target)).toBe(false);
    });

    it("writes the target once, before the source, and moves the record", () => {
      const summaries = new Summaries(() => undefined, false);
      const { source, target } = partial(summaries);
      const write = vi.spyOn(summaries, "write");
      expect(summaries.flush()).toEqual([]);
      expect(write.mock.calls.map(([path]) => path)).toEqual([target, source]);
      expect(onDisk(source)).toEqual(["ses_b"]);
      expect(onDisk(target)).toEqual(["ses_a"]);
    });
  });

  it("writes the summaries in the order of the parts of their paths", () => {
    const summaries = new Summaries(() => undefined, false);
    const longer = join(tempDir(), "work-p---x--", "2025", "10", "summary.json");
    const shorter = join(tempDir(), "work-p--", "2025", "10", "summary.json");
    summaries.upsert(longer, entry({ cwd: "/work/p-x" }));
    summaries.upsert(shorter, entry());
    const write = vi.spyOn(summaries, "write");
    summaries.flush();
    expect(write.mock.calls.map(([path]) => path)).toEqual([shorter, longer]);
  });

  it("names each of two swapping summaries once in a dry run", () => {
    const lines: string[] = [];
    const summaries = new Summaries((line) => lines.push(line), true);
    const month = (name: string): string =>
      join(tempDir(), "work-p--", "2025", name, "summary.json");
    const [left, right] = [month("10"), month("11")];
    summaryFile(left, [entry()]);
    summaryFile(right, [entry({ sessionId: "ses_b" })]);
    const before = [readFileSync(left, "utf8"), readFileSync(right, "utf8")];
    const a = first(summaries.entries(left));
    const b = first(summaries.entries(right));
    summaries.remove(left, a);
    summaries.upsert(right, a.copy());
    summaries.remove(right, b);
    summaries.upsert(left, b.copy());
    expect(summaries.flush()).toEqual([]);
    expect(lines).toEqual([`would write ${left}`, `would write ${right}`]);
    expect([readFileSync(left, "utf8"), readFileSync(right, "utf8")]).toEqual(before);
  });

  it("keeps both records of two summaries that swap them, whichever write fails", () => {
    for (let failing = 0; failing <= 4; failing += 1) {
      const month = (name: string): string =>
        join(tempDir(), String(failing), "work-p--", "2025", name, "summary.json");
      const [left, right] = [month("10"), month("11")];
      summaryFile(left, [entry()]);
      summaryFile(right, [entry({ sessionId: "ses_b" })]);
      const summaries = new Summaries(() => undefined, false);
      const a = first(summaries.entries(left));
      const b = first(summaries.entries(right));
      summaries.remove(left, a);
      summaries.upsert(right, a.copy());
      summaries.remove(right, b);
      summaries.upsert(left, b.copy());
      const write = summaries.write.bind(summaries);
      let calls = 0;
      vi.spyOn(summaries, "write").mockImplementation((path, entries) => {
        calls += 1;
        if (calls === failing) throw noSpace();
        write(path, entries);
        const ids = [...onDisk(left), ...onDisk(right)];
        expect(ids).toContain("ses_a");
        expect(ids).toContain("ses_b");
      });
      if (failing === 0) {
        expect(summaries.flush()).toEqual([]);
        expect(calls).toBe(4);
        expect([onDisk(left), onDisk(right)]).toEqual([["ses_b"], ["ses_a"]]);
      } else {
        expect(() => summaries.flush()).toThrow("No space left on device");
        const ids = [...onDisk(left), ...onDisk(right)];
        expect(ids).toContain("ses_a");
        expect(ids).toContain("ses_b");
      }
      vi.restoreAllMocks();
    }
  });

  it("only names the summaries it would write and remove in a dry run", () => {
    const lines: string[] = [];
    const summaries = new Summaries((line) => lines.push(line), true);
    const source = join(tempDir(), "work-p--", "2025", "10", "summary.json");
    const target = join(tempDir(), "work-q--", "2025", "10", "summary.json");
    summaryFile(source, [entry()]);
    const before = readFileSync(source, "utf8");
    const old = first(summaries.entries(source));
    summaries.remove(source, old);
    summaries.upsert(target, old.copy());
    expect(summaries.flush()).toEqual([]);
    expect(lines).toEqual([`would write ${target}`, `would remove ${source}`]);
    expect(readFileSync(source, "utf8")).toBe(before);
    expect(existsSync(dirname(target))).toBe(false);
  });
});

describe("Converter", () => {
  it("queues the directory of an emptied summary", () => {
    const run = converter();
    const summary = join(tempDir(), "work-p--", "2025", "10", "summary.json");
    run.summaries.remove(summary, entry());
    run.flush();
    expect([...run.cleanup]).toEqual([dirname(summary)]);
  });

  // The data dir is missing when the run looks at it, which a mode needs to write
  // anything, so the write of the summary makes the directories a mode would leave.
  function prepared(
    options: Partial<Options>,
    lines: string[] = [],
    interrupted = (): boolean => false,
  ): {
    run: Converter;
    kept: string;
    left: string;
  } {
    const say = (line: string): void => {
      lines.push(line);
    };
    const run = converter(
      { dataDir: join(tempDir(), "data"), ...options },
      say,
      interrupted,
    );
    const kept = join(run.treeRoot, "work-p--", "2025", "10", "summary.json");
    const left = join(run.treeRoot, "work-q--", "2025", "11", "05");
    run.summaries.upsert(kept, entry());
    run.cleanup.add(left);
    const write = run.summaries.write.bind(run.summaries);
    vi.spyOn(run.summaries, "write").mockImplementation((path, entries) => {
      write(path, entries);
      mkdirSync(left, { recursive: true });
    });
    return { run, kept, left };
  }

  it("writes the summaries and removes the emptied directories after a run", () => {
    const { run, kept } = prepared({});
    run.run();
    expect(onDisk(kept)).toEqual(["ses_a"]);
    expect(existsSync(join(run.treeRoot, "work-q--"))).toBe(false);
    expect(existsSync(run.treeRoot)).toBe(true);
  });

  it("keeps the directories in a dry run", () => {
    const lines: string[] = [];
    const { run, kept, left } = prepared({ dryRun: true }, lines);
    run.run();
    expect(lines).toEqual([`would write ${kept}`]);
    expect(existsSync(left)).toBe(true);
  });

  it("writes the summaries but keeps the directories after an error", () => {
    const { run, kept, left } = prepared({ mode: "reverse" });
    mkdirSync(left, { recursive: true });
    // An index that is not an object fails --reverse before any write.
    writeFileSync(join(run.options.dataDir, "archived-sessions.json"), "[]\n");
    expect(() => {
      run.run();
    }).toThrow("unsupported archive index");
    expect(onDisk(kept)).toEqual(["ses_a"]);
    expect(existsSync(left)).toBe(true);
  });

  it("fails with the error of the flush, which replaces the one of the mode", () => {
    const { run, left } = prepared({ mode: "reverse" });
    mkdirSync(left, { recursive: true });
    writeFileSync(join(run.options.dataDir, "archived-sessions.json"), "[]\n");
    vi.spyOn(run.summaries, "write").mockImplementation(() => {
      throw noSpace();
    });
    const restore = vi.spyOn(run.times, "restoreRewritten");
    expect(() => {
      run.run();
    }).toThrow("No space left on device");
    expect(restore).toHaveBeenCalledTimes(1);
  });

  it("finishes the summaries and the times on Ctrl+C, keeps the directories", () => {
    const { run, kept, left } = prepared({}, [], () => true);
    mkdirSync(left, { recursive: true });
    const restore = vi.spyOn(run.times, "restoreRewritten");
    expect(() => {
      run.run();
    }).toThrow(Interrupted);
    expect(onDisk(kept)).toEqual(["ses_a"]);
    expect(restore).toHaveBeenCalledTimes(1);
    expect(existsSync(left)).toBe(true);
  });

  it("keeps the directories after Ctrl+C at the end of the flush", () => {
    let raised = false;
    const { run, kept, left } = prepared({}, [], () => raised);
    const restore = run.times.restoreRewritten.bind(run.times);
    vi.spyOn(run.times, "restoreRewritten").mockImplementation(() => {
      restore();
      raised = true;
    });
    expect(() => {
      run.run();
    }).toThrow(Interrupted);
    expect(onDisk(kept)).toEqual(["ses_a"]);
    expect(existsSync(left)).toBe(true);
  });

  it("stops the removal of the emptied directories at Ctrl+C", () => {
    let checks = 0;
    let other = "";
    // The second directory appears after the flush: the run refuses a data directory
    // with a tree in it. Ctrl+C comes once the day directory is gone.
    const { run, left } = prepared({}, [], () => {
      checks += 1;
      if (checks === 2) mkdirSync(other, { recursive: true });
      return checks > 2 && !existsSync(other);
    });
    other = join(run.treeRoot, "work-r--", "2025", "12", "01");
    run.cleanup.add(other);
    expect(() => {
      run.run();
    }).toThrow(Interrupted);
    // Children go first, in the reverse order of paths: work-r-- before work-q--. The
    // parents of the day directory and the next directory stay.
    expect(existsSync(other)).toBe(false);
    expect(existsSync(join(run.treeRoot, "work-r--", "2025", "12"))).toBe(true);
    expect(existsSync(left)).toBe(true);
  });
});
