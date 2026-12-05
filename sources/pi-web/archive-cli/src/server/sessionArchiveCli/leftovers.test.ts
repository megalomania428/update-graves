import { existsSync, linkSync, opendirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ArchiveTree } from "./archiveTree.testSupport.js";
import { comparePaths } from "./common.js";
import { NODE_READER, type Reader } from "./fileTimes.js";
import { Interrupted } from "./interrupt.js";

// Seconds of the mtime of backups: the later one is the newer backup.
const EARLIER = 1_700_000_000;
const LATER = 1_700_000_100;

let tree: ArchiveTree;

beforeEach(() => {
  tree = new ArchiveTree();
});

afterEach(() => {
  tree.remove();
});

function monthDir(): string {
  return tree.tree("p/2025/10");
}

function dayDir(): string {
  return tree.tree("p/2025/10/09");
}

// A session file and its parked copy with the same bytes in the day directory.
function parkedPair(name: string, id: string): { kept: string; parked: string } {
  const text = ArchiveTree.session(id);
  const kept = tree.write(join(dayDir(), name), text);
  const parked = tree.write(join(dayDir(), `${name}.0f0f.moving`), text);
  return { kept, parked };
}

// A disk whose open() fails with EIO for the paths given, as BrokenFile of the Python
// tests does for a whole file.
function broken(...paths: string[]): Reader {
  return {
    ...NODE_READER,
    open: (path) => {
      if (!paths.includes(path)) return NODE_READER.open(path);
      const message = `EIO: i/o error, open '${path}'`;
      throw Object.assign(new Error(message), { errno: -5, code: "EIO", path });
    },
  };
}

// Ctrl+C that comes once the run has passed count checks.
function after(count: number): () => boolean {
  let checks = 0;
  return () => {
    checks += 1;
    return checks > count;
  };
}

function present(...paths: string[]): boolean[] {
  return paths.map((path) => existsSync(path));
}

// Twelve backups of one month with the same mtime and their own record each. The test
// tells the listing order from the order of code points only while the last listed
// backup is not the last by code points, so such backups are deleted and the listing
// is read again; fewer than two left means this file system cannot tell them apart.
function equalBackups(skip: (note: string) => never): { order: string[] } {
  for (const name of "dakblchjegif".split("")) {
    tree.write(
      join(monthDir(), `.summary.json.${name}.previous`),
      ArchiveTree.summary({ [`ses_${name}`]: `/s/${name}.jsonl` }),
      EARLIER,
    );
  }
  for (;;) {
    const order = listed().map((name) => name.split(".")[3] ?? "");
    if (order.length < 2) {
      return skip(`the listing ${order.join("")} is in the order of code points`);
    }
    const last = order.at(-1) ?? "";
    if (last !== [...order].sort().at(-1)) return { order };
    rmSync(join(monthDir(), `.summary.json.${last}.previous`));
  }
}

function listed(): string[] {
  const dir = opendirSync(monthDir());
  const names: string[] = [];
  try {
    for (let entry = dir.readSync(); entry !== null; entry = dir.readSync()) {
      names.push(entry.name);
    }
  } finally {
    dir.closeSync();
  }
  return names;
}

