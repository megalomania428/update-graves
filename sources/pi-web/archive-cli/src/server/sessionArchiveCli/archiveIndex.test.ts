import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SUMMARY_VERSION } from "../sessions/sessionArchiveStore.js";
import { OriginMap, Placement } from "./archiveIndex.js";
import { Converter } from "./converter.js";
import { ArchiveEntry, TreeSlot } from "./entries.js";
import { NODE_READER, type Reader } from "./fileTimes.js";
import { Interrupted } from "./interrupt.js";
import type { Options } from "./options.js";

const ROOT = process.getuid?.() === 0;
// The time prefix pi gives a session file name, which the files of opencode imports keep.
const STAMP = "2025-10-09T08-53-20-123Z_";
const FIELDS = {
  cwd: "/work/p",
  archivedAt: "2025-10-09T09:00:00.000Z",
  messageCount: 1,
};

let dir: string | undefined;

afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function tempDir(): string {
  dir ??= mkdtempSync(join(tmpdir(), "pi-web-archive-index-"));
  return dir;
}

// A path in the archive tree of the data dir of run().
function tree(...names: string[]): string {
  return join(tempDir(), "data", "archived-projects", ...names);
}

interface Run {
  readonly converter: Converter;
  readonly lines: string[];
}

// A run of --repair on the data dir of tree(): reader stands for the disk and
// interrupted for Ctrl+C.
function run(
  reader: Reader = NODE_READER,
  interrupted = (): boolean => false,
  dryRun = false,
): Run {
  const lines: string[] = [];
  const options: Options = {
    dataDir: join(tempDir(), "data"),
    mode: "repair",
    dryRun,
    naming: undefined,
    opencode: undefined,
    fixMtime: false,
  };
  const say = (line: string): void => {
    lines.push(line);
  };
  const converter = new Converter(
    options,
    say,
    {},
    tempDir(),
    reader,
    undefined,
    interrupted,
  );
  return { converter, lines };
}

// A file of the tree at a path with "/" between its parts.
function written(path: string, text: string): string {
  const full = tree(...path.split("/"));
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
  return full;
}

// A session file of the tree whose header has the id and cwd given.
function session(path: string, id: unknown, cwd = "/work/p"): string {
  return written(path, `${JSON.stringify({ type: "session", id, cwd })}\n`);
}

