import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FLAT_DIR_NAME, INDEX_NAME } from "./common.js";
import { Converter } from "./converter.js";
import { ArchiveEntry, TreeSlot } from "./entries.js";
import { entryFromFile, forward, forwardRecord } from "./forward.js";
import { Interrupted } from "./interrupt.js";
import type { Options } from "./options.js";

const OPTIONS: Options = {
  dataDir: "/nonexistent/pi-web-archive-data",
  mode: "forward",
  dryRun: false,
  naming: undefined,
  opencode: undefined,
  fixMtime: false,
};
const NAMING = { pi: "pi", model: undefined, limit: undefined, timeout: 60 };
const ID = "ses_a";
const CWD = "/work/p";
// Dated by its name: 2024-01-02.
const NAME = "2024-01-02T03-04-05-000Z_ses_a.jsonl";
const HEADER = { id: ID, cwd: CWD, timestamp: "2024-03-04T05:06:07.000Z" };
const MESSAGE = { type: "message", message: { role: "user", content: "hi" } };
const MTIME = "2024-05-06T07:08:09.000Z";
const RECORD = {
  sessionId: ID,
  cwd: CWD,
  originalPath: `/sessions/${NAME}`,
  archivedAt: "2024-04-05T06:07:08.000Z",
  messageCount: 7,
};

let dir: string | undefined;

afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function tempDir(): string {
  dir ??= mkdtempSync(join(tmpdir(), "pi-web-archive-forward-"));
  return dir;
}

interface Setup {
  readonly run: Converter;
  readonly lines: string[];
  readonly flatDir: string;
  readonly agentDir: string;
}

function setup(options: Partial<Options> = {}): Setup {
  const lines: string[] = [];
  const say = (line: string): void => {
    lines.push(line);
  };
  const dataDir = join(tempDir(), "data");
  // The agent directory holds no settings.json: the host settings must not leak in.
  const agentDir = join(tempDir(), "agent");
  const env = { PI_CODING_AGENT_DIR: agentDir };
  const run = new Converter({ ...OPTIONS, dataDir, ...options }, say, env, tempDir());
  return { run, lines, flatDir: join(dataDir, FLAT_DIR_NAME), agentDir };
}

// A session file with its header and entries, the modification time MTIME.
function session(
  path: string,
  header: Record<string, unknown>,
  ...entries: Record<string, unknown>[]
): void {
  const lines = [{ type: "session", ...header }, ...entries];
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
  utimesSync(path, new Date(MTIME), new Date(MTIME));
}

function slot(run: Converter, moment: string): TreeSlot {
  return TreeSlot.at(run.treeRoot, CWD, Date.parse(moment));
}