describe("Leftovers.readBackup", () => {
  it("loads the newest backup by mtime when the month has no summary.json", () => {
    const older = tree.write(
      join(monthDir(), ".summary.json.b.previous"),
      ArchiveTree.summary({ ses_old: "/s/old.jsonl" }),
      EARLIER,
    );
    const newer = tree.write(
      join(monthDir(), ".summary.json.a.previous"),
      ArchiveTree.summary({ ses_new: "/s/new.jsonl" }),
      LATER,
    );
    const converter = tree.converter();
    converter.leftovers.readBackup(monthDir());
    const summary = join(monthDir(), "summary.json");
    const loaded = converter.summaries.loaded.get(summary);
    expect(loaded?.map((entry) => entry.sessionId)).toEqual(["ses_new"]);
    expect(present(older, newer, summary)).toEqual([true, true, false]);
    expect(tree.lines).toEqual([]);
    expect(converter.counts.items()).toEqual([]);
  });

  it("lets the scan of the archive see the records of the backup", () => {
    tree.write(
      join(monthDir(), ".summary.json.a.previous"),
      ArchiveTree.summary({ ses_a: "/s/a.jsonl" }),
    );
    const converter = tree.converter();
    converter.leftovers.readBackup(monthDir());
    converter.archive.scan();
    const records = converter.archive.records.get("ses_a");
    expect(records?.map((record) => record.summary)).toEqual([
      join(monthDir(), "summary.json"),
    ]);
  });

  it("leaves the summaries alone when the month has its summary.json", () => {
    tree.write(join(monthDir(), "summary.json"), ArchiveTree.summary({}));
    tree.write(
      join(monthDir(), ".summary.json.a.previous"),
      ArchiveTree.summary({ ses_a: "/s/a.jsonl" }),
    );
    const converter = tree.converter();
    converter.leftovers.readBackup(monthDir());
    expect(converter.summaries.loaded.size).toBe(0);
  });

  it("takes the last backup of the listing for equal times", (context) => {
    const { order } = equalBackups(context.skip);
    const last = order.at(-1) ?? "";
    const summary = join(monthDir(), "summary.json");
    const backup = (name: string): string =>
      join(monthDir(), `.summary.json.${name}.previous`);
    const converter = tree.converter();
    converter.leftovers.readBackup(monthDir());
    const loaded = converter.summaries.loaded.get(summary);
    expect(loaded?.map((entry) => entry.sessionId)).toEqual([`ses_${last}`]);
    const others = order.slice(0, -1).map(backup);
    const removed = [...others].sort(comparePaths);
    tree.converter({ dryRun: true }).leftovers.clean(monthDir());
    expect(tree.lines).toEqual([
      `would restore ${summary} from ${backup(last)}`,
      ...removed.map((path) => `would remove ${path}`),
    ]);
    expect(present(summary, ...others)).toEqual([false, ...others.map(() => true)]);
    tree.lines.length = 0;
    tree.converter().leftovers.clean(monthDir());
    expect(tree.lines).toEqual([
      `restored ${summary} from ${backup(last)}`,
      ...removed.map((path) => `removed ${path} left by an interrupted operation`),
    ]);
    expect(readFileSync(summary, "utf8")).toBe(
      ArchiveTree.summary({ [`ses_${last}`]: `/s/${last}.jsonl` }),
    );
    expect(present(...others)).toEqual(others.map(() => false));
  });
});

