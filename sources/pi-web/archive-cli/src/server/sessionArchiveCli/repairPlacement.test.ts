import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ArchiveTree,
  brokenReader,
  Stop,
  type RunSetup,
} from "./archiveTree.testSupport.js";
import type { Converter } from "./converter.js";
import { Interrupted } from "./interrupt.js";
import { moment, projectCwds, singleFile, slot } from "./repairPlacement.js";

const CWD = "/work/p";
// The project directory of CWD in the tree.
const PROJECT = "work-p--";
const STAMP = "2025-10-20T08:00:00.000Z";
const STAMP_MS = Date.UTC(2025, 9, 20, 8);

let tree: ArchiveTree;

beforeEach(() => {
  tree = new ArchiveTree();
});

afterEach(() => {
  tree.remove();
});

// The header line of a session file; JSON leaves out the fields that are undefined.
function header(id: string, cwd?: string, timestamp?: string): string {
  return `${JSON.stringify({ type: "session", id, cwd, timestamp })}\n`;
}

// A converter whose index has read the tree.
function scanned(setup: RunSetup = {}): Converter {
  const converter = tree.converter(setup);
  converter.scanArchive();
  return converter;
}

function projects(paths: readonly string[], prefix = ""): void {
  const text = JSON.stringify({ projects: paths.map((path) => ({ path })) });
  tree.write(join(tree.dataDir, "projects.json"), `${prefix}${text}`);
}

// Files with the same bytes of the session ses_a dated STAMP, at paths under the tree.
function copies(...paths: string[]): string[] {
  const text = header("ses_a", CWD, STAMP);
  return paths.map((path) => tree.write(tree.tree(path), text));
}

function filesOf(converter: Converter): string[] {
  return converter.archive.files.get("ses_a") ?? [];
}

function present(...paths: string[]): boolean[] {
  return paths.map((path) => existsSync(path));
}

describe("projectCwds", () => {
  it("takes the cwd of a record, of a session header and of a PI WEB project", () => {
    tree.write(
      tree.tree(`${PROJECT}/2025/10/summary.json`),
      ArchiveTree.summary({ ses_a: "/s/a.jsonl" }),
    );
    tree.write(tree.tree("work-q--/2025/10/20/b.jsonl"), header("ses_b", "/work/q"));
    tree.write(tree.tree("work-r--/2025/10/20/c.jsonl"), header("ses_c"));
    // A BOM, as an editor on Windows may write it, does not hide the projects.
    projects(["/work/r", "/work/s"], "\uFEFF");
    const converter = scanned();
    expect(projectCwds(converter)).toEqual(
      new Map([
        [tree.tree(PROJECT), CWD],
        [tree.tree("work-q--"), "/work/q"],
        [tree.tree("work-r--"), "/work/r"],
      ]),
    );
    expect(tree.lines).toEqual([]);
  });

  it("reports a directory that fits several cwds, in order, and leaves it out", () => {
    tree.write(tree.tree("a-b-c--/2025/10/20/x.jsonl"), header("ses_x", "/a/b-c"));
    tree.write(tree.tree("a-b-c--/2025/10/20/y.jsonl"), header("ses_y", "/a-b/c"));
    const converter = scanned();
    expect(projectCwds(converter)).toEqual(new Map());
    expect(tree.lines).toEqual([
      `problem: ${tree.tree("a-b-c--")} fits several cwds: /a-b/c, /a/b-c, left as is`,
    ]);
    expect(converter.counts.get("problems")).toBe(1);
  });

  it("reports a directory that no cwd fits, also one with a header without an id", () => {
    // The header names the cwd of the directory, but without an id it gives none.
    const text = `${JSON.stringify({ type: "session", cwd: "/stray" })}\n`;
    tree.write(tree.tree("stray--/x.jsonl"), text);
    const converter = scanned();
    expect(projectCwds(converter)).toEqual(new Map());
    expect(tree.lines).toEqual([
      "problem: no record, session header or PI WEB project gives a cwd that fits " +
        `${tree.tree("stray--")}, left as is`,
    ]);
  });

  it("skips a directory without session files and records, even of a project", () => {
    tree.write(tree.tree("empty--/notes.txt"), "notes");
    projects(["/empty"]);
    expect(projectCwds(scanned())).toEqual(new Map());
    expect(tree.lines).toEqual([]);
  });
});