describe("forwardRecord", () => {
  it("moves the file of a record to its day and puts the record in the summary", () => {
    const { run, lines, flatDir } = setup();
    session(join(flatDir, NAME), HEADER, MESSAGE);
    const record = {
      ...RECORD,
      cwd: "/work//p/",
      name: "\u0085 Fix it ",
      parentSessionPath: "/sessions/parent.jsonl",
    };
    expect(forwardRecord(run, record, flatDir)).toBe(true);
    const day = slot(run, "2024-01-02T03:04:05.000Z");
    expect(existsSync(join(day.dayDir, NAME))).toBe(true);
    expect(existsSync(join(flatDir, NAME))).toBe(false);
    expect(run.summaries.entries(day.summary)).toEqual([
      new ArchiveEntry({
        ...RECORD,
        name: "Fix it",
        parentSessionPath: "/sessions/parent.jsonl",
      }),
    ]);
    expect(run.counts.items()).toEqual(["moved: 1"]);
    expect([...run.cleanup]).toEqual([flatDir]);
    expect(lines).toEqual([]);
  });

  it("takes from the file what the record lacks", () => {
    const { run, flatDir } = setup();
    session(join(flatDir, NAME), HEADER, MESSAGE, MESSAGE);
    const record = { ...RECORD, archivedAt: "", messageCount: "7", name: " " };
    expect(forwardRecord(run, record, flatDir)).toBe(true);
    const day = slot(run, "2024-01-02T03:04:05.000Z");
    expect(run.summaries.entries(day.summary)).toEqual([
      new ArchiveEntry({ ...RECORD, archivedAt: MTIME, messageCount: 2 }),
    ]);
  });

  it("reads the source under --dry-run and moves nothing", () => {
    const { run, lines, flatDir } = setup({ dryRun: true });
    const source = join(flatDir, NAME);
    session(source, HEADER, MESSAGE);
    const record = { sessionId: ID, cwd: CWD, originalPath: RECORD.originalPath };
    expect(forwardRecord(run, record, flatDir)).toBe(true);
    const day = slot(run, "2024-01-02T03:04:05.000Z");
    expect(lines).toEqual([`would move ${source} -> ${join(day.dayDir, NAME)}`]);
    expect(existsSync(source)).toBe(true);
    expect(existsSync(run.treeRoot)).toBe(false);
    expect(run.summaries.entries(day.summary)).toEqual([
      new ArchiveEntry({ ...RECORD, archivedAt: MTIME, messageCount: 1 }),
    ]);
  });

  it.each([Date.UTC(2023, 6, 8, 9, 10, 11), 0])(
    "dates the session by its UUIDv7 id before its file name and header: %d",
    (moment) => {
      const { run, flatDir } = setup();
      const hex = moment.toString(16).padStart(12, "0");
      const id = `${hex.slice(0, 8)}-${hex.slice(8)}-7000-8000-000000000000`;
      const name = `2024-01-02T03-04-05-000Z_${id}.jsonl`;
      session(join(flatDir, name), { ...HEADER, id }, MESSAGE);
      const record = { ...RECORD, sessionId: id, originalPath: `/sessions/${name}` };
      expect(forwardRecord(run, record, flatDir)).toBe(true);
      const day = TreeSlot.at(run.treeRoot, CWD, moment);
      expect(existsSync(join(day.dayDir, name))).toBe(true);
    },
  );

  it("dates the session by its file name without the leading dots", () => {
    const { run, flatDir } = setup();
    const name = `.${NAME}`;
    session(join(flatDir, name), HEADER, MESSAGE);
    const record = {
      ...RECORD,
      originalPath: `/sessions/${name}`,
      archivePath: `/old/${name}`,
    };
    expect(forwardRecord(run, record, flatDir)).toBe(true);
    const day = slot(run, "2024-01-02T03:04:05.000Z");
    expect(existsSync(join(day.dayDir, name))).toBe(true);
  });

  it("dates the session by the header of its file", () => {
    const { run, flatDir } = setup();
    session(join(flatDir, "plain.jsonl"), HEADER, MESSAGE);
    const record = { ...RECORD, originalPath: "/sessions/plain.jsonl" };
    expect(forwardRecord(run, record, flatDir)).toBe(true);
    const day = slot(run, HEADER.timestamp);
    expect(existsSync(join(day.dayDir, "plain.jsonl"))).toBe(true);
    expect(run.summaries.entries(day.summary)).toHaveLength(1);
  });

  // By the answer of the user the file gets the name of its originalPath back, where
  // --reverse and PI WEB look for it; Python keeps the name of the renamed flat file.
  it("names a renamed flat file in the tree after its original path", () => {
    const { run, flatDir } = setup();
    const renamed = join(flatDir, "renamed.jsonl");
    session(renamed, HEADER, MESSAGE);
    const record = { ...RECORD, archivePath: "/old/renamed.jsonl" };
    expect(forwardRecord(run, record, flatDir)).toBe(true);
    // The name of the original path dates the session, not the header of the file.
    const day = slot(run, "2024-01-02T03:04:05.000Z");
    expect(existsSync(join(day.dayDir, NAME))).toBe(true);
    expect(existsSync(join(day.dayDir, "renamed.jsonl"))).toBe(false);
    expect(existsSync(renamed)).toBe(false);
    expect(run.summaries.entries(day.summary)).toEqual([new ArchiveEntry(RECORD)]);
    expect(run.counts.items()).toEqual(["moved: 1"]);
  });

  it("finds the file an interrupted run placed and keeps it", () => {
    const { run, lines, flatDir } = setup();
    const day = slot(run, HEADER.timestamp);
    session(join(day.dayDir, "plain.jsonl"), HEADER, MESSAGE);
    const record = { ...RECORD, originalPath: "/sessions/plain.jsonl" };
    expect(forwardRecord(run, record, flatDir)).toBe(true);
    expect(run.summaries.entries(day.summary)).toEqual([
      new ArchiveEntry({ ...RECORD, originalPath: "/sessions/plain.jsonl" }),
    ]);
    expect(run.counts.items()).toEqual([]);
    expect(lines).toEqual([]);
  });

  it.each([
    ["a header without a time", true, false],
    ["no file anywhere", false, false],
    ["a header without a time and a dated file in the tree", true, true],
  ])("keeps the record of a session it cannot date: %s", (_, withFile, inTree) => {
    const { run, lines, flatDir } = setup();
    const source = join(flatDir, "plain.jsonl");
    if (withFile) session(source, { id: ID, cwd: CWD }, MESSAGE);
    if (inTree) {
      const day = slot(run, HEADER.timestamp);
      session(join(day.dayDir, "plain.jsonl"), HEADER, MESSAGE);
    }
    const record = { ...RECORD, originalPath: "/sessions/plain.jsonl" };
    expect(forwardRecord(run, record, flatDir)).toBe(false);
    expect(lines).toEqual([`problem: cannot date session ${ID}`]);
    expect(existsSync(source)).toBe(withFile);
    expect(run.summaries.loaded.size).toBe(0);
  });

  // !r of Python prints 'ses_a'; the double quotes of JSON are a difference of the
  // environment in a message golden does not compare.
  it.each([
    [{ cwd: CWD, originalPath: `/sessions/${NAME}` }, "None"],
    [{ sessionId: 7, cwd: CWD, originalPath: `/sessions/${NAME}` }, "7"],
    [{ sessionId: ID, cwd: CWD, archivePath: `/old/${NAME}` }, '"ses_a"'],
    [{ sessionId: ID, cwd: CWD, originalPath: "" }, '"ses_a"'],
    [{ sessionId: ID, originalPath: `/sessions/${NAME}` }, '"ses_a"'],
    [{ sessionId: ID, cwd: "", originalPath: `/sessions/${NAME}` }, '"ses_a"'],
    [{ sessionId: ID, cwd: "/work/..", originalPath: `/sessions/${NAME}` }, '"ses_a"'],
  ])("keeps an incomplete record or one of /: %j", (record, shown) => {
    const { run, lines, flatDir } = setup();
    session(join(flatDir, NAME), HEADER, MESSAGE);
    expect(forwardRecord(run, record, flatDir)).toBe(false);
    expect(lines).toEqual([`problem: index record ${shown} is incomplete or of /`]);
    expect(existsSync(join(flatDir, NAME))).toBe(true);
    expect(run.summaries.loaded.size).toBe(0);
  });

  it("takes an empty id and an empty original path, as Python", () => {
    const { run, flatDir } = setup();
    session(join(flatDir, NAME), { ...HEADER, id: "" }, MESSAGE);
    const record = { ...RECORD, sessionId: "", originalPath: "", archivePath: NAME };
    expect(forwardRecord(run, record, flatDir)).toBe(true);
    const day = slot(run, "2024-01-02T03:04:05.000Z");
    expect(run.summaries.entries(day.summary)).toEqual([
      new ArchiveEntry({ ...RECORD, sessionId: "", originalPath: "" }),
    ]);
  });

  it("keeps the record of a missing file", () => {
    const { run, lines, flatDir } = setup();
    expect(forwardRecord(run, RECORD, flatDir)).toBe(false);
    expect(lines).toEqual([`problem: session file ${join(flatDir, NAME)} is missing`]);
    expect(run.summaries.loaded.size).toBe(0);
  });

  it("keeps the record when a file of another session is in the way", () => {
    const { run, lines, flatDir } = setup();
    const target = join(slot(run, "2024-01-02T03:04:05.000Z").dayDir, NAME);
    session(target, { ...HEADER, id: "ses_b" }, MESSAGE);
    expect(forwardRecord(run, RECORD, flatDir)).toBe(false);
    expect(lines).toEqual([
      `problem: ${target} exists but is not a file of session ${ID}`,
    ]);
    expect(run.summaries.loaded.size).toBe(0);
  });

  it("names a session after its move and upsert under --name-unnamed", () => {
    const { run, flatDir } = setup({ naming: NAMING });
    const source = join(flatDir, NAME);
    session(source, HEADER, MESSAGE);
    const namer = run.namer;
    if (namer === undefined) throw new Error("the run has no namer");
    vi.spyOn(namer, "nameFor").mockReturnValue("Generated name");
    expect(forwardRecord(run, RECORD, flatDir)).toBe(true);
    const day = slot(run, "2024-01-02T03:04:05.000Z");
    expect(existsSync(source)).toBe(false);
    expect(run.summaries.entries(day.summary)).toEqual([
      new ArchiveEntry({ ...RECORD, name: "Generated name" }),
    ]);
    const lines = readFileSync(join(day.dayDir, NAME), "utf8").trimEnd().split("\n");
    expect(JSON.parse(lines.at(-1) ?? "")).toMatchObject({
      type: "session_info",
      name: "Generated name",
    });
    expect(run.counts.items()).toEqual(["moved: 1", "named: 1", "unnamed: 1"]);
  });

  it("keeps the name of a record under --name-unnamed", () => {
    const { run, flatDir } = setup({ naming: NAMING });
    session(join(flatDir, NAME), HEADER, MESSAGE);
    expect(forwardRecord(run, { ...RECORD, name: "Named" }, flatDir)).toBe(true);
  });
});

