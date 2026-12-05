import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Placement } from "./archiveIndex.js";
import {
  ArchiveTree,
  brokenReader,
  Stop,
  type RunSetup,
} from "./archiveTree.testSupport.js";
import type { Converter } from "./converter.js";
import { NODE_READER, type Reader } from "./fileTimes.js";
import { Interrupted } from "./interrupt.js";
import { placements, plannedOrigins } from "./repairPlan.js";
import { projectCwds } from "./repairPlacement.js";

const CWD = "/work/p";
// The project directory of CWD in the tree.
const PROJECT = "work-p--";
// The day directory of STAMP in the project of CWD.
const DAY = `${PROJECT}/2025/10/20`;
const STAMP = "2025-10-20T08:00:00.000Z";

let tree: ArchiveTree;

beforeEach(() => {
  tree = new ArchiveTree();
});

afterEach(() => {
  tree.remove();
});

// The header line of a session file of CWD dated STAMP; JSON leaves out an undefined id.
function header(id: string | undefined): string {
  return `${JSON.stringify({ type: "session", id, cwd: CWD, timestamp: STAMP })}\n`;
}

// The header line of a session file of CWD with an id and no date, which the id does
// not give either.
function undated(id: string): string {
  return `${JSON.stringify({ type: "session", id, cwd: CWD })}\n`;
}

// The archived file of a session in the day directory of STAMP.
function archived(id: string, name: string): string {
  return tree.write(tree.tree(`${DAY}/${name}`), header(id));
}

function summaryPath(): string {
  return tree.tree(`${PROJECT}/2025/10/summary.json`);
}

// The summary of the project of CWD with a record per session id and original path.
function recorded(records: Readonly<Record<string, string>>, cwd = CWD): void {
  tree.write(summaryPath(), ArchiveTree.summary(records, cwd));
}

// The placements of a converter that has read the tree; tree.lines keeps only what
// they say.
function planned(converter: Converter): Placement[] {
  const cwds = projectCwds(converter);
  tree.lines.length = 0;
  return placements(converter, cwds);
}

function idsOf(found: readonly Placement[]): string[] {
  return found.map((placement) => placement.entry.sessionId);
}

