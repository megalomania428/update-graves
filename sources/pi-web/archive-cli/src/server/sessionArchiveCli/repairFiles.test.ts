import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  utimesSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SUMMARY_VERSION } from "../sessions/sessionArchiveStore.js";
import { ArchiveTree, brokenReader } from "./archiveTree.testSupport.js";
import type { Converter } from "./converter.js";
import { dropLostRecords, fixMtime, repairFile } from "./repairFiles.js";
import { placements, plannedOrigins } from "./repairPlan.js";
import { projectCwds } from "./repairPlacement.js";

const CWD = "/work/p";
// The project directory of CWD in the tree.
const PROJECT = "work-p--";
// The day directory of STAMP in the project of CWD.
const DAY = `${PROJECT}/2025/10/20`;
const STAMP = "2025-10-20T08:00:00.000Z";
// A file in the day after STAMP, which --repair moves to DAY.
const NEXT_DAY_FILE = `${PROJECT}/2025/10/21/a.jsonl`;
const LATER = "2025-10-20T09:30:00.000Z";
// A latest entry with milliseconds: the time setTimes() sets for it is not exact.
const LATEST = "2025-10-20T09:30:00.001Z";
// Seconds since the epoch of LATER and of a day after it.
const LATER_SECONDS = Date.parse(LATER) / 1000;
const NEXT_DAY_SECONDS = LATER_SECONDS + 86_400;

let tree: ArchiveTree;

beforeEach(() => {
  tree = new ArchiveTree();
});

afterEach(() => {
  tree.remove();
});

// A session file line by line, the header first; JSON leaves out undefined fields.
function lines(...entries: Record<string, unknown>[]): string {
  return entries.map((entry) => `${JSON.stringify(entry)}\n`).join("");
}

// The header of a session of cwd dated STAMP with more fields.
function header(
  id: string,
  cwd = CWD,
  more: Record<string, unknown> = {},
): Record<string, unknown> {
  return { type: "session", id, cwd, timestamp: STAMP, ...more };
}

function headerOf(path: string): unknown {
  const [first = ""] = readFileSync(path, "utf8").split("\n");
  return JSON.parse(first);
}

function summaryPath(): string {
  return tree.tree(`${PROJECT}/2025/10/summary.json`);
}

// The summary of the project of CWD with a record per session id and original path.
function recorded(records: Readonly<Record<string, string>>, cwd = CWD): void {
  tree.write(summaryPath(), ArchiveTree.summary(records, cwd));
}

// The placements of a converter that has read the tree, repaired one by one as
// --repair does; tree.lines keeps only what the repair says.
function repaired(converter: Converter): Map<string, string> {
  const cwds = projectCwds(converter);
  const found = placements(converter, cwds);
  const origins = plannedOrigins(converter, found);
  tree.lines.length = 0;
  for (const placement of found) repairFile(converter, placement, origins);
  return cwds;
}

function recordOf(converter: Converter, sessionId: string): unknown {
  return converter.summaries
    .entries(summaryPath())
    .find((entry) => entry.sessionId === sessionId);
}

