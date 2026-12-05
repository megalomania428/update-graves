import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ArchiveRecord } from "./archiveIndex.js";
import { ArchiveTree, Stop, type RunSetup } from "./archiveTree.testSupport.js";
import type { Converter } from "./converter.js";
import { ArchiveEntry } from "./entries.js";
import { Interrupted } from "./interrupt.js";
import { dropIdentical, repairedEntry } from "./repairEntry.js";

const CWD = "/work/p";
const OTHER_CWD = "/work/q";
const NAME = "a.jsonl";
// The modification time of an archived file without a record, in seconds.
const SECONDS = 1_760_000_000;
// The archived file of ses_a: a header and a line.
const TEXT = ArchiveTree.session("ses_a", CWD, "hi");
// A file of ses_x with two messages, a name and a parent session.
const ORPHAN = [
  { type: "session", id: "ses_x", cwd: OTHER_CWD, parentSession: "/s/parent.jsonl" },
  { type: "message", id: "m1" },
  { type: "message", id: "m2" },
  { type: "session_info", id: "i1", name: " Named " },
]
  .map((line) => `${JSON.stringify(line)}\n`)
  .join("");
// The original path of the record of ses_a in the project of CWD; its name differs
// from the name of the archived file.
const RECORDED = "/s/p/orig.jsonl";
const EXTRA = `${JSON.stringify({ text: "more" })}\n`;

let tree: ArchiveTree;

beforeEach(() => {
  tree = new ArchiveTree();
});

afterEach(() => {
  tree.remove();
});

// A converter whose index has read the tree.
function scanned(setup: RunSetup = {}): Converter {
  const converter = tree.converter(setup);
  converter.scanArchive();
  return converter;
}

function summaryOf(project: string): string {
  return tree.tree(`${project}/2025/10/summary.json`);
}

// The archived file of ses_a in the project of CWD.
function archived(): string {
  return tree.write(tree.tree(`work-p--/2025/10/20/${NAME}`), TEXT);
}

function recordOf(converter: Converter, path: string): ArchiveRecord {
  const record = converter.archive.recordOf("ses_a", path);
  if (record === undefined) throw new Error("ses_a has no record");
  return record;
}