describe("placements", () => {
  it("plans a file with a copy of its record, the records and the header", () => {
    const path = archived("ses_a", "a.jsonl");
    recorded({ ses_a: "/s/a.jsonl" });
    const converter = tree.scanned();
    const found = planned(converter);
    const records = converter.archive.records.get("ses_a");
    const [record] = records ?? [];
    const [placement] = found;
    expect(found).toHaveLength(1);
    expect(placement?.path).toBe(path);
    expect(placement?.cwd).toBe(CWD);
    expect(placement?.slot.dayDir).toBe(tree.tree(DAY));
    // The index keeps the old record, which --repair compares with the new one.
    expect(placement?.entry).toEqual(record?.entry);
    expect(placement?.entry).not.toBe(record?.entry);
    expect(placement?.records).toBe(records);
    expect(placement?.header).toBe(converter.archive.headers.get(path));
    expect(tree.lines).toEqual([]);
  });

  it("goes through the sessions in the code point order of their ids", () => {
    // UTF-16 puts the surrogates of U+10000 before U+E000, sorted() of Python does not.
    archived("\u{10000}", "a.jsonl");
    archived("\u{E000}", "b.jsonl");
    expect(idsOf(planned(tree.scanned()))).toEqual(["\u{E000}", "\u{10000}"]);
  });

  it("leaves out a file of a project without a cwd without a word", () => {
    // The cwd of the header belongs to another project directory.
    tree.write(tree.tree("work-z--/2025/10/20/a.jsonl"), header("ses_a"));
    expect(planned(tree.scanned())).toEqual([]);
    expect(tree.lines).toEqual([]);
  });

  it("leaves a file without a date next to an identical original as it is", () => {
    const text = undated("ses_a");
    const path = tree.write(tree.tree(`${DAY}/a.jsonl`), text);
    const original = tree.write(tree.outside("pi/p/a.jsonl"), text);
    recorded({ ses_a: original });
    const converter = tree.scanned();
    expect(planned(converter)).toEqual([]);
    expect([existsSync(path), existsSync(original)]).toEqual([true, true]);
    expect(converter.summaries.entries(summaryPath())).toHaveLength(1);
    expect(tree.lines).toEqual([`problem: cannot date session file ${path}`]);
  });

  it("drops a dated file identical to its original with its records", () => {
    const path = archived("ses_a", "a.jsonl");
    const original = tree.write(tree.outside("pi/p/a.jsonl"), header("ses_a"));
    recorded({ ses_a: original });
    const converter = tree.scanned();
    expect(planned(converter)).toEqual([]);
    expect([existsSync(path), existsSync(original)]).toEqual([false, true]);
    expect(converter.summaries.entries(summaryPath())).toEqual([]);
    expect(tree.lines).toEqual([
      `removed ${path} and its record: ${original} has the same contents`,
    ]);
  });

  it("leaves out a file whose name another file takes in its day directory", () => {
    const path = tree.write(tree.tree(`${PROJECT}/2025/10/21/a.jsonl`), header("ses_a"));
    const taken = archived("ses_b", "a.jsonl");
    expect(idsOf(planned(tree.scanned()))).toEqual(["ses_b"]);
    expect(existsSync(path)).toBe(true);
    expect(tree.lines).toEqual([`problem: ${taken} exists, ${path} is left as is`]);
  });

  it("leaves out a file without a record that is settled next to its original", () => {
    const path = archived("ses_a", "a.jsonl");
    // The record of ses_b names the session dir of CWD.
    recorded({ ses_b: tree.outside("pi/p/b.jsonl") });
    const original = tree.write(tree.outside("pi/p/a.jsonl"), header("ses_a"));
    expect(planned(tree.scanned())).toEqual([]);
    expect([existsSync(path), existsSync(original)]).toEqual([false, true]);
    expect(tree.lines).toEqual([
      `removed ${path} without a record: ${original} has the same contents`,
    ]);
  });

  it("keeps a file without a record whose name is taken despite its original", () => {
    const path = tree.write(tree.tree(`${PROJECT}/2025/10/21/a.jsonl`), header("ses_a"));
    const taken = archived("ses_b", "a.jsonl");
    // The record of ses_b names the session dir of CWD.
    recorded({ ses_b: tree.outside("pi/p/b.jsonl") });
    const original = tree.write(tree.outside("pi/p/a.jsonl"), header("ses_a"));
    expect(idsOf(planned(tree.scanned()))).toEqual(["ses_b"]);
    expect([existsSync(path), existsSync(original)]).toEqual([true, true]);
    expect(tree.lines).toEqual([`problem: ${taken} exists, ${path} is left as is`]);
  });

  it("plans two files of one name that move to the same free day directory", () => {
    const dir = (day: string): string => tree.tree(`${PROJECT}/2025/10/${day}/x.jsonl`);
    const first = tree.write(dir("21"), header("ses_a"));
    const second = tree.write(dir("22"), header("ses_b"));
    const found = planned(tree.scanned());
    expect(idsOf(found)).toEqual(["ses_a", "ses_b"]);
    expect(found.map((placement) => placement.slot.dayDir)).toEqual([
      tree.tree(DAY),
      tree.tree(DAY),
    ]);
    expect([existsSync(first), existsSync(second)]).toEqual([true, true]);
    expect(tree.lines).toEqual([]);
  });

  it("goes on with the next session after a file it cannot read", () => {
    const broken: string[] = [];
    // The disk breaks the paths in broken only after the scan has read them.
    const reader: Reader = {
      ...NODE_READER,
      open: (path) => brokenReader(...broken).open(path),
    };
    const path = archived("ses_a", "a.jsonl");
    archived("ses_b", "b.jsonl");
    recorded({ ses_b: "/s/b.jsonl" });
    const converter = tree.scanned({ reader });
    broken.push(path);
    expect(idsOf(planned(converter))).toEqual(["ses_b"]);
    expect(existsSync(path)).toBe(true);
    const cannot = `problem: cannot read ${path}: `;
    const left = ", session ses_a left as is";
    const said = tree.lines.map((line) => line.startsWith(cannot) && line.endsWith(left));
    expect(said).toEqual([true]);
  });

  it("reports a file without a session id only in a project with a cwd", () => {
    archived("ses_a", "a.jsonl");
    const nameless = tree.write(tree.tree(`${DAY}/x.jsonl`), header(undefined));
    tree.write(tree.tree("work-z--/2025/10/20/y.jsonl"), header(undefined));
    expect(idsOf(planned(tree.scanned()))).toEqual(["ses_a"]);
    expect(tree.lines).toEqual([`problem: ${nameless} has no session header with an id`]);
  });

  it("leaves a session as it is when the disk breaks after its copy is removed", () => {
    const broken: string[] = [];
    const reader: Reader = {
      ...NODE_READER,
      open: (path) => brokenReader(...broken).open(path),
    };
    const first = archived("ses_a", "a.jsonl");
    const second = archived("ses_a", "b.jsonl");
    const original = tree.write(tree.outside("pi/p/a.jsonl"), header("ses_a"));
    recorded({ ses_a: original });
    const converter = tree.scanned({ reader });
    // singleFile has compared the copies before it removes one; dropIdentical reads the
    // original only after that.
    broken.push(original);
    expect(planned(converter)).toEqual([]);
    expect([existsSync(first), existsSync(second)]).toEqual([true, false]);
    expect(existsSync(original)).toBe(true);
    const [dropped, ...rest] = tree.lines;
    expect(dropped).toBe(`removed ${second}, identical to ${first}`);
    const cannot = `problem: cannot read ${original}: `;
    const left = ", session ses_a left as is";
    const said = rest.map((line) => line.startsWith(cannot) && line.endsWith(left));
    expect(said).toEqual([true]);
  });
});

