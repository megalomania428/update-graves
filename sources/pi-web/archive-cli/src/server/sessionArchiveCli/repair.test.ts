import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  utimesSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ArchiveTree } from "./archiveTree.testSupport.js";
import { Interrupted } from "./interrupt.js";
import { repair } from "./repair.js";

const ROOT = process.getuid?.() === 0;
const PROJECT = "work-p--";
const MONTH = `${PROJECT}/2025/10`;
// The day directory of STAMP in the project of /work/p.
const DAY = `${MONTH}/20`;
const STAMP = "2025-10-20T08:00:00.000Z";
// The latest entry of every session, and a day after it, in seconds since the epoch.
const LATEST = "2025-10-20T09:30:00.000Z";
const LATEST_SECONDS = Date.parse(LATEST) / 1000;
const NEXT_DAY_SECONDS = LATEST_SECONDS + 86_400;

let tree: ArchiveTree;

beforeEach(() => {
  tree = new ArchiveTree();
});

afterEach(() => {
  tree.remove();
});

// A session file of /work/p dated STAMP with a message at LATEST; more replaces fields
// of the header.
function session(id: string, more: Record<string, unknown> = {}): string {
  const entries = [
    { type: "session", id, cwd: "/work/p", timestamp: STAMP, ...more },
    { type: "message", timestamp: LATEST },
  ];
  return entries.map((entry) => `${JSON.stringify(entry)}\n`).join("");
}

// Where pi keeps a session file of /work/p under the agent dir of the tree.
function origin(name: string): string {
  return join(tree.agentDir, "sessions", "--work-p--", name);
}

// A summary of MONTH, or a file of it under another name, with a record per session id
// and original path.
function recorded(
  records: Readonly<Record<string, string>>,
  name = "summary.json",
): string {
  return tree.write(tree.tree(`${MONTH}/${name}`), ArchiveTree.summary(records));
}

function summaryPath(): string {
  return tree.tree(`${MONTH}/summary.json`);
}

function flatDir(): string {
  return join(tree.dataDir, "archived-sessions");
}

// The leftovers of interrupted operations beside a session a in DAY: a summary a failed
// undo left only in its backup, a .moving file whose original is in the directory of
// the record of a, hidden .copying files and two names the glob of Python does not take.
function leftovers() {
  const b = session("ses_b");
  const restored = { ses_a: tree.outside("restored/a.jsonl") };
  return {
    a: tree.write(tree.tree(`${DAY}/a.jsonl`), session("ses_a")),
    backup: recorded(restored, ".summary.json.1.previous"),
    original: tree.write(tree.outside("restored/b.jsonl"), b),
    parked: tree.write(tree.tree(`${DAY}/b.jsonl.0f0f.moving`), b),
    flatCopy: tree.write(join(flatDir(), ".a.jsonl.1.copying"), b),
    deepCopy: tree.write(tree.tree(`${PROJECT}/one/.a.jsonl.2.copying`), b),
    plain: tree.write(join(flatDir(), "a.copying"), b),
    bare: tree.write(join(flatDir(), ".copying"), b),
  };
}

// The bytes and the mtime of a file, undefined for a missing one.
function state(path: string): unknown {
  if (!existsSync(path)) return undefined;
  return [readFileSync(path, "utf8"), statSync(path).mtimeMs];
}

function mtimeSeconds(path: string): number {
  return Math.round(statSync(path).mtimeMs / 1000);
}