describe("Leftovers.clean", () => {
  it("restores the newest backup and removes the older one and the temp files", () => {
    const older = tree.write(
      join(monthDir(), ".summary.json.b.previous"),
      ArchiveTree.summary({ ses_old: "/s/old.jsonl" }),
      EARLIER,
    );
    const newest = ArchiveTree.summary({ ses_new: "/s/new.jsonl" });
    const newer = tree.write(join(monthDir(), ".summary.json.a.previous"), newest, LATER);
    // The temporary summaries of the daemon and of the command.
    const daemon = tree.write(join(monthDir(), ".summary.json.12.1700.0f0f.tmp"), "{");
    const command = tree.write(join(monthDir(), ".summary.json.12.abcd.tmp"), "{");
    const converter = tree.converter();
    converter.leftovers.clean(monthDir());
    const summary = join(monthDir(), "summary.json");
    expect(readFileSync(summary, "utf8")).toBe(newest);
    expect(present(older, newer, daemon, command)).toEqual([false, false, false, false]);
    expect(tree.lines).toEqual([
      `restored ${summary} from ${newer}`,
      `removed ${daemon} left by an interrupted operation`,
      `removed ${command} left by an interrupted operation`,
      `removed ${older} left by an interrupted operation`,
    ]);
    expect(converter.counts.get("repaired")).toBe(4);
    expect([...converter.cleanup]).toEqual([monthDir()]);
  });

  it("only says what it would do with --dry-run", () => {
    const older = tree.write(
      join(monthDir(), ".summary.json.b.previous"),
      ArchiveTree.summary({ ses_old: "/s/old.jsonl" }),
      EARLIER,
    );
    const newer = tree.write(
      join(monthDir(), ".summary.json.a.previous"),
      ArchiveTree.summary({ ses_new: "/s/new.jsonl" }),
      LATER,
    );
    const temp = tree.write(join(monthDir(), ".summary.json.12.abcd.tmp"), "{");
    const converter = tree.converter({ dryRun: true });
    converter.leftovers.clean(monthDir());
    const summary = join(monthDir(), "summary.json");
    expect(present(older, newer, temp, summary)).toEqual([true, true, true, false]);
    expect(tree.lines).toEqual([
      `would restore ${summary} from ${newer}`,
      `would remove ${temp}`,
      `would remove ${older}`,
    ]);
    expect(converter.counts.get("repaired")).toBe(3);
    expect(converter.cleanup.size).toBe(0);
  });

  it("removes every backup next to a summary.json and only names of leftovers", () => {
    const text = ArchiveTree.summary({ ses_a: "/s/a.jsonl" });
    const summary = tree.write(join(monthDir(), "summary.json"), text);
    // The star of glob() may be empty.
    const empty = tree.write(join(monthDir(), ".summary.json..previous"), "{}");
    const backup = tree.write(join(monthDir(), ".summary.json.a.previous"), "{}");
    const others = [
      ".summary.json.previous",
      "summary.json.a.previous",
      ".summary.json.a.tmp.bak",
    ].map((name) => tree.write(join(monthDir(), name), "{}"));
    const converter = tree.converter();
    converter.leftovers.clean(monthDir());
    expect(readFileSync(summary, "utf8")).toBe(text);
    expect(present(empty, backup)).toEqual([false, false]);
    expect(present(...others)).toEqual([true, true, true]);
    expect(tree.lines).toEqual([
      `removed ${empty} left by an interrupted operation`,
      `removed ${backup} left by an interrupted operation`,
    ]);
  });

  it("removes a .moving file with the bytes or the inode of the file next to it", () => {
    const first = parkedPair("a.jsonl", "ses_a");
    const kept = tree.write(join(dayDir(), "b.jsonl"), ArchiveTree.session("ses_b"));
    const linked = join(dayDir(), "b.jsonl.1111.moving");
    linkSync(kept, linked);
    const converter = tree.converter();
    converter.leftovers.clean(monthDir());
    expect(present(first.kept, first.parked, kept, linked)).toEqual([
      true,
      false,
      true,
      false,
    ]);
    expect(tree.lines).toEqual([
      `removed ${first.parked}, identical to ${first.kept}`,
      `removed ${linked}, identical to ${kept}`,
    ]);
    expect(converter.counts.get("repaired")).toBe(2);
    expect([...converter.cleanup]).toEqual([dayDir()]);
  });

  it("keeps a .moving file that differs from the file next to it with a warning", () => {
    const kept = tree.write(
      join(dayDir(), "a.jsonl"),
      ArchiveTree.session("ses_a", "/work/p", "grown"),
    );
    const parked = tree.write(
      join(dayDir(), "a.jsonl.0f0f.moving"),
      ArchiveTree.session("ses_a"),
    );
    const converter = tree.converter();
    converter.leftovers.clean(monthDir());
    expect(present(kept, parked)).toEqual([true, true]);
    expect(tree.lines).toEqual([
      `warning: ${parked} is left by an interrupted operation, compare with ${kept}`,
    ]);
    expect(converter.counts.get("warnings")).toBe(1);
    expect(converter.counts.get("repaired")).toBe(0);
  });

  it("queues a .moving file of a day without the file next to it for later", () => {
    const text = ArchiveTree.session("ses_a");
    const parked = tree.write(join(dayDir(), "a.jsonl.0f0f.moving"), text);
    // rsplit('.', 2)[0] of ".moving" is "", which names the day directory itself.
    const bare = tree.write(join(dayDir(), ".moving"), text);
    // Only the day directories of the month are looked into.
    tree.write(join(monthDir(), "x.jsonl.0f0f.moving"), text);
    const converter = tree.converter();
    converter.leftovers.clean(monthDir());
    expect(converter.leftovers.unplacedParked).toEqual([bare, parked]);
    expect(present(parked, bare)).toEqual([true, true]);
    expect(tree.lines).toEqual([]);
  });

  it("reports a .moving file it cannot read and goes on with the next one", () => {
    const first = parkedPair("a.jsonl", "ses_a");
    const second = parkedPair("b.jsonl", "ses_b");
    const converter = tree.converter({ reader: broken(first.parked) });
    converter.leftovers.clean(monthDir());
    const [problem, removed] = tree.lines;
    expect(tree.lines).toHaveLength(2);
    expect(problem?.startsWith(`problem: cannot read ${first.parked}: `)).toBe(true);
    expect(problem?.endsWith(`, ${first.parked} left as is`)).toBe(true);
    expect(removed).toBe(`removed ${second.parked}, identical to ${second.kept}`);
    expect(present(first.parked, second.parked)).toEqual([true, false]);
    expect(converter.counts.get("problems")).toBe(1);
  });

  it("stops at Ctrl+C before the next .moving file", () => {
    const first = parkedPair("a.jsonl", "ses_a");
    const second = parkedPair("b.jsonl", "ses_b");
    const converter = tree.converter({ interrupted: after(1) });
    expect(() => {
      converter.leftovers.clean(monthDir());
    }).toThrow(Interrupted);
    expect(present(first.parked, second.parked)).toEqual([false, true]);
  });

  it("stops at Ctrl+C before the next leftover", () => {
    const first = tree.write(join(monthDir(), ".summary.json.1.a.tmp"), "{");
    const second = tree.write(join(monthDir(), ".summary.json.2.b.tmp"), "{");
    const converter = tree.converter({ interrupted: after(1) });
    expect(() => {
      converter.leftovers.clean(monthDir());
    }).toThrow(Interrupted);
    expect(present(first, second)).toEqual([false, true]);
    expect(tree.lines).toEqual([`removed ${first} left by an interrupted operation`]);
  });
});