describe("placements at Ctrl+C", () => {
  // Dated files of ses_a and ses_b identical to their originals, which their records
  // name.
  function identical(): [string, string, string] {
    const original = tree.write(tree.outside("pi/p/ses_a.jsonl"), header("ses_a"));
    const other = tree.write(tree.outside("pi/p/ses_b.jsonl"), header("ses_b"));
    recorded({ ses_a: original, ses_b: other });
    const first = archived("ses_a", "ses_a.jsonl");
    const second = archived("ses_b", "ses_b.jsonl");
    return [first, second, original];
  }

  // The converter of the tree and its cwds; the first check of placements passes.
  function stopped(setup: RunSetup, stop: Stop): [Converter, Map<string, string>] {
    const converter = tree.scanned({ ...setup, interrupted: stop.interrupted });
    const cwds = projectCwds(converter);
    tree.lines.length = 0;
    stop.left = 1;
    return [converter, cwds];
  }

  it("stops before the next session", () => {
    const [first, second, original] = identical();
    const [converter, cwds] = stopped({}, new Stop());
    expect(() => placements(converter, cwds)).toThrow(Interrupted);
    expect([existsSync(first), existsSync(second)]).toEqual([false, true]);
    expect(tree.lines).toEqual([
      `removed ${first} and its record: ${original} has the same contents`,
    ]);
  });

  it("stops before the next session with --dry-run too", () => {
    const [first, second] = identical();
    const [converter, cwds] = stopped({ dryRun: true }, new Stop());
    expect(() => placements(converter, cwds)).toThrow(Interrupted);
    expect([existsSync(first), existsSync(second)]).toEqual([true, true]);
    expect(tree.lines).toEqual([`would remove ${first}`]);
  });

  it("does not stop after the last session, in placements or plannedOrigins", () => {
    archived("ses_a", "a.jsonl");
    const nameless = tree.write(tree.tree(`${DAY}/x.jsonl`), header(undefined));
    const stop = new Stop();
    const converter = tree.scanned({ interrupted: stop.interrupted });
    const cwds = projectCwds(converter);
    tree.lines.length = 0;
    // The one check of the only session passes, the next one would stop.
    stop.left = 1;
    const found = placements(converter, cwds);
    expect(idsOf(found)).toEqual(["ses_a"]);
    expect(tree.lines).toEqual([`problem: ${nameless} has no session header with an id`]);
    expect(() => plannedOrigins(converter, found)).not.toThrow();
  });
});