describe("moment", () => {
  it("takes the time of a UUIDv7 id before the file name and the header", () => {
    const id = "01928f5e-3a00-7000-8000-000000000000";
    const name = `2024-01-01T00-00-00-000Z_${id}.jsonl`;
    const path = tree.write(tree.tree(`${PROJECT}/s/${name}`), header(id, CWD, STAMP));
    expect(moment(scanned(), id, path)).toBe(Number.parseInt("01928f5e3a00", 16));
  });

  it("takes the time in the file name, also after a dot, before the header", () => {
    const name = ".2025-10-09T08-53-20-123Z_ses_a.jsonl";
    const text = header("ses_a", CWD, STAMP);
    const path = tree.write(tree.tree(`${PROJECT}/s/${name}`), text);
    expect(moment(scanned(), "ses_a", path)).toBe(Date.UTC(2025, 9, 9, 8, 53, 20, 123));
  });

  it("takes the timestamp of the header the scan has read", () => {
    const [path = ""] = copies(`${PROJECT}/s/a.jsonl`);
    const converter = scanned();
    // A rewrite after the scan does not count: the file is not read again.
    tree.write(path, header("ses_a", CWD, "2025-11-01T00:00:00.000Z"));
    expect(moment(converter, "ses_a", path)).toBe(STAMP_MS);
  });

  it.each([[undefined], ["not a time"], ["2025-02-30T00:00:00.000Z"]])(
    "has no time without a valid stamp: %j",
    (stamp) => {
      const text = header("ses_a", CWD, stamp);
      const path = tree.write(tree.tree(`${PROJECT}/s/a.jsonl`), text);
      expect(moment(scanned(), "ses_a", path)).toBeUndefined();
    },
  );
});

describe("slot", () => {
  it("gives the day directory of the time in the project of the cwd", () => {
    const [path = ""] = copies(`${PROJECT}/s/a.jsonl`);
    const found = slot(scanned(), "ses_a", path, "/work/q");
    expect(found?.monthDir).toBe(tree.tree("work-q--/2025/10"));
    expect(found?.dayDir).toBe(tree.tree("work-q--/2025/10/20"));
    expect(tree.lines).toEqual([]);
  });

  it("takes a file that is already in its day directory", () => {
    const [path = ""] = copies(`${PROJECT}/2025/10/20/a.jsonl`);
    expect(slot(scanned(), "ses_a", path, CWD)?.dayDir).toBe(dirname(path));
    expect(tree.lines).toEqual([]);
  });

  it("reports a file whose name another file takes in its day directory", () => {
    const [path = ""] = copies(`${PROJECT}/s/a.jsonl`);
    const taken = tree.write(
      tree.tree(`${PROJECT}/2025/10/20/a.jsonl`),
      header("ses_b", CWD, STAMP),
    );
    const converter = scanned();
    expect(slot(converter, "ses_a", path, CWD)).toBeUndefined();
    expect(tree.lines).toEqual([`problem: ${taken} exists, ${path} is left as is`]);
    expect(converter.counts.get("problems")).toBe(1);
    expect(present(path, taken)).toEqual([true, true]);
  });

  it("reports a file without a time", () => {
    const path = tree.write(tree.tree(`${PROJECT}/s/a.jsonl`), header("ses_a", CWD));
    expect(slot(scanned(), "ses_a", path, CWD)).toBeUndefined();
    expect(tree.lines).toEqual([`problem: cannot date session file ${path}`]);
  });
});