// A summary of the tree with a record per session id and original path.
function summary(path: string, records: Record<string, string>): string {
  const sessions = Object.entries(records).map(([sessionId, originalPath]) => ({
    sessionId,
    originalPath,
    ...FIELDS,
  }));
  return written(path, JSON.stringify({ version: SUMMARY_VERSION, sessions }));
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

describe("ArchiveIndex.scan", () => {
  it("indexes session files at any depth, hidden ones too, but not leftovers", () => {
    // T:2114-2123 and the hidden file of T:2089-2113.
    const first = session("p/2025/10/09/a.jsonl", "ses_a");
    const hidden = session("p/deep/x/.h.jsonl", "ses_h");
    session("p/2025/10/09/.a.jsonl.0f0f.copying", "ses_c");
    session("p/2025/10/09/a.jsonl.0f0f.moving", "ses_m");
    const { converter } = run();
    converter.archive.scan();
    expect([...converter.archive.files]).toEqual([
      ["ses_a", [first]],
      ["ses_h", [hidden]],
    ]);
    expect(converter.archive.headers.get(first)).toEqual({
      type: "session",
      id: "ses_a",
      cwd: "/work/p",
    });
    expect(converter.archive.unreadable).toEqual([]);
    expect(converter.archive.failed).toEqual([]);
  });

  it("takes a header without a session id as unreadable, not as failed", () => {
    // T:2355-2362: an empty file has no header.
    const empty = written("p/e.jsonl", "");
    const numeric = session("p/n.jsonl", 5);
    const blank = session("p/s.jsonl", "");
    const missing = session("p/u.jsonl", undefined);
    const { converter } = run();
    converter.archive.scan();
    expect(converter.archive.unreadable).toEqual([empty, numeric, blank, missing]);
    expect(converter.archive.files.size).toBe(0);
    expect(converter.archive.headers.size).toBe(0);
    expect(converter.archive.failed).toEqual([]);
  });

  it("indexes a readable file by the id of its header, not of its record", () => {
    // T:2364-2395 and T:2464-2469: hidden or not, with the id of its record or another,
    // a file is indexed by its header, every record keeps its id and nothing is blocked.
    summary("p/2025/10/summary.json", {
      ses_a: "/s/a.jsonl",
      ses_b: "/elsewhere/.b.jsonl",
    });
    const renamed = session("p/2025/10/09/a.jsonl", "ses_new");
    const hidden = session("p/2025/10/09/.a.jsonl", "ses_h");
    const own = session("p/2025/10/09/.b.jsonl", "ses_b");
    const { converter } = run();
    converter.archive.scan();
    expect([...converter.archive.files]).toEqual([
      ["ses_h", [hidden]],
      ["ses_b", [own]],
      ["ses_new", [renamed]],
    ]);
    expect(converter.archive.recordOf("ses_a", hidden)?.entry.originalPath).toBe(
      "/s/a.jsonl",
    );
    expect(converter.archive.recordOf("ses_b", own)?.entry.originalPath).toBe(
      "/elsewhere/.b.jsonl",
    );
    expect(converter.archive.blocked.size).toBe(0);
    expect(converter.archive.failed).toEqual([]);
  });

  it("fails a file it cannot read, blocks its sessions and indexes the rest", () => {
    // T:1912-1937 and T:2452-2478: by the record with its name, hidden or not, and by
    // the id in a time-prefixed name; the first file of an id stays.
    summary("p/2025/10/summary.json", {
      ses_moved: "/s/moved.jsonl",
      ses_hidden: "/s/hid.jsonl",
      ses_other: "/s/other.jsonl",
    });
    const good = session("p/2025/10/09/good.jsonl", "ses_good");
    const moved = session("p/2025/10/09/moved.jsonl", "ses_moved");
    const named = session(`p/${STAMP}ses_named.jsonl`, "ses_named");
    const unknown = session("p/unknown.jsonl", "ses_unknown");
    const hidden = session("p/x/.hid.jsonl", "ses_hidden");
    const stamped = session(`p/x/.${STAMP}ses_dot.jsonl`, "ses_dot");
    const again = session("q/moved.jsonl", "ses_moved");
    const { converter } = run(broken(moved, named, unknown, hidden, stamped, again));
    converter.archive.scan();
    const reason = "i/o error";
    expect(converter.archive.failed).toEqual([
      { path: moved, reason },
      { path: named, reason },
      { path: unknown, reason },
      { path: stamped, reason },
      { path: hidden, reason },
      { path: again, reason },
    ]);
    expect([...converter.archive.blocked]).toEqual([
      ["ses_moved", moved],
      ["ses_named", named],
      ["ses_dot", stamped],
      ["ses_hidden", hidden],
    ]);
    expect([...converter.archive.files]).toEqual([["ses_good", [good]]]);
  });

  it("reads the summaries at any depth and the ones read before the scan", () => {
    const month = summary("p/2025/10/summary.json", { ses_a: "/s/a.jsonl" });
    const old = summary("p/.old/summary.json", { ses_b: "/s/b.jsonl" });
    const { converter } = run(NODE_READER, () => false, true);
    // A summary a dry run restored from its backup only in memory.
    const restored = tree("p", "2025", "11", "summary.json");
    const entry = new ArchiveEntry({
      sessionId: "ses_r",
      originalPath: "/s/r.jsonl",
      ...FIELDS,
    });
    converter.summaries.loaded.set(restored, [entry]);
    converter.archive.scan();
    const records = converter.archive.allRecords();
    expect(records.map((record) => [record.summary, record.entry.sessionId])).toEqual([
      [old, "ses_b"],
      [month, "ses_a"],
      [restored, "ses_r"],
    ]);
    // The records hold the entries of the summaries, not copies.
    expect(records[1]?.entry).toBe(converter.summaries.entries(month)[0]);
    expect(records[2]?.entry).toBe(entry);
  });

  it("stops on a summary.json that is a directory, as Python does", () => {
    mkdirSync(tree("p", "2025", "10", "summary.json"), { recursive: true });
    const { converter } = run();
    expect(() => {
      converter.archive.scan();
    }).toThrow("EISDIR");
  });

  it("takes a dangling summary.json link for a summary without records", () => {
    mkdirSync(tree("p", "2025"), { recursive: true });
    symlinkSync(tree("missing.json"), tree("p", "2025", "summary.json"));
    const { converter } = run();
    converter.archive.scan();
    expect(converter.archive.records.size).toBe(0);
  });

  it("stops at Ctrl+C before the next file and keeps no failure for it", () => {
    const first = session("p/a.jsonl", "ses_a");
    session("p/b.jsonl", "ses_b");
    const opened: string[] = [];
    const reader: Reader = {
      ...NODE_READER,
      open: (path) => {
        opened.push(path);
        return NODE_READER.open(path);
      },
    };
    const { converter } = run(reader, () => opened.length > 0);
    expect(() => {
      converter.scanArchive();
    }).toThrow(Interrupted);
    expect(opened).toEqual([first]);
    expect([...converter.archive.files.keys()]).toEqual(["ses_a"]);
    expect(converter.archive.failed).toEqual([]);
  });

  it("stops at Ctrl+C before a project that has no session files", () => {
    mkdirSync(tree("p"), { recursive: true });
    const { converter } = run(NODE_READER, () => true);
    expect(() => {
      converter.archive.scan();
    }).toThrow(Interrupted);
  });

  it("stops at Ctrl+C before the next summary of a project", () => {
    const first = summary("p/2025/10/summary.json", { ses_a: "/s/a.jsonl" });
    summary("p/2025/11/summary.json", { ses_b: "/s/b.jsonl" });
    const held: { converter?: Converter } = {};
    const read = (): boolean => (held.converter?.summaries.loaded.size ?? 0) > 0;
    const { converter } = run(NODE_READER, read);
    held.converter = converter;
    expect(() => {
      converter.archive.scan();
    }).toThrow(Interrupted);
    expect(converter.archive.allRecords().map((record) => record.summary)).toEqual([
      first,
    ]);
  });

  it("stops at Ctrl+C before it blocks the sessions of an unreadable file", () => {
    const bad = session("p/a.jsonl", "ses_a");
    let raised = false;
    const reader: Reader = {
      ...NODE_READER,
      open: (path) => {
        raised = true;
        return broken(bad).open(path);
      },
    };
    const { converter } = run(reader, () => raised);
    expect(() => {
      converter.archive.scan();
    }).toThrow(Interrupted);
    expect(converter.archive.blocked.size).toBe(0);
    expect(converter.archive.failed).toEqual([{ path: bad, reason: "i/o error" }]);
  });
});

describe("Converter.scanArchive", () => {
  it("reads the tree only when called, not when the converter is made", () => {
    const path = session("p/a.jsonl", "ses_a");
    const { converter } = run();
    expect(converter.archive.files.size).toBe(0);
    converter.scanArchive();
    expect([...converter.archive.files]).toEqual([["ses_a", [path]]]);
  });

  it("reports every file it cannot read as a problem", () => {
    const good = session("p/a.jsonl", "ses_a");
    const bad = session("p/b.jsonl", "ses_b");
    const { converter, lines } = run(broken(bad));
    converter.scanArchive();
    expect(lines).toEqual([`problem: cannot read ${bad}: i/o error, left as is`]);
    expect(converter.counts.get("problems")).toBe(1);
    expect([...converter.archive.files]).toEqual([["ses_a", [good]]]);
  });

  it.skipIf(ROOT)("reports a file without read permission and goes on", () => {
    // T:2124-2143.
    session("p/a.jsonl", "ses_a");
    const closed = session("p/b.jsonl", "ses_b");
    chmodSync(closed, 0);
    const { converter, lines } = run();
    converter.scanArchive();
    expect(lines).toEqual([
      `problem: cannot read ${closed}: permission denied, left as is`,
    ]);
    expect([...converter.archive.files.keys()]).toEqual(["ses_a"]);
  });

  it.skipIf(ROOT)("stops on a directory it cannot list", () => {
    // rglob() of Python skips it and hides its sessions.
    session("p/a.jsonl", "ses_a");
    session("p/closed/b.jsonl", "ses_b");
    const closed = tree("p", "closed");
    chmodSync(closed, 0);
    try {
      const { converter } = run();
      expect(() => {
        converter.scanArchive();
      }).toThrow(`cannot list ${closed}: permission denied`);
    } finally {
      chmodSync(closed, 0o755);
    }
  });
});

describe("ArchiveIndex queries", () => {
  it("finds the record in the project of a file first", () => {
    const mine = summary("q/2025/10/summary.json", { ses_a: "/s/a.jsonl" });
    const other = summary("p/2025/10/summary.json", { ses_a: "/s/a.jsonl" });
    const { converter } = run();
    converter.archive.scan();
    const index = converter.archive;
    expect(index.recordOf("ses_a", tree("q", "x", "a.jsonl"))?.summary).toBe(mine);
    expect(index.recordOf("ses_a", tree("r", "a.jsonl"))?.summary).toBe(other);
    expect(index.recordOf("ses_b", tree("q", "a.jsonl"))).toBeUndefined();
    expect(index.projectOf(tree("q", "x", "a.jsonl"))).toBe(tree("q"));
    expect(() => index.projectOf(join(tempDir(), "a.jsonl"))).toThrow(RangeError);
  });

  it("counts files, unreadable and failed ones and records as project content", () => {
    const failed = session("a/a.jsonl", "ses_a");
    written("b/b.jsonl", "");
    summary("c/2025/10/summary.json", { ses_c: "/s/c.jsonl" });
    summary("d/2025/10/summary.json", {});
    mkdirSync(tree("e"), { recursive: true });
    session("f/f.jsonl", "ses_f");
    const { converter } = run(broken(failed));
    converter.archive.scan();
    const names = ["a", "b", "c", "d", "e", "f"];
    const content = names.map((name) => converter.archive.hasContent(tree(name)));
    expect(content).toEqual([true, true, true, false, false, true]);
  });

  it("gives the cwds of the records and headers of a project", () => {
    summary("p/2025/10/summary.json", { ses_a: "/s/a.jsonl" });
    session("p/2025/10/09/b.jsonl", "ses_b", "/work/p/./x");
    session("p/2025/10/09/c.jsonl", "ses_c", "");
    session("q/d.jsonl", "ses_d", "/work/q");
    const { converter } = run();
    converter.archive.scan();
    const cwds = converter.archive.cwdsIn(tree("p"));
    expect(cwds).toEqual(new Set(["/work/p", "/work/p/x"]));
  });

  it("gives the sorted directories of the original files of all records", () => {
    summary("p/2025/10/summary.json", { ses_a: "/s/b/a.jsonl", ses_b: "/s/a/b.jsonl" });
    summary("q/2025/10/summary.json", { ses_c: "/s/a/c.jsonl" });
    const { converter } = run();
    converter.archive.scan();
    expect(converter.archive.originDirs()).toEqual(["/s/a", "/s/b"]);
  });
});

describe("Placement", () => {
  it("targets the day directory of its slot with the name the file has now", () => {
    const placement = new Placement({
      path: "/t/p/2025/10/08/.old.jsonl",
      cwd: "/work/p",
      slot: new TreeSlot("/t/p/2025/10", "/t/p/2025/10/09"),
      entry: new ArchiveEntry({
        sessionId: "ses_a",
        originalPath: "/s/new.jsonl",
        ...FIELDS,
      }),
      records: [],
      header: {},
    });
    expect(placement.target).toBe("/t/p/2025/10/09/.old.jsonl");
  });
});

describe("OriginMap", () => {
  it("keeps an origin once and groups origins by name without leading dots", () => {
    const origins = new OriginMap();
    origins.add("/a/.x.jsonl");
    origins.add("/b/x.jsonl");
    origins.add("/a/.x.jsonl");
    expect([...origins.known]).toEqual(["/a/.x.jsonl", "/b/x.jsonl"]);
    expect([...origins.byName]).toEqual([["x.jsonl", ["/a/.x.jsonl", "/b/x.jsonl"]]]);
    expect(origins.moved.size).toBe(0);
  });
});