describe("repairFile", () => {
  it("rewrites a header of another cwd and keeps the rest and the mtime", () => {
    const message = { type: "message", timestamp: STAMP, text: "hi" };
    const text = lines(header("ses_a", "/work/q"), message);
    const path = tree.write(tree.tree(`${DAY}/a.jsonl`), text, LATER_SECONDS);
    recorded({ ses_a: "/s/a.jsonl" });
    const converter = tree.scanned();
    const before = statSync(path, { bigint: true }).mtimeNs;
    repaired(converter);
    expect(tree.lines).toEqual([`rewrote the header of ${path} for cwd ${CWD}`]);
    expect(headerOf(path)).toEqual(header("ses_a"));
    expect(readFileSync(path, "utf8").split("\n")[1]).toBe(JSON.stringify(message));
    expect(statSync(path, { bigint: true }).mtimeNs).toBe(before);
    expect(converter.settled).toEqual([path]);
    expect(converter.counts.get("repaired")).toBe(1);
  });

  it("only says what it would rewrite with --dry-run", () => {
    const text = lines(header("ses_a", "/work/q"));
    const path = tree.write(tree.tree(`${DAY}/a.jsonl`), text);
    recorded({ ses_a: "/s/a.jsonl" });
    repaired(tree.scanned({ dryRun: true }));
    expect(tree.lines).toEqual([`would rewrite the header of ${path} for cwd ${CWD}`]);
    expect(readFileSync(path, "utf8")).toBe(text);
  });

  it("moves a file to its day and adds its record", () => {
    const source = tree.write(tree.tree(NEXT_DAY_FILE), lines(header("ses_a")));
    const converter = tree.scanned();
    repaired(converter);
    const target = tree.tree(`${DAY}/a.jsonl`);
    expect(tree.lines).toEqual([
      `moved ${source} to ${tree.tree(DAY)}`,
      `added a record of ${target}`,
    ]);
    expect(existsSync(source)).toBe(false);
    expect(existsSync(target)).toBe(true);
    expect(recordOf(converter, "ses_a")).toMatchObject({ sessionId: "ses_a", cwd: CWD });
    expect(converter.settled).toEqual([target]);
    expect(converter.counts.get("moved")).toBe(1);
    expect(converter.counts.get("repaired")).toBe(2);
  });

  it("settles the file where it is when --dry-run would move it", () => {
    const source = tree.write(tree.tree(NEXT_DAY_FILE), lines(header("ses_a")));
    const converter = tree.scanned({ dryRun: true });
    repaired(converter);
    expect(tree.lines).toEqual([
      `would move ${source} -> ${tree.tree(`${DAY}/a.jsonl`)}`,
      `would move ${source} to ${tree.tree(DAY)}`,
      `would add a record of ${source}`,
    ]);
    expect(existsSync(source)).toBe(true);
    expect(converter.settled).toEqual([source]);
  });

  it("updates a record of another cwd in the same summary", () => {
    const path = tree.write(tree.tree(`${DAY}/a.jsonl`), lines(header("ses_a")));
    recorded({ ses_a: "/s/q/a.jsonl" }, "/work/q");
    const converter = tree.scanned();
    repaired(converter);
    expect(tree.lines).toEqual([`updated the record of a.jsonl in ${summaryPath()}`]);
    const entries = converter.summaries.entries(summaryPath());
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      sessionId: "ses_a",
      cwd: CWD,
      originalPath: join(converter.defaultSessionDir(CWD), "a.jsonl"),
    });
    expect(converter.settled).toEqual([path]);
  });

  it("points a child to the new path of its moved parent", () => {
    tree.write(tree.tree(`${DAY}/p.jsonl`), lines(header("ses_p")));
    const child = header("ses_c", CWD, { parentSession: "/s/q/p.jsonl" });
    const path = tree.write(tree.tree(`${DAY}/c.jsonl`), lines(child));
    // The record of the parent has another cwd, so --repair moves its original path.
    recorded({ ses_p: "/s/q/p.jsonl" }, "/work/q");
    const converter = tree.scanned();
    repaired(converter);
    const parent = join(converter.defaultSessionDir(CWD), "p.jsonl");
    expect(headerOf(path)).toEqual({ ...child, parentSession: parent });
    expect(recordOf(converter, "ses_c")).toMatchObject({ parentSessionPath: parent });
  });

  it("finds a parent by its name in the session dir of the cwd", () => {
    const sessionDir = tree.converter().defaultSessionDir(CWD);
    expect(sessionDir.startsWith(`${tree.dir}/`)).toBe(true);
    const found = tree.write(join(sessionDir, "p.jsonl"), "{}\n");
    const child = header("ses_c", CWD, { parentSession: "/gone/p.jsonl" });
    const path = tree.write(tree.tree(`${DAY}/c.jsonl`), lines(child));
    repaired(tree.scanned());
    expect(headerOf(path)).toEqual({ ...child, parentSession: found });
  });

  it("keeps .. of a session dir, resolved through symlinks as Python does", () => {
    mkdirSync(tree.outside("a"), { recursive: true });
    mkdirSync(tree.outside("b/sub"), { recursive: true });
    symlinkSync(tree.outside("b/sub"), tree.outside("a/link"));
    tree.write(tree.outside("b/s/p.jsonl"), "{}\n");
    const child = header("ses_c", CWD, { parentSession: "/gone/p.jsonl" });
    const path = tree.write(tree.tree(`${DAY}/c.jsonl`), lines(child));
    const converter = tree.scanned();
    const dir = `${tree.dir}/a/link/../s`;
    converter.leftovers.knownDirs = [dir];
    repaired(converter);
    expect(headerOf(path)).toEqual({ ...child, parentSession: `${dir}/p.jsonl` });
    expect(tree.lines.filter((line) => line.includes("not found"))).toEqual([]);
  });

  it("leaves a parent it cannot find as it is with a warning", () => {
    const child = header("ses_c", CWD, { parentSession: "/gone/p.jsonl" });
    const path = tree.write(tree.tree(`${DAY}/c.jsonl`), lines(child));
    recorded({ ses_c: "/s/c.jsonl" });
    repaired(tree.scanned());
    expect(tree.lines).toEqual([
      `warning: parent /gone/p.jsonl of ${path} is not found, left as is`,
      `updated the record of c.jsonl in ${summaryPath()}`,
    ]);
    expect(headerOf(path)).toEqual(child);
  });

  it("takes the name of the last session_info for the record", () => {
    const first = { type: "session_info", timestamp: STAMP, name: " Old " };
    const last = { type: "session_info", timestamp: STAMP, name: " New " };
    tree.write(tree.tree(`${DAY}/a.jsonl`), lines(header("ses_a"), first, last));
    recorded({ ses_a: "/s/a.jsonl" });
    const converter = tree.scanned();
    repaired(converter);
    expect(tree.lines).toEqual(["took the name of a.jsonl from its session_info"]);
    expect(recordOf(converter, "ses_a")).toMatchObject({ name: "New" });
  });

  it("clears the name of the record when the last session_info has none", () => {
    const first = { type: "session_info", timestamp: STAMP, name: "Old" };
    const last = { type: "session_info", timestamp: STAMP, name: " " };
    tree.write(tree.tree(`${DAY}/a.jsonl`), lines(header("ses_a"), first, last));
    const record = { sessionId: "ses_a", originalPath: "/s/a.jsonl", name: "Old" };
    const sessions = [{ ...record, cwd: CWD, archivedAt: STAMP, messageCount: 1 }];
    tree.write(summaryPath(), JSON.stringify({ version: SUMMARY_VERSION, sessions }));
    const converter = tree.scanned();
    expect(recordOf(converter, "ses_a")).toMatchObject({ name: "Old" });
    repaired(converter);
    expect(tree.lines).toEqual(["took the name of a.jsonl from its session_info"]);
    expect(recordOf(converter, "ses_a")).toMatchObject({ name: undefined });
  });
});