describe("singleFile", () => {
  it("gives the only file of a session without other checks", () => {
    const [path] = copies(`${PROJECT}/s/a.jsonl`);
    const converter = scanned();
    expect(singleFile(converter, "ses_a", filesOf(converter), new Map())).toBe(path);
    expect(tree.lines).toEqual([]);
  });

  it("keeps the copy in its day directory and removes the others", () => {
    const [first = "", second = "", inDay = ""] = copies(
      `${PROJECT}/0stash/a.jsonl`,
      `${PROJECT}/1stash/a.jsonl`,
      `${PROJECT}/2025/10/20/a.jsonl`,
    );
    const converter = scanned();
    const paths = filesOf(converter);
    expect(paths).toEqual([first, second, inDay]);
    expect(singleFile(converter, "ses_a", paths, projectCwds(converter))).toBe(inDay);
    expect(present(first, second, inDay)).toEqual([false, false, true]);
    expect(tree.lines).toEqual([
      `removed ${first}, identical to ${inDay}`,
      `removed ${second}, identical to ${inDay}`,
    ]);
    expect(converter.counts.get("repaired")).toBe(2);
    expect([...converter.cleanup]).toEqual([dirname(first), dirname(second)]);
  });

  it("keeps the first copy when none is in its day directory", () => {
    const [first = "", second = ""] = copies(
      `${PROJECT}/0stash/a.jsonl`,
      `${PROJECT}/1stash/a.jsonl`,
    );
    const converter = scanned();
    const paths = filesOf(converter);
    expect(singleFile(converter, "ses_a", paths, projectCwds(converter))).toBe(first);
    expect(present(first, second)).toEqual([true, false]);
    expect(tree.lines).toEqual([`removed ${second}, identical to ${first}`]);
  });

  it("only says what it would remove with --dry-run", () => {
    const [first = "", inDay = ""] = copies(
      `${PROJECT}/0stash/a.jsonl`,
      `${PROJECT}/2025/10/20/a.jsonl`,
    );
    const converter = scanned({ dryRun: true });
    const paths = filesOf(converter);
    expect(singleFile(converter, "ses_a", paths, projectCwds(converter))).toBe(inDay);
    expect(present(first, inDay)).toEqual([true, true]);
    expect(tree.lines).toEqual([`would remove ${first}, identical to ${inDay}`]);
    expect(converter.counts.get("repaired")).toBe(1);
    expect(converter.cleanup.size).toBe(0);
  });

  it("leaves copies with other bytes as they are", () => {
    // The headers are equal: the copies differ only in a line after them.
    const text = header("ses_a", CWD, STAMP);
    const first = tree.write(tree.tree(`${PROJECT}/0stash/a.jsonl`), text);
    const second = tree.write(
      tree.tree(`${PROJECT}/2025/10/20/a.jsonl`),
      `${text}${JSON.stringify({ text: "other" })}\n`,
    );
    const converter = scanned();
    const paths = filesOf(converter);
    expect(singleFile(converter, "ses_a", paths, projectCwds(converter))).toBeUndefined();
    expect(present(first, second)).toEqual([true, true]);
    expect(tree.lines).toEqual([
      `problem: session ses_a has several files: ${first}, ${second}, left as is`,
    ]);
  });

  it("leaves identical copies in two projects as they are", () => {
    const [first = "", second = ""] = copies(
      `${PROJECT}/2025/10/20/a.jsonl`,
      "work-q--/2025/10/20/a.jsonl",
    );
    const converter = scanned();
    const cwds = new Map([
      [tree.tree(PROJECT), CWD],
      [tree.tree("work-q--"), "/work/q"],
    ]);
    expect(singleFile(converter, "ses_a", filesOf(converter), cwds)).toBeUndefined();
    expect(present(first, second)).toEqual([true, true]);
    expect(tree.lines).toEqual([
      `problem: session ses_a has several files: ${first}, ${second}, left as is`,
    ]);
  });

  it("leaves identical copies in a project without a cwd as they are", () => {
    const [first = "", second = ""] = copies(
      `${PROJECT}/0stash/a.jsonl`,
      `${PROJECT}/2025/10/20/a.jsonl`,
    );
    const converter = scanned();
    expect(singleFile(converter, "ses_a", filesOf(converter), new Map())).toBeUndefined();
    expect(present(first, second)).toEqual([true, true]);
    expect(tree.lines).toEqual([
      `problem: session ses_a has several files: ${first}, ${second}, left as is`,
    ]);
  });

  it("leaves identical copies without a time as they are", () => {
    const text = header("ses_a", CWD);
    const first = tree.write(tree.tree(`${PROJECT}/0stash/a.jsonl`), text);
    const second = tree.write(tree.tree(`${PROJECT}/1stash/a.jsonl`), text);
    const converter = scanned();
    const paths = filesOf(converter);
    expect(singleFile(converter, "ses_a", paths, projectCwds(converter))).toBeUndefined();
    expect(present(first, second)).toEqual([true, true]);
    expect(tree.lines).toEqual([
      `problem: cannot date session files ${first}, ${second}, left as is`,
    ]);
  });

  it("leaves a session that a file the scan could not read may hold as it is", () => {
    // Python places a readable copy and drops the record of the other one.
    const name = "2025-10-20T08-00-00-000Z_ses_a.jsonl";
    const [stray = "", inDay = ""] = copies(
      `${PROJECT}/0stash/${name}`,
      `${PROJECT}/2025/10/20/${name}`,
    );
    const locked = tree.write(
      tree.tree(`work-q--/2025/10/20/${name}`),
      header("ses_a", "/work/q"),
    );
    const converter = scanned({ reader: brokenReader(locked) });
    const paths = filesOf(converter);
    expect(paths).toEqual([stray, inDay]);
    const cwds = projectCwds(converter);
    // The scan and projectCwds have said what they found; singleFile adds one line.
    tree.lines.length = 0;
    expect(singleFile(converter, "ses_a", paths, cwds)).toBeUndefined();
    expect(tree.lines).toEqual([
      `problem: session ses_a may be in ${locked}, which cannot be read, left as is`,
    ]);
    expect(present(stray, inDay, locked)).toEqual([true, true, true]);
    expect(converter.counts.get("repaired")).toBe(0);
  });

  it("stops at Ctrl+C before the next copy", () => {
    const [first = "", second = "", inDay = ""] = copies(
      `${PROJECT}/0stash/a.jsonl`,
      `${PROJECT}/1stash/a.jsonl`,
      `${PROJECT}/2025/10/20/a.jsonl`,
    );
    const stop = new Stop();
    const converter = scanned({ interrupted: stop.interrupted });
    const paths = filesOf(converter);
    const cwds = projectCwds(converter);
    // The check of the last iteration, where inDay is kept, fires with no copy to remove.
    stop.left = 2;
    expect(() => singleFile(converter, "ses_a", paths, cwds)).toThrow(Interrupted);
    expect(present(first, second, inDay)).toEqual([false, false, true]);
    expect(tree.lines).toEqual([
      `removed ${first}, identical to ${inDay}`,
      `removed ${second}, identical to ${inDay}`,
    ]);
  });

  it("stops at Ctrl+C with --dry-run too", () => {
    const [first = "", inDay = ""] = copies(
      `${PROJECT}/0stash/a.jsonl`,
      `${PROJECT}/2025/10/20/a.jsonl`,
    );
    const stop = new Stop();
    const converter = scanned({ dryRun: true, interrupted: stop.interrupted });
    const paths = filesOf(converter);
    const cwds = projectCwds(converter);
    // The check of the last iteration, where inDay is kept, fires.
    stop.left = 1;
    expect(() => singleFile(converter, "ses_a", paths, cwds)).toThrow(Interrupted);
    expect(present(first, inDay)).toEqual([true, true]);
    expect(tree.lines).toEqual([`would remove ${first}, identical to ${inDay}`]);
  });
});