describe("repairedEntry of a file with a record", () => {
  // The record of ses_a with the project of CWD, and records of OTHER_CWD.
  function moved(others: Readonly<Record<string, string>>): [Converter, string] {
    const path = archived();
    tree.write(summaryOf("work-p--"), ArchiveTree.summary({ ses_a: RECORDED }));
    tree.write(summaryOf("work-q--"), ArchiveTree.summary(others, OTHER_CWD));
    return [scanned(), path];
  }

  it("copies the record of the same cwd and leaves the one of the index as it is", () => {
    const [converter, path] = moved({ ses_b: "/s/q/b.jsonl" });
    const record = recordOf(converter, path);
    const entry = repairedEntry(converter, record, path, CWD);
    expect(entry).toEqual(record.entry);
    expect(entry).not.toBe(record.entry);
    // Without a new cwd the path of the record stays whole, whatever the file is named.
    expect(entry?.originalPath).toBe(RECORDED);
    expect(tree.lines).toEqual([]);
  });

  it("moves the record to the session dir the records of the cwd name the most", () => {
    const [converter, path] = moved({
      ses_b: "/s/q/b.jsonl",
      ses_c: "/s/r/c.jsonl",
      ses_d: "/s/r/d.jsonl",
    });
    const record = recordOf(converter, path);
    const entry = repairedEntry(converter, record, path, OTHER_CWD);
    expect(entry?.cwd).toBe(OTHER_CWD);
    // The name is the one of the archived file, not the one of the old record.
    expect(entry?.originalPath).toBe(`/s/r/${NAME}`);
    // The index and the summary keep the old record.
    expect(record.entry.cwd).toBe(CWD);
    expect(record.entry.originalPath).toBe(RECORDED);
    expect(converter.sessionDirs.get(OTHER_CWD)).toBe("/s/r");
  });

  it.each([
    // Path.parent drops "//" and "." parts: one directory named twice.
    ["/s/z", { ses_b: "/s/a/1.jsonl", ses_c: "/s/z//2.jsonl", ses_d: "/s/z/./3.jsonl" }],
    // A tie goes to the smaller whole string, and "-" comes before "/".
    ["/s/a-b", { ses_b: "/s/a/b/1.jsonl", ses_c: "/s/a-b/2.jsonl" }],
    // Code points, where UTF-16 would put the emoji first.
    ["/s/\uE000", { ses_b: "/s/\u{1F600}/1.jsonl", ses_c: "/s/\uE000/2.jsonl" }],
  ])("takes %s as Python does", (dir, others) => {
    const [converter, path] = moved(others);
    const entry = repairedEntry(converter, recordOf(converter, path), path, OTHER_CWD);
    expect(entry?.originalPath).toBe(join(dir, NAME));
  });

  it("joins a session dir with a name without keeping its '..' parts", () => {
    // Path / of Python keeps "/s/q/../r"; join collapses it. Producers write no "..".
    const [converter, path] = moved({ ses_b: "/s/q/../r/b.jsonl" });
    const entry = repairedEntry(converter, recordOf(converter, path), path, OTHER_CWD);
    expect(entry?.originalPath).toBe(`/s/r/${NAME}`);
  });

  it("keeps the session dir of a cwd for the run", () => {
    const [converter, path] = moved({ ses_b: "/s/q/b.jsonl" });
    converter.sessionDirs.set(OTHER_CWD, "/cached");
    const entry = repairedEntry(converter, recordOf(converter, path), path, OTHER_CWD);
    expect(entry?.originalPath).toBe(`/cached/${NAME}`);
  });

  it("takes the default session dir of a cwd without other records", () => {
    const [converter, path] = moved({ ses_b: "/s/q/b.jsonl" });
    // Under the tree, so the settings of the host are not read.
    const cwd = tree.outside("work/r");
    const entry = repairedEntry(converter, recordOf(converter, path), path, cwd);
    expect(entry?.originalPath).toBe(join(converter.defaultSessionDir(cwd), NAME));
  });
});