describe("repair", () => {
  // An opencode session the script imported: its id has no time, its name has.
  it("dates a file by the time in its name, not by its header", () => {
    const name = "2025-10-20T08-00-00-000Z_ses_a.jsonl";
    const text = session("ses_a", { timestamp: "2001-01-01T00:00:00.000Z" });
    const wrong = tree.write(tree.tree(`${PROJECT}/2001/01/01/${name}`), text);
    recorded({ ses_a: origin(name) });
    repair(tree.converter());
    expect(existsSync(wrong)).toBe(false);
    expect(readFileSync(tree.tree(`${DAY}/${name}`), "utf8")).toBe(text);
  });

  it("dates a hidden file by the time in its name without the dots", () => {
    const name = ".2025-10-09T08-00-00-000Z_ses_a.jsonl";
    const stashed = tree.write(tree.tree(`${PROJECT}/stash/${name}`), session("ses_a"));
    repair(tree.converter());
    expect(existsSync(stashed)).toBe(false);
    expect(existsSync(tree.tree(`${PROJECT}/2025/10/09/${name}`))).toBe(true);
  });

  it("resolves the leftovers of interrupted operations before the placements", () => {
    const paths = leftovers();
    repair(tree.converter());
    expect(existsSync(paths.backup)).toBe(false);
    expect(JSON.parse(readFileSync(summaryPath(), "utf8"))).toMatchObject({
      sessions: [{ sessionId: "ses_a" }],
    });
    for (const gone of [paths.parked, paths.flatCopy, paths.deepCopy]) {
      expect(existsSync(gone)).toBe(false);
    }
    for (const kept of [paths.a, paths.original, paths.plain, paths.bare]) {
      expect(existsSync(kept)).toBe(true);
    }
  });

  it("changes nothing with --dry-run and says what it would do", () => {
    const paths = leftovers();
    const stashed = tree.write(tree.tree(`${PROJECT}/stash/c.jsonl`), session("ses_c"));
    utimesSync(paths.a, NEXT_DAY_SECONDS, NEXT_DAY_SECONDS);
    const all = [...Object.values(paths), stashed];
    const before = all.map(state);
    repair(tree.converter({ dryRun: true, fixMtime: true }));
    expect(all.map(state)).toEqual(before);
    expect(existsSync(summaryPath())).toBe(false);
    expect(tree.lines).toEqual(
      expect.arrayContaining([
        `would restore ${summaryPath()} from ${paths.backup}`,
        `would remove ${paths.flatCopy}`,
        `would remove ${paths.deepCopy}`,
        `would remove ${paths.parked}, identical to ${paths.original}`,
        `would move ${stashed} to ${tree.tree(DAY)}`,
        `would set the mtime of ${paths.a} to ${LATEST}`,
      ]),
    );
  });

  it.each([false, true])("sets the mtime back only with --fix-mtime: %s", (fixMtime) => {
    const path = tree.tree(`${DAY}/a.jsonl`);
    tree.write(path, session("ses_a"), NEXT_DAY_SECONDS);
    recorded({ ses_a: origin("a.jsonl") });
    repair(tree.converter({ fixMtime }));
    expect(mtimeSeconds(path)).toBe(fixMtime ? LATEST_SECONDS : NEXT_DAY_SECONDS);
  });

  it.each([false, true])("drops a record without a file, dry run: %s", (dryRun) => {
    tree.write(tree.tree(`${DAY}/a.jsonl`), session("ses_a"));
    recorded({ ses_a: origin("a.jsonl"), ses_gone: origin("gone.jsonl") });
    const before = state(summaryPath());
    tree.converter({ dryRun }).run();
    const verb = dryRun ? "would remove" : "removed";
    expect(tree.lines).toContain(
      `${verb} the record of missing gone.jsonl from ${summaryPath()}`,
    );
    if (dryRun) {
      expect(state(summaryPath())).toEqual(before);
      return;
    }
    expect(JSON.parse(readFileSync(summaryPath(), "utf8"))).toMatchObject({
      sessions: [{ sessionId: "ses_a" }],
    });
    expect(readFileSync(summaryPath(), "utf8")).not.toContain("ses_gone");
  });

  it.skipIf(ROOT)("stops on a flat directory that cannot be checked", () => {
    const closed = tree.outside("closed");
    tree.write(join(closed, "inside", ".a.jsonl.1.copying"), "{}");
    mkdirSync(tree.dataDir, { recursive: true });
    symlinkSync(join(closed, "inside"), flatDir());
    tree.write(tree.tree(`${PROJECT}/stash/a.jsonl`), session("ses_a"));
    chmodSync(closed, 0);
    try {
      expect(() => {
        repair(tree.converter());
      }).toThrow(`cannot list ${flatDir()}: `);
    } finally {
      chmodSync(closed, 0o755);
    }
  });

  // Python finds no .copying files in such a directory and goes on.
  it.skipIf(ROOT)("stops on a flat directory it cannot list after the months", () => {
    recorded({ ses_a: origin("a.jsonl") }, ".summary.json.1.previous");
    const stashed = tree.write(tree.tree(`${PROJECT}/stash/a.jsonl`), session("ses_a"));
    tree.write(join(flatDir(), ".a.jsonl.1.copying"), "{}");
    chmodSync(flatDir(), 0);
    try {
      expect(() => {
        repair(tree.converter());
      }).toThrow(`cannot list ${flatDir()}: `);
    } finally {
      chmodSync(flatDir(), 0o755);
    }
    expect(existsSync(summaryPath())).toBe(true);
    expect(existsSync(stashed)).toBe(true);
  });
});