describe("plannedOrigins", () => {
  it("knows the original path a placement keeps, without a mapping", () => {
    archived("ses_a", "a.jsonl");
    recorded({ ses_a: "/s/a.jsonl" });
    const converter = tree.scanned();
    const origins = plannedOrigins(converter, planned(converter));
    expect([...origins.known]).toEqual(["/s/a.jsonl"]);
    expect(origins.moved.size).toBe(0);
  });

  it("maps the old original path of a placement to its new one", () => {
    archived("ses_a", "a.jsonl");
    // The record has another cwd, so --repair moves it to the session dir of CWD.
    recorded({ ses_a: "/s/q/a.jsonl" }, "/work/q");
    const converter = tree.scanned();
    const found = planned(converter);
    // No other record of CWD names a session dir, so the default one is taken.
    const origin = join(converter.defaultSessionDir(CWD), "a.jsonl");
    expect(found[0]?.entry.originalPath).toBe(origin);
    const origins = plannedOrigins(converter, found);
    expect(origins.moved).toEqual(new Map([["/s/q/a.jsonl", origin]]));
    expect([...origins.known]).toEqual([origin]);
    expect(origins.byName).toEqual(new Map([["a.jsonl", [origin]]]));
  });

  it("maps each old original path of a session with records in two projects", () => {
    archived("ses_a", "a.jsonl");
    recorded({ ses_a: "/s/q/a.jsonl" }, "/work/q");
    const other = tree.tree("work-q--/2025/10/summary.json");
    tree.write(other, ArchiveTree.summary({ ses_a: "/s/r/a.jsonl" }, "/work/q"));
    const converter = tree.scanned();
    const found = planned(converter);
    const origin = join(converter.defaultSessionDir(CWD), "a.jsonl");
    expect(idsOf(found)).toEqual(["ses_a"]);
    expect(found[0]?.records).toHaveLength(2);
    const origins = plannedOrigins(converter, found);
    expect(origins.moved).toEqual(
      new Map([
        ["/s/q/a.jsonl", origin],
        ["/s/r/a.jsonl", origin],
      ]),
    );
    expect([...origins.known]).toEqual([origin]);
  });

  it("maps an old original path two sessions share to the last one by id", () => {
    archived("ses_a", "a.jsonl");
    archived("ses_b", "b.jsonl");
    recorded({ ses_a: "/s/shared.jsonl", ses_b: "/s/shared.jsonl" }, "/work/q");
    const converter = tree.scanned();
    const found = planned(converter);
    const dir = converter.defaultSessionDir(CWD);
    expect(idsOf(found)).toEqual(["ses_a", "ses_b"]);
    const origins = plannedOrigins(converter, found);
    expect(origins.moved).toEqual(new Map([["/s/shared.jsonl", join(dir, "b.jsonl")]]));
    expect([...origins.known]).toEqual([join(dir, "a.jsonl"), join(dir, "b.jsonl")]);
  });

  it("knows the records of the sessions with a file it does not place", () => {
    // ses_a has no date, ses_c has no file anywhere in the tree.
    tree.write(tree.tree(`${DAY}/a.jsonl`), undated("ses_a"));
    archived("ses_b", "b.jsonl");
    recorded({ ses_a: "/s/a.jsonl", ses_b: "/s/b.jsonl", ses_c: "/s/c.jsonl" });
    const converter = tree.scanned();
    const found = planned(converter);
    expect(idsOf(found)).toEqual(["ses_b"]);
    const origins = plannedOrigins(converter, found);
    expect([...origins.known]).toEqual(["/s/b.jsonl", "/s/a.jsonl"]);
    expect(origins.moved.size).toBe(0);
  });

  it("does not know the record of a session whose file the scan cannot read", () => {
    const path = archived("ses_a", "a.jsonl");
    archived("ses_b", "b.jsonl");
    recorded({ ses_a: "/s/a.jsonl", ses_b: "/s/b.jsonl" });
    const converter = tree.scanned({ reader: brokenReader(path) });
    expect(converter.archive.blocked.has("ses_a")).toBe(true);
    expect(converter.archive.files.has("ses_a")).toBe(false);
    const found = planned(converter);
    expect(idsOf(found)).toEqual(["ses_b"]);
    const origins = plannedOrigins(converter, found);
    expect(origins.known.has("/s/a.jsonl")).toBe(false);
    expect(origins.known.has("/s/b.jsonl")).toBe(true);
  });

  it("knows the record of a file that placements removes as a copy", () => {
    const path = archived("ses_a", "a.jsonl");
    const original = tree.write(tree.outside("pi/p/a.jsonl"), header("ses_a"));
    recorded({ ses_a: original });
    const converter = tree.scanned();
    const found = planned(converter);
    expect(found).toEqual([]);
    expect(existsSync(path)).toBe(false);
    const origins = plannedOrigins(converter, found);
    expect(origins.known.has(original)).toBe(true);
    expect(origins.moved.size).toBe(0);
  });
});