describe("entryFromFile", () => {
  it.each(["the default directory", "a directory of the map"])(
    "builds the record of a file without one: %s",
    (kind) => {
      const { run, lines, flatDir, agentDir } = setup();
      const path = join(flatDir, NAME);
      const parentSession = "/sessions/parent.jsonl";
      // A project inside the temporary directory, without .pi/settings.json.
      const cwd = join(tempDir(), "work", "p");
      const header = { ...HEADER, cwd: `${dirname(cwd)}//p/`, parentSession };
      // The rule of pi, not defaultSessionDir: <agent>/sessions/--<cwd with - for / \ :>--.
      const name = cwd.replace(/^[/\\]/u, "").replace(/[/\\:]/gu, "-");
      const byDefault = join(agentDir, "sessions", `--${name}--`);
      const sessionDirs = new Map(
        kind === "the default directory" ? [] : [[cwd, "/old"]],
      );
      const directory = kind === "the default directory" ? byDefault : "/old";
      const originalPath = join(directory, NAME);
      const named = { type: "session_info", name: " Named " };
      session(path, header, MESSAGE, MESSAGE, named);
      expect(entryFromFile(run, path, sessionDirs)).toEqual(
        new ArchiveEntry({
          sessionId: ID,
          cwd,
          archivedAt: MTIME,
          originalPath,
          messageCount: 2,
          name: "Named",
          parentSessionPath: parentSession,
        }),
      );
      expect(lines).toEqual([]);
    },
  );

  it.each([
    { cwd: CWD },
    { id: 7, cwd: CWD },
    { id: ID },
    { id: ID, cwd: "" },
    { id: ID, cwd: "/" },
    { id: ID, cwd: "/work/.." },
  ])("refuses a file without an id or with a cwd of /: %j", (header) => {
    const { run, lines, flatDir } = setup();
    const path = join(flatDir, NAME);
    session(path, header, MESSAGE);
    expect(entryFromFile(run, path, new Map())).toBeUndefined();
    expect(lines).toEqual([
      `problem: ${path} has no session header with an id and a cwd other than /`,
    ]);
    expect(run.counts.items()).toEqual(["problems: 1"]);
  });
});