describe.each([false, true])("repair and Ctrl+C, dry run: %s", (dryRun) => {
  // Ctrl+C comes once the run has said a line that starts with done, or would, with
  // --dry-run, so the check before the second step of the loop stops the run. With
  // --dry-run the first step is only said, and the line is the only one of its kind.
  function stopped(done: string, would: string, fixMtime = false): void {
    const start = dryRun ? would : done;
    const converter = tree.converter({
      dryRun,
      fixMtime,
      interrupted: () => tree.lines.some((line) => line.startsWith(start)),
    });
    expect(() => {
      repair(converter);
    }).toThrow(Interrupted);
    expect(tree.lines.filter((line) => line.startsWith(start))).toHaveLength(1);
  }

  it("stops before the next month", () => {
    for (const month of ["10", "11"]) {
      const backup = `${PROJECT}/2025/${month}/.summary.json.1.previous`;
      tree.write(tree.tree(backup), ArchiveTree.summary({}));
    }
    stopped("restored ", "would restore ");
    expect(existsSync(tree.tree(`${PROJECT}/2025/10/summary.json`))).toBe(!dryRun);
    expect(existsSync(tree.tree(`${PROJECT}/2025/11/summary.json`))).toBe(false);
  });

  it("stops before the next .copying file", () => {
    const copies = ["a", "b"].map((name) =>
      tree.write(join(flatDir(), `.${name}.jsonl.1.copying`), "{}"),
    );
    stopped("removed ", "would remove ");
    expect(copies.map((path) => existsSync(path))).toEqual([dryRun, true]);
  });

  it("stops before the next .moving file whose original is elsewhere", () => {
    tree.write(tree.tree(`${DAY}/a.jsonl`), session("ses_a"));
    recorded({ ses_a: tree.outside("restored/a.jsonl") });
    const parked = ["b", "c"].map((name) => {
      const text = session(`ses_${name}`);
      tree.write(tree.outside(`restored/${name}.jsonl`), text);
      return tree.write(tree.tree(`${DAY}/${name}.jsonl.0f0f.moving`), text);
    });
    stopped("removed ", "would remove ");
    expect(parked.map((path) => existsSync(path))).toEqual([dryRun, true]);
  });

  it("stops before the next file to place", () => {
    const stashed = ["a", "b"].map((name) =>
      tree.write(tree.tree(`${PROJECT}/stash/${name}.jsonl`), session(`ses_${name}`)),
    );
    stopped("moved ", `would move ${tree.tree(`${PROJECT}/stash/a.jsonl`)} to `);
    expect(stashed.map((path) => existsSync(path))).toEqual([dryRun, true]);
    expect(tree.lines.join("\n")).not.toContain(stashed[1]);
  });

  it("stops before the next mtime to set", () => {
    const paths = ["a", "b"].map((name) => {
      const path = tree.tree(`${DAY}/${name}.jsonl`);
      return tree.write(path, session(`ses_${name}`), NEXT_DAY_SECONDS);
    });
    recorded({ ses_a: origin("a.jsonl"), ses_b: origin("b.jsonl") });
    stopped("set the mtime ", "would set the mtime ", true);
    expect(paths.map(mtimeSeconds)).toEqual(
      dryRun ? [NEXT_DAY_SECONDS, NEXT_DAY_SECONDS] : [LATEST_SECONDS, NEXT_DAY_SECONDS],
    );
  });
});