describe("dropLostRecords", () => {
  it("removes the record of a file that is nowhere in the tree", () => {
    tree.write(tree.tree(`${DAY}/a.jsonl`), lines(header("ses_a")));
    recorded({ ses_a: "/s/a.jsonl", ses_b: "/s/b.jsonl" });
    const converter = tree.scanned();
    dropLostRecords(converter, repaired(converter));
    expect(tree.lines).toEqual([
      `removed the record of missing b.jsonl from ${summaryPath()}`,
    ]);
    expect(recordOf(converter, "ses_b")).toBeUndefined();
    expect(recordOf(converter, "ses_a")).toBeDefined();
  });

  it("keeps a record whose name a file of another session has", () => {
    tree.write(tree.tree(`${DAY}/.b.jsonl`), lines(header("ses_x")));
    recorded({ ses_b: "/s/b.jsonl" });
    const converter = tree.scanned();
    dropLostRecords(converter, repaired(converter));
    expect(tree.lines.filter((line) => line.includes("b.jsonl from"))).toEqual([]);
    expect(recordOf(converter, "ses_b")).toBeDefined();
  });

  it("keeps a record whose file is in archived-sessions/ with a problem", () => {
    tree.write(tree.tree(`${DAY}/a.jsonl`), lines(header("ses_a")));
    const flat = join(tree.dataDir, "archived-sessions", "b.jsonl");
    tree.write(flat, lines(header("ses_b")));
    recorded({ ses_a: "/s/a.jsonl", ses_b: "/s/b.jsonl" });
    const converter = tree.scanned();
    dropLostRecords(converter, repaired(converter));
    expect(tree.lines).toEqual([
      "problem: b.jsonl is in archived-sessions/, run --reverse again",
    ]);
    expect(recordOf(converter, "ses_b")).toBeDefined();
  });

  // Python drops the record when its name differs from the unreadable file; the README
  // says how the command differs.
  it("keeps the record of a session an unreadable file may hold", () => {
    const name = "2025-10-20T08-00-00-000Z_ses_b.jsonl";
    const unreadable = tree.write(tree.tree(`${DAY}/${name}`), lines(header("ses_b")));
    tree.write(tree.tree(`${DAY}/a.jsonl`), lines(header("ses_a")));
    recorded({ ses_a: "/s/a.jsonl", ses_b: "/s/old.jsonl" });
    const converter = tree.scanned({ reader: brokenReader(unreadable) });
    expect(converter.archive.blocked.get("ses_b")).toBe(unreadable);
    dropLostRecords(converter, repaired(converter));
    expect(tree.lines).toEqual([
      `problem: session ses_b may be in ${unreadable}, which cannot be read, left as is`,
    ]);
    expect(recordOf(converter, "ses_b")).toBeDefined();
  });

  it("says one problem for a blocked session with records in two summaries", () => {
    const name = "2025-10-20T08-00-00-000Z_ses_b.jsonl";
    const unreadable = tree.write(tree.tree(`${DAY}/${name}`), lines(header("ses_b")));
    tree.write(tree.tree(`${DAY}/a.jsonl`), lines(header("ses_a")));
    recorded({ ses_a: "/s/a.jsonl", ses_b: "/s/old.jsonl" });
    const other = tree.tree(`${PROJECT}/2025/11/summary.json`);
    tree.write(other, ArchiveTree.summary({ ses_b: "/s/older.jsonl" }));
    const converter = tree.scanned({ reader: brokenReader(unreadable) });
    dropLostRecords(converter, repaired(converter));
    expect(tree.lines).toEqual([
      `problem: session ses_b may be in ${unreadable}, which cannot be read, left as is`,
    ]);
    expect(recordOf(converter, "ses_b")).toBeDefined();
    expect(converter.summaries.entries(other)).toHaveLength(1);
  });

  it("says the copy in archived-sessions/ for a blocked session, not the file", () => {
    const name = "2025-10-20T08-00-00-000Z_ses_b.jsonl";
    const unreadable = tree.write(tree.tree(`${DAY}/${name}`), lines(header("ses_b")));
    tree.write(tree.tree(`${DAY}/a.jsonl`), lines(header("ses_a")));
    const flat = join(tree.dataDir, "archived-sessions", "old.jsonl");
    tree.write(flat, lines(header("ses_b")));
    recorded({ ses_a: "/s/a.jsonl", ses_b: "/s/old.jsonl" });
    const converter = tree.scanned({ reader: brokenReader(unreadable) });
    dropLostRecords(converter, repaired(converter));
    expect(tree.lines).toEqual([
      "problem: old.jsonl is in archived-sessions/, run --reverse again",
    ]);
    expect(recordOf(converter, "ses_b")).toBeDefined();
  });

  it("keeps the record of an unreadable file with its name without a word", () => {
    const unreadable = tree.write(tree.tree(`${DAY}/b.jsonl`), lines(header("ses_b")));
    tree.write(tree.tree(`${DAY}/a.jsonl`), lines(header("ses_a")));
    recorded({ ses_a: "/s/a.jsonl", ses_b: "/s/b.jsonl" });
    const converter = tree.scanned({ reader: brokenReader(unreadable) });
    dropLostRecords(converter, repaired(converter));
    expect(tree.lines).toEqual([]);
    expect(recordOf(converter, "ses_b")).toBeDefined();
  });

  it("finds nothing lost without a tree", () => {
    const converter = tree.scanned();
    expect(() => {
      dropLostRecords(converter, new Map());
    }).not.toThrow();
    expect(tree.lines).toEqual([]);
  });
});