describe("Leftovers.resolveUnplaced", () => {
  it("removes a parked file identical to its original in a known directory", () => {
    const sessions = tree.outside("sessions/p");
    const text = ArchiveTree.session("ses_a", "/work/q");
    const original = tree.write(join(sessions, "a.jsonl"), text);
    const parked = tree.write(join(dayDir(), "a.jsonl.0f0f.moving"), text);
    const converter = tree.converter();
    converter.leftovers.knownDirs = [sessions];
    converter.leftovers.resolveUnplaced(parked);
    expect(present(original, parked)).toEqual([true, false]);
    expect(tree.lines).toEqual([`removed ${parked}, identical to ${original}`]);
    expect(converter.counts.get("repaired")).toBe(1);
  });

  it("finds the original in the default session dir of the cwd of its header", () => {
    // A cwd inside the temporary dir has no .pi/settings.json of the host.
    const cwd = tree.outside("work/p");
    const name = cwd.replace(/^[/\\]/u, "").replace(/[/\\:]/gu, "-");
    const text = ArchiveTree.session("ses_a", cwd);
    const sessions = join(tree.agentDir, "sessions", `--${name}--`);
    const original = tree.write(join(sessions, "a.jsonl"), text);
    const parked = tree.write(join(dayDir(), "a.jsonl.0f0f.moving"), text);
    const converter = tree.converter();
    converter.leftovers.resolveUnplaced(parked);
    expect(present(original, parked)).toEqual([true, false]);
    expect(tree.lines).toEqual([`removed ${parked}, identical to ${original}`]);
  });

  it("keeps a parked file whose original has another id or is not found", () => {
    const sessions = tree.outside("sessions/p");
    // A cwd inside the temporary dir has no .pi/settings.json of the host.
    const cwd = tree.outside("work/p");
    const name = cwd.replace(/^[/\\]/u, "").replace(/[/\\:]/gu, "-");
    tree.write(join(sessions, "a.jsonl"), ArchiveTree.session("ses_other"));
    const parked = tree.write(
      join(dayDir(), "a.jsonl.0f0f.moving"),
      ArchiveTree.session("ses_a", cwd),
    );
    const bare = tree.write(
      join(dayDir(), "b.jsonl.0f0f.moving"),
      `${JSON.stringify({ type: "session", id: "ses_b" })}\n`,
    );
    const converter = tree.converter();
    converter.leftovers.knownDirs = [sessions];
    converter.leftovers.resolveUnplaced(parked);
    converter.leftovers.knownDirs = [];
    converter.leftovers.resolveUnplaced(bare);
    const fallback = join(tree.agentDir, "sessions", `--${name}--`);
    expect(tree.lines).toEqual([
      `warning: ${parked} is left by an interrupted operation, its original is not ` +
        `in ${fallback}, ${sessions}, the file is kept`,
      `warning: ${bare} is left by an interrupted operation, its original is not ` +
        "in any known directory, the file is kept",
    ]);
    expect(present(parked, bare)).toEqual([true, true]);
    expect(converter.counts.get("warnings")).toBe(2);
  });

  it("takes the first candidate with the session id even when its bytes differ", () => {
    const one = tree.outside("one");
    const two = tree.outside("two");
    const text = ArchiveTree.session("ses_a");
    const changed = tree.write(
      join(one, "a.jsonl"),
      ArchiveTree.session("ses_a", "/work/p", "grown"),
    );
    const same = tree.write(join(two, "a.jsonl"), text);
    const parked = tree.write(join(dayDir(), "a.jsonl.0f0f.moving"), text);
    const converter = tree.converter();
    converter.leftovers.knownDirs = [two, one];
    converter.leftovers.resolveUnplaced(parked);
    expect(present(changed, same, parked)).toEqual([true, true, true]);
    expect(tree.lines).toEqual([
      `warning: ${parked} is left by an interrupted operation, compare with ${changed}`,
    ]);
  });

  it("matches two headers without an id, as Python compares None with None", () => {
    const sessions = tree.outside("sessions/p");
    const text = `${JSON.stringify({ type: "session", cwd: "/work/p" })}\n`;
    const original = tree.write(join(sessions, "a.jsonl"), text);
    const parked = tree.write(join(dayDir(), "a.jsonl.0f0f.moving"), text);
    const converter = tree.converter();
    converter.leftovers.knownDirs = [sessions];
    converter.leftovers.resolveUnplaced(parked);
    expect(tree.lines).toEqual([`removed ${parked}, identical to ${original}`]);
  });
});