describe("repairedEntry of a file without a record", () => {
  // The file of ses_x in the project of OTHER_CWD, and where its original is: the
  // session dir the record of ses_b names.
  function orphan(text = ORPHAN): [string, string] {
    const path = tree.write(tree.tree(`work-q--/2025/10/20/${NAME}`), text, SECONDS);
    const others = { ses_b: tree.outside("pi/q/b.jsonl") };
    tree.write(summaryOf("work-q--"), ArchiveTree.summary(others, OTHER_CWD));
    return [path, tree.outside(`pi/q/${NAME}`)];
  }

  it("builds a record from the file when its original is gone", () => {
    const [path, original] = orphan();
    const entry = repairedEntry(scanned(), undefined, path, OTHER_CWD);
    expect(entry).toEqual(
      new ArchiveEntry({
        sessionId: "ses_x",
        cwd: OTHER_CWD,
        archivedAt: new Date(SECONDS * 1000).toISOString(),
        originalPath: original,
        messageCount: 2,
        name: "Named",
        parentSessionPath: "/s/parent.jsonl",
      }),
    );
    expect(existsSync(path)).toBe(true);
    expect(tree.lines).toEqual([]);
  });

  it("builds an empty session id when the header has no string id", () => {
    const [path] = orphan(ArchiveTree.session(5, OTHER_CWD));
    expect(repairedEntry(scanned(), undefined, path, OTHER_CWD)?.sessionId).toBe("");
  });

  it("keeps a file its original reaches through a link to the day dir", () => {
    // The original is a link "day/../20/a.jsonl" with day a link to the day dir of the
    // archive: the kernel ends at the archived file, a lexical join would not.
    const [path, original] = orphan();
    mkdirSync(dirname(original), { recursive: true });
    symlinkSync(dirname(path), join(dirname(original), "day"));
    symlinkSync(`day/../20/${NAME}`, original);
    const converter = scanned();
    expect(repairedEntry(converter, undefined, path, OTHER_CWD)).toBeUndefined();
    expect(existsSync(path)).toBe(true);
    expect(lstatSync(original).isSymbolicLink()).toBe(true);
    expect(tree.lines).toEqual([`warning: ${original} links to ${path}, both are kept`]);
    expect(converter.counts.get("repaired")).toBe(0);
  });

  it("keeps a file its original links to without a record", () => {
    const [path, original] = orphan();
    mkdirSync(dirname(original), { recursive: true });
    symlinkSync(path, original);
    const converter = scanned();
    expect(repairedEntry(converter, undefined, path, OTHER_CWD)).toBeUndefined();
    expect(existsSync(path)).toBe(true);
    expect(tree.lines).toEqual([`warning: ${original} links to ${path}, both are kept`]);
    expect(converter.counts.get("warnings")).toBe(1);
  });

  it("keeps a file that is a strict prefix of its original without a record", () => {
    const [path, original] = orphan();
    tree.write(original, `${ORPHAN}${EXTRA}`);
    const converter = scanned();
    expect(repairedEntry(converter, undefined, path, OTHER_CWD)).toBeUndefined();
    expect([existsSync(path), existsSync(original)]).toEqual([true, true]);
    expect(tree.lines).toEqual([
      `warning: ${path} is a strict prefix of ${original}, both files are kept`,
    ]);
  });

  it("removes a file with the bytes of its original", () => {
    const [path, original] = orphan();
    tree.write(original, ORPHAN);
    const converter = scanned();
    expect(repairedEntry(converter, undefined, path, OTHER_CWD)).toBeUndefined();
    expect([existsSync(path), existsSync(original)]).toEqual([false, true]);
    expect(tree.lines).toEqual([
      `removed ${path} without a record: ${original} has the same contents`,
    ]);
    expect(converter.counts.get("repaired")).toBe(1);
    expect([...converter.cleanup]).toEqual([dirname(path)]);
  });

  it("removes a file its original is a hard link of", () => {
    // Two names of one file: the real paths differ, so the archived name goes.
    const [path, original] = orphan();
    mkdirSync(dirname(original), { recursive: true });
    linkSync(path, original);
    expect(repairedEntry(scanned(), undefined, path, OTHER_CWD)).toBeUndefined();
    expect([existsSync(path), existsSync(original)]).toEqual([false, true]);
  });

  it("only says what it would remove with --dry-run", () => {
    const [path, original] = orphan();
    tree.write(original, ORPHAN);
    const converter = scanned({ dryRun: true });
    expect(repairedEntry(converter, undefined, path, OTHER_CWD)).toBeUndefined();
    expect([existsSync(path), existsSync(original)]).toEqual([true, true]);
    expect(tree.lines).toEqual([`would remove ${path}`]);
    expect(converter.counts.get("repaired")).toBe(1);
    expect(converter.cleanup.size).toBe(0);
  });

  it.each([
    ["is a strict prefix of", ORPHAN],
    ["exists with other contents than", `${ORPHAN}${JSON.stringify({ text: "else" })}`],
  ])("records a file whose original %s it", (relation, text) => {
    const [path, original] = orphan(`${ORPHAN}${EXTRA}`);
    tree.write(original, text);
    const entry = repairedEntry(scanned(), undefined, path, OTHER_CWD);
    expect(entry?.sessionId).toBe("ses_x");
    expect(entry?.originalPath).toBe(original);
    expect([existsSync(path), existsSync(original)]).toEqual([true, true]);
    expect(tree.lines).toEqual([
      relation === "is a strict prefix of"
        ? `warning: ${original} is a strict prefix of ${path}, both files are kept`
        : `warning: ${original} exists with other contents, both files are kept`,
    ]);
  });
});