describe("fixMtime", () => {
  // The timestamps of the file: the header at STAMP, a message at LATEST.
  function session(): string {
    const message = { type: "message", timestamp: LATEST };
    return tree.write(tree.tree(`${DAY}/a.jsonl`), lines(header("ses_a"), message));
  }

  function mtimeNs(path: string): bigint {
    return statSync(path, { bigint: true }).mtimeNs;
  }

  // Within 1 µs: utimes() takes seconds as a double.
  function nearLater(ns: bigint): boolean {
    const later = BigInt(Date.parse(LATEST)) * 1_000_000n;
    return ns - later < 1000n && later - ns < 1000n;
  }

  it("sets a later mtime back to the latest entry and keeps the access time", () => {
    const path = session();
    utimesSync(path, LATER_SECONDS - 3600, NEXT_DAY_SECONDS);
    const atimeNs = statSync(path, { bigint: true }).atimeNs;
    const converter = tree.scanned({ fixMtime: true });
    fixMtime(converter, path);
    expect(tree.lines).toEqual([`set the mtime of ${path} to ${LATEST}`]);
    expect(nearLater(mtimeNs(path))).toBe(true);
    const after = statSync(path, { bigint: true }).atimeNs;
    expect(after - atimeNs < 1000n && atimeNs - after < 1000n).toBe(true);
    expect(converter.counts.get("repaired")).toBe(1);
  });

  // setTimes() may set a time up to 1 µs after the moment, which Python would take for a
  // later mtime and set again on every run.
  it("leaves the mtime it has set alone on the next run", () => {
    const path = session();
    utimesSync(path, NEXT_DAY_SECONDS, NEXT_DAY_SECONDS);
    fixMtime(tree.scanned({ fixMtime: true }), path);
    tree.lines.length = 0;
    const converter = tree.scanned({ fixMtime: true });
    fixMtime(converter, path);
    expect(tree.lines).toEqual([]);
    expect(converter.counts.get("repaired")).toBe(0);
  });

  it("leaves an earlier mtime alone", () => {
    const path = session();
    utimesSync(path, LATER_SECONDS - 60, LATER_SECONDS - 60);
    const before = mtimeNs(path);
    fixMtime(tree.scanned({ fixMtime: true }), path);
    expect(tree.lines).toEqual([]);
    expect(mtimeNs(path)).toBe(before);
  });

  it("only says what it would set with --dry-run", () => {
    const path = session();
    utimesSync(path, NEXT_DAY_SECONDS, NEXT_DAY_SECONDS);
    const before = mtimeNs(path);
    fixMtime(tree.scanned({ dryRun: true, fixMtime: true }), path);
    expect(tree.lines).toEqual([`would set the mtime of ${path} to ${LATEST}`]);
    expect(mtimeNs(path)).toBe(before);
  });

  it("leaves a file without a timestamp alone", () => {
    const text = lines({ type: "session", id: "ses_a", cwd: CWD });
    const path = tree.write(tree.tree(`${DAY}/a.jsonl`), text, NEXT_DAY_SECONDS);
    const before = mtimeNs(path);
    fixMtime(tree.scanned({ fixMtime: true }), path);
    expect(tree.lines).toEqual([]);
    expect(mtimeNs(path)).toBe(before);
  });
});