describe("forward", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // Ctrl+C comes once the first session has moved, or with `inFlush` only inside the
  // final write of the summaries, once a session has moved by then.
  function stoppedAfterMove(dataDir: string, inFlush = false): Converter {
    const env = { PI_CODING_AGENT_DIR: join(tempDir(), "agent") };
    const say = (): void => undefined;
    const moved = { count: (): number => 0 };
    const state = { raised: false };
    const interrupted = (): boolean => state.raised || (!inFlush && moved.count() > 0);
    const options = { ...OPTIONS, dataDir };
    const cwd = tempDir();
    const run = new Converter(options, say, env, cwd, undefined, undefined, interrupted);
    moved.count = () => run.counts.get("moved");
    if (inFlush) {
      const flush = run.flush.bind(run);
      vi.spyOn(run, "flush").mockImplementation(() => {
        flush();
        state.raised = moved.count() > 0;
      });
    }
    return run;
  }

  it("counts an unnamed session under --dry-run and moves nothing", () => {
    const { run, flatDir } = setup({ naming: NAMING, dryRun: true });
    const source = join(flatDir, NAME);
    session(source, HEADER, MESSAGE);
    forward(run);
    expect(run.counts.get("moved")).toBe(1);
    expect(run.counts.get("unnamed")).toBe(1);
    expect(run.counts.get("named")).toBe(0);
    expect(existsSync(source)).toBe(true);
    expect(existsSync(run.treeRoot)).toBe(false);
  });

  // By the answer of the user a known summary record keeps where the session came from,
  // and the file takes the name of that path, where --reverse and PI WEB look for it.
  it("names a session file without a record after its known summary record", () => {
    const { run, flatDir } = setup();
    const copy = join(flatDir, "copy.jsonl");
    session(copy, HEADER, MESSAGE);
    // Dated by the header: the name has no time and the id is not a UUIDv7.
    const day = slot(run, HEADER.timestamp);
    mkdirSync(dirname(day.summary), { recursive: true });
    writeFileSync(day.summary, `${JSON.stringify({ version: 1, sessions: [RECORD] })}\n`);
    forward(run);
    // The month is that of the summary, the day is that of the name: 2024-01-02.
    expect(existsSync(join(day.monthDir, "02", NAME))).toBe(true);
    expect(existsSync(join(day.dayDir, NAME))).toBe(false);
    expect(existsSync(join(day.dayDir, "copy.jsonl"))).toBe(false);
    expect(existsSync(copy)).toBe(false);
    const summary: unknown = JSON.parse(readFileSync(day.summary, "utf8"));
    const kept = { originalPath: RECORD.originalPath, archivedAt: RECORD.archivedAt };
    expect(summary).toMatchObject({ sessions: [{ ...kept, messageCount: 1 }] });
    expect(run.counts.items()).toEqual(["moved: 1", "warnings: 1"]);
  });

  // The month is that of the record, the day follows the name of the original path.
  it.each([
    ["the same month", "2024-01-03", "2024-01-02", "2024-01-02", "2024-01-03"],
    ["another month", "2024-02-03", "2024-01-02", "2024-02-02", "2024-02-03"],
    ["a name without a date", "2024-02-03", "plain", "2024-02-03", "2024-02-02"],
  ])("places a file without a record by its known record in %s", (_, orphan, kept, to, not) => {
    const { run, flatDir } = setup();
    const name = `${orphan}T03-04-05-000Z_${ID}.jsonl`;
    const path = join(flatDir, name);
    session(path, HEADER, MESSAGE);
    const day = (date: string): TreeSlot => slot(run, `${date}T03:04:05.000Z`);
    const dated = `${kept}T03-04-05-000Z_${ID}.jsonl`;
    const keptName = kept === "plain" ? "plain.jsonl" : dated;
    const record = { ...RECORD, originalPath: `/sessions/${keptName}` };
    const summary = day(orphan).summary;
    mkdirSync(dirname(summary), { recursive: true });
    writeFileSync(summary, `${JSON.stringify({ version: 1, sessions: [record] })}\n`);
    forward(run);
    expect(existsSync(join(day(to).dayDir, keptName))).toBe(true);
    expect(existsSync(join(day(not).dayDir, keptName))).toBe(false);
    expect(existsSync(join(day(orphan).dayDir, name))).toBe(false);
    expect(existsSync(path)).toBe(false);
    const saved: unknown = JSON.parse(readFileSync(summary, "utf8"));
    const same = { originalPath: record.originalPath, archivedAt: record.archivedAt };
    expect(saved).toMatchObject({ sessions: [same] });
  });

  it("leaves a session file without a record that it cannot date", () => {
    const { run, lines, flatDir, agentDir } = setup();
    const path = join(flatDir, "plain.jsonl");
    session(path, { id: ID, cwd: CWD }, MESSAGE);
    forward(run);
    const guess = join(agentDir, "sessions", "--work-p--", "plain.jsonl");
    expect(lines).toEqual([
      `warning: ${guess} is only a guess of where ${path} came from`,
      `problem: cannot date session file ${path}`,
    ]);
    expect(existsSync(path)).toBe(true);
    expect(existsSync(run.treeRoot)).toBe(false);
    expect(run.counts.items()).toEqual(["problems: 1", "warnings: 1"]);
  });

  // Python replaces an earlier index of the same second; by the answer of the user the
  // command takes the next free name. Golden cannot set the clock of both programs.
  it("keeps the indexes kept before in the same second", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-04T10:15:00.250Z"));
    const { run, flatDir } = setup();
    mkdirSync(flatDir, { recursive: true });
    const indexPath = join(dirname(flatDir), INDEX_NAME);
    writeFileSync(indexPath, '{"sessions": []}\n');
    const migrated = `${indexPath}.migrated-20261204T101500Z`;
    writeFileSync(migrated, "first\n");
    writeFileSync(`${migrated}-2`, "second\n");
    forward(run);
    expect(readFileSync(migrated, "utf8")).toBe("first\n");
    expect(readFileSync(`${migrated}-2`, "utf8")).toBe("second\n");
    expect(readFileSync(`${migrated}-3`, "utf8")).toBe('{"sessions": []}\n');
    expect(existsSync(indexPath)).toBe(false);
    expect(existsSync(flatDir)).toBe(false);
  });

  // Without an index the summary record is known and stays as it was; with one, the
  // record the run wrote for a file without an index record goes again.
  it.each([
    ["a record", [RECORD], ["problems: 1"]],
    ["a file without a record", [], ["problems: 1", "warnings: 1"]],
    ["a file with a summary record", undefined, ["problems: 1", "warnings: 1"]],
  ])("keeps both files when another session is in the place of %s", (_, records, counts) => {
    const { run, flatDir } = setup();
    const source = join(flatDir, NAME);
    session(source, HEADER, MESSAGE);
    const day = slot(run, "2024-01-02T03:04:05.000Z");
    const target = join(day.dayDir, NAME);
    session(target, { ...HEADER, id: "ses_b" }, MESSAGE);
    const files = [readFileSync(source, "utf8"), readFileSync(target, "utf8")];
    const indexPath = join(dirname(flatDir), INDEX_NAME);
    if (records !== undefined) {
      writeFileSync(indexPath, `${JSON.stringify({ sessions: records })}\n`);
    }
    const entry = { ...RECORD, archivedAt: MTIME, messageCount: 1 };
    const summary = `${JSON.stringify({ version: 1, sessions: [entry] })}\n`;
    if (records === undefined) writeFileSync(day.summary, summary);
    forward(run);
    expect([readFileSync(source, "utf8"), readFileSync(target, "utf8")]).toEqual(files);
    expect(run.counts.items()).toEqual(counts);
    if (records === undefined) {
      expect(existsSync(indexPath)).toBe(false);
      expect(readFileSync(day.summary, "utf8")).toBe(summary);
    } else {
      const kept: unknown = JSON.parse(readFileSync(indexPath, "utf8"));
      expect(kept).toEqual({ sessions: records });
      expect(existsSync(day.summary)).toBe(false);
    }
  });

  it("stops at Ctrl+C between sessions with the index as it was", () => {
    const dataDir = join(tempDir(), "data");
    const flatDir = join(dataDir, FLAT_DIR_NAME);
    const run = stoppedAfterMove(dataDir);
    const later = "2024-02-03T04-05-06-000Z_ses_b.jsonl";
    session(join(flatDir, NAME), HEADER, MESSAGE);
    session(join(flatDir, later), { ...HEADER, id: "ses_b" }, MESSAGE);
    const second = { ...RECORD, sessionId: "ses_b", originalPath: `/sessions/${later}` };
    const indexPath = join(dataDir, INDEX_NAME);
    const text = `${JSON.stringify({ sessions: [RECORD, second] })}\n`;
    writeFileSync(indexPath, text);
    expect(() => {
      run.run();
    }).toThrow(Interrupted);
    expect(readFileSync(indexPath, "utf8")).toBe(text);
    const day = slot(run, "2024-01-02T03:04:05.000Z");
    expect(existsSync(join(day.dayDir, NAME))).toBe(true);
    expect(existsSync(day.summary)).toBe(true);
    expect(existsSync(join(flatDir, later))).toBe(true);
  });

  it("keeps the index at Ctrl+C in the final write of the summaries", () => {
    const dataDir = join(tempDir(), "data");
    const flatDir = join(dataDir, FLAT_DIR_NAME);
    const run = stoppedAfterMove(dataDir, true);
    session(join(flatDir, NAME), HEADER, MESSAGE);
    const indexPath = join(dataDir, INDEX_NAME);
    const text = `${JSON.stringify({ sessions: [RECORD] })}\n`;
    writeFileSync(indexPath, text);
    expect(() => {
      run.run();
    }).toThrow(Interrupted);
    expect(readFileSync(indexPath, "utf8")).toBe(text);
    const day = slot(run, "2024-01-02T03:04:05.000Z");
    expect(existsSync(join(day.dayDir, NAME))).toBe(true);
    expect(existsSync(flatDir)).toBe(true);
  });

  // The directory that closes is the flat one itself or the parent of the one its link
  // names.
  it.skipIf(process.getuid?.() === 0).each(["directory", "link"])(
    "refuses a flat directory it cannot list before any move: %s",
    (kind) => {
      const { run, flatDir } = setup();
      const dataDir = dirname(flatDir);
      const parent = join(dataDir, "closed");
      const real = kind === "link" ? join(parent, "inner") : flatDir;
      const closed = kind === "link" ? parent : flatDir;
      const file = join(real, NAME);
      session(file, HEADER, MESSAGE);
      if (kind === "link") symlinkSync(real, flatDir);
      const indexPath = join(dataDir, INDEX_NAME);
      const text = `${JSON.stringify({ sessions: [RECORD] })}\n`;
      writeFileSync(indexPath, text);
      const content = readFileSync(file, "utf8");
      chmodSync(closed, 0);
      let message = "";
      try {
        forward(run);
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      } finally {
        chmodSync(closed, 0o700);
      }
      expect(message.startsWith(`cannot list ${flatDir}: `)).toBe(true);
      expect(readFileSync(file, "utf8")).toBe(content);
      expect(readFileSync(indexPath, "utf8")).toBe(text);
      expect(existsSync(run.treeRoot)).toBe(false);
    },
  );
});