describe("dropIdentical", () => {
  // The original of ses_a in a pi session dir, written when text is given.
  function original(text?: string): string {
    const path = tree.outside(`pi/p/${NAME}`);
    if (text !== undefined) tree.write(path, text);
    return path;
  }

  // The archived file of ses_a with a record in the projects of CWD and OTHER_CWD.
  function duplicate(setup: RunSetup = {}): [Converter, string] {
    const path = archived();
    const records = { ses_a: original() };
    tree.write(summaryOf("work-p--"), ArchiveTree.summary(records));
    tree.write(summaryOf("work-q--"), ArchiveTree.summary(records, OTHER_CWD));
    return [scanned(setup), path];
  }

  function drop(converter: Converter, path: string): boolean {
    const records = converter.archive.records.get("ses_a") ?? [];
    return dropIdentical(converter, records, recordOf(converter, path), path);
  }

  // The records of ses_a the summaries of both projects hold.
  function recorded(converter: Converter): number[] {
    const summaries = [summaryOf("work-p--"), summaryOf("work-q--")];
    return summaries.map((summary) => converter.summaries.entries(summary).length);
  }

  it("keeps the file and its records when the original is gone", () => {
    const [converter, path] = duplicate();
    expect(drop(converter, path)).toBe(false);
    expect(existsSync(path)).toBe(true);
    expect(recorded(converter)).toEqual([1, 1]);
    expect(tree.lines).toEqual([]);
  });

  it("keeps the file its original reaches through a link to the day dir", () => {
    const [converter, path] = duplicate();
    mkdirSync(dirname(original()), { recursive: true });
    symlinkSync(dirname(path), join(dirname(original()), "day"));
    symlinkSync(`day/../20/${NAME}`, original());
    expect(drop(converter, path)).toBe(false);
    expect(existsSync(path)).toBe(true);
    expect(lstatSync(original()).isSymbolicLink()).toBe(true);
    expect(recorded(converter)).toEqual([1, 1]);
    expect(tree.lines).toEqual([]);
  });

  it("takes the original of a record as str(Path), without a trailing slash", () => {
    const path = archived();
    const records = { ses_a: `${original()}/` };
    tree.write(summaryOf("work-p--"), ArchiveTree.summary(records));
    const converter = scanned();
    original(TEXT);
    expect(drop(converter, path)).toBe(true);
    expect([existsSync(path), existsSync(original())]).toEqual([false, true]);
    expect(tree.lines).toEqual([
      `removed ${path} and its record: ${original()} has the same contents`,
    ]);
  });

  it("keeps the file its original links to", () => {
    const [converter, path] = duplicate();
    mkdirSync(dirname(original()), { recursive: true });
    symlinkSync(path, original());
    expect(drop(converter, path)).toBe(false);
    expect(existsSync(path)).toBe(true);
    expect(recorded(converter)).toEqual([1, 1]);
    expect(tree.lines).toEqual([]);
  });

  it.each([
    ["the original", ArchiveTree.session("ses_a", CWD)],
    ["the archived file", `${TEXT}${EXTRA}`],
  ])("keeps both files when %s is a strict prefix of the other", (shorter, text) => {
    const [converter, path] = duplicate();
    original(text);
    expect(drop(converter, path)).toBe(false);
    expect([existsSync(path), existsSync(original())]).toEqual([true, true]);
    expect(recorded(converter)).toEqual([1, 1]);
    const [first, second] =
      shorter === "the original" ? [original(), path] : [path, original()];
    expect(tree.lines).toEqual([
      `warning: ${first} is a strict prefix of ${second}, both files are kept`,
    ]);
  });

  it("keeps both files when the original has other bytes", () => {
    const [converter, path] = duplicate();
    original(ArchiveTree.session("ses_a", CWD, "ho"));
    expect(drop(converter, path)).toBe(false);
    expect([existsSync(path), existsSync(original())]).toEqual([true, true]);
    expect(recorded(converter)).toEqual([1, 1]);
    expect(tree.lines).toEqual([
      `warning: ${original()} exists again with other contents, both files are kept`,
    ]);
  });

  it("removes the file and the records of all summaries for the same bytes", () => {
    const [converter, path] = duplicate();
    original(TEXT);
    expect(drop(converter, path)).toBe(true);
    expect([existsSync(path), existsSync(original())]).toEqual([false, true]);
    expect(recorded(converter)).toEqual([0, 0]);
    expect(tree.lines).toEqual([
      `removed ${path} and its record: ${original()} has the same contents`,
    ]);
    expect(converter.counts.get("repaired")).toBe(1);
    expect([...converter.cleanup]).toEqual([dirname(path)]);
  });

  it("removes the file when the original is a hard link of it", () => {
    const [converter, path] = duplicate();
    mkdirSync(dirname(original()), { recursive: true });
    linkSync(path, original());
    expect(drop(converter, path)).toBe(true);
    expect([existsSync(path), existsSync(original())]).toEqual([false, true]);
  });

  it("only says what it would remove with --dry-run, the summaries in memory", () => {
    const [converter, path] = duplicate({ dryRun: true });
    original(TEXT);
    const files = [summaryOf("work-p--"), summaryOf("work-q--")];
    const before = files.map((file) => readFileSync(file));
    expect(drop(converter, path)).toBe(true);
    expect(files.map((file) => readFileSync(file))).toEqual(before);
    expect([existsSync(path), existsSync(original())]).toEqual([true, true]);
    expect(recorded(converter)).toEqual([0, 0]);
    expect(tree.lines).toEqual([`would remove ${path}`]);
    expect(converter.counts.get("repaired")).toBe(1);
    expect(converter.cleanup.size).toBe(0);
  });

  describe("with leftovers next to the original", () => {
    // A .copying copy and a .moving file with the bytes of the archived file; the
    // listing puts the hidden name first.
    function leftovers(): [string, string] {
      const copying = tree.write(tree.outside(`pi/p/.${NAME}.1.copying`), "partial");
      const moving = tree.write(tree.outside(`pi/p/${NAME}.2.moving`), TEXT);
      return [copying, moving];
    }

    it("removes them before it looks at the original, also when it is gone", () => {
      const [converter, path] = duplicate();
      const [copying, moving] = leftovers();
      expect(drop(converter, path)).toBe(false);
      expect([existsSync(copying), existsSync(moving), existsSync(path)]).toEqual([
        false,
        false,
        true,
      ]);
      expect(tree.lines).toEqual([
        `removed ${copying} left by an interrupted operation`,
        `removed ${moving}, identical to ${path}`,
      ]);
      expect(converter.counts.get("repaired")).toBe(2);
    });

    it("only says what it would remove with --dry-run", () => {
      const [converter, path] = duplicate({ dryRun: true });
      const [copying, moving] = leftovers();
      expect(drop(converter, path)).toBe(false);
      expect([existsSync(copying), existsSync(moving)]).toEqual([true, true]);
      expect(tree.lines).toEqual([
        `would remove ${copying}`,
        `would remove ${moving}, identical to ${path}`,
      ]);
    });

    it.each([false, true])("stops at Ctrl+C before the next one, dry run %s", (dry) => {
      const stop = new Stop();
      const setup = { dryRun: dry, interrupted: stop.interrupted };
      const [converter, path] = duplicate(setup);
      const [copying, moving] = leftovers();
      // The scan has made its checks; the one of the second leftover fires.
      stop.left = 1;
      expect(() => drop(converter, path)).toThrow(Interrupted);
      expect([existsSync(copying), existsSync(moving)]).toEqual([dry, true]);
      expect(tree.lines).toEqual([
        dry
          ? `would remove ${copying}`
          : `removed ${copying} left by an interrupted operation`,
      ]);
    });
  });
});