describe("Leftovers.resolveParked", () => {
  it("only says what it would remove with --dry-run", () => {
    const { kept, parked } = parkedPair("a.jsonl", "ses_a");
    const converter = tree.converter({ dryRun: true });
    converter.leftovers.resolveParked(parked, kept);
    expect(present(kept, parked)).toEqual([true, true]);
    expect(tree.lines).toEqual([`would remove ${parked}, identical to ${kept}`]);
    expect(converter.counts.get("repaired")).toBe(1);
    expect(converter.cleanup.size).toBe(0);
  });
});

describe("Leftovers.removeLeftover", () => {
  it("stops on a leftover that is gone, without a line or a count", () => {
    const converter = tree.converter();
    const gone = join(monthDir(), ".summary.json.a.previous");
    expect(() => {
      converter.leftovers.removeLeftover(gone);
    }).toThrow(/ENOENT/u);
    expect(tree.lines).toEqual([]);
    expect(converter.counts.get("repaired")).toBe(0);
  });
});

describe("Leftovers.leftoversNear", () => {
  it("gives the .moving and .copying files of the name and keeps the listing", () => {
    const sessions = tree.outside("sessions/p");
    const original = tree.write(join(sessions, "a.jsonl"), ArchiveTree.session("ses_a"));
    const names = [
      "a.jsonl.1.moving",
      ".a.jsonl.2.copying",
      // A copy of another session whose name starts with the name, as in Python.
      ".a.jsonl.extra.jsonl.5.copying",
      "a.jsonl.3.tmp",
      "ab.jsonl.4.moving",
    ];
    for (const name of names) tree.write(join(sessions, name), "{}");
    const converter = tree.converter();
    const expected = [
      ".a.jsonl.2.copying",
      ".a.jsonl.extra.jsonl.5.copying",
      "a.jsonl.1.moving",
    ].map((name) => join(sessions, name));
    expect(converter.leftovers.leftoversNear(original)).toEqual(expected);
    tree.write(join(sessions, "a.jsonl.6.moving"), "{}");
    expect(converter.leftovers.leftoversNear(original)).toEqual(expected);
  });

  it("gives nothing for a directory it cannot list", () => {
    const converter = tree.converter();
    const missing = tree.outside("none/a.jsonl");
    expect(converter.leftovers.leftoversNear(missing)).toEqual([]);
  });
});
