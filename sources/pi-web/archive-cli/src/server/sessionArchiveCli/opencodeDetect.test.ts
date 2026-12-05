import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SUMMARY_VERSION } from "../sessions/sessionArchiveStore.js";
import { Converter, ReadError } from "./converter.js";
import { ArchiveEntry, TreeSlot } from "./entries.js";
import { NODE_READER, type Reader } from "./fileTimes.js";
import {
  ancestorsFirst,
  detectImported,
  opencodeRoot,
  type DetectContext,
} from "./opencodeDetect.js";
import { sessionRow } from "./opencodeRows.testSupport.js";
import { OpencodePlace } from "./opencodeTranscription.js";
import { OpencodeSession } from "./opencodeValues.js";
import type { Options } from "./options.js";

const CWD = "/work/p";
// 2025-10-09T08:53:20.000Z
const CREATED = 1_760_000_000_000;
const ID = "ses_parent";
const ROOT = process.getuid?.() === 0;

let dir: string | undefined;

afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function tempDir(): string {
  dir ??= mkdtempSync(join(tmpdir(), "pi-web-archive-detect-"));
  return dir;
}

function session(sessionId: string, parentId: string | null = null): OpencodeSession {
  return OpencodeSession.of(sessionRow(sessionId, CREATED, { parent_id: parentId }));
}

function byId(sessions: readonly OpencodeSession[]): Map<string, OpencodeSession> {
  return new Map(sessions.map((item) => [item.sessionId, item]));
}

function ids(sessions: readonly OpencodeSession[]): string[] {
  return sessions.map((item) => item.sessionId);
}

interface Run {
  readonly context: DetectContext;
  readonly place: OpencodePlace;
  readonly said: string[];
}

// A converter over a data dir in a temporary directory with the tree index of the scan
// as files, and the place of the session ID with its file in sessions/ there.
function run(
  files: Record<string, string[]> = {},
  reader: Reader = NODE_READER,
): Run {
  const said: string[] = [];
  const options: Options = {
    dataDir: join(tempDir(), "data"),
    mode: "opencode",
    dryRun: false,
    naming: undefined,
    opencode: undefined,
    fixMtime: false,
  };
  const say = (message: string): void => {
    said.push(message);
  };
  const converter = new Converter(options, say, {}, tempDir(), reader);
  const archive = { files: new Map(Object.entries(files)) };
  const context = Object.assign(converter, { archive });
  const place = new OpencodePlace({
    session: session(ID),
    cwd: CWD,
    slot: TreeSlot.at(context.treeRoot, CWD, CREATED),
    original: originalPath(),
    parentPath: undefined,
  });
  return { context, place, said };
}

function originalPath(): string {
  return join(tempDir(), "sessions", session(ID).fileName);
}

function flatPath(name: string): string {
  return join(tempDir(), "data", "archived-sessions", name);
}

function write(path: string, contents: string | Uint8Array): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
  return path;
}

function sessionFile(path: string, sessionId = ID): string {
  return write(path, `${JSON.stringify({ type: "session", id: sessionId })}\n`);
}

function summary(place: OpencodePlace, originalPath: string, cwd = CWD): void {
  const entry = new ArchiveEntry({
    sessionId: ID,
    cwd,
    archivedAt: "2025-10-09T09:00:00.000Z",
    originalPath,
    messageCount: 2,
    name: undefined,
    parentSessionPath: undefined,
  });
  const data = { version: SUMMARY_VERSION, sessions: [entry.toSummary()] };
  write(place.slot.summary, `${JSON.stringify(data)}\n`);
}

function indexPath(): string {
  return join(tempDir(), "data", "archived-sessions.json");
}

function index(records: readonly object[]): void {
  write(indexPath(), `${JSON.stringify({ sessions: records })}\n`);
}

function restored(origin: string): object {
  return { kind: "restored", origin };
}

function flatFound(path: string, origin = path): object {
  return { kind: "flat", path, origin };
}

// The paths under the temporary directory with file contents, to see nothing is written.
function listed(): Map<string, string> {
  const names = readdirSync(tempDir(), { encoding: "utf8", recursive: true });
  return new Map(
    names.map((name) => {
      const path = join(tempDir(), name);
      return [name, statSync(path).isFile() ? readFileSync(path, "utf8") : ""];
    }),
  );
}

// A reader that fails with EIO on one path, as a broken disk does.
function failingOn(broken: string): Reader {
  return {
    ...NODE_READER,
    open: (path) => {
      if (path !== broken) return openSync(path, "r");
      throw Object.assign(new Error(`EIO: i/o error, open '${path}'`), {
        errno: -5,
        code: "EIO",
        path,
      });
    },
  };
}

describe("opencodeRoot", () => {
  it("climbs to the farthest known ancestor", () => {
    const leaf = session("ses_leaf", "ses_mid");
    const all = [session("ses_root"), session("ses_mid", "ses_root"), leaf];
    expect(opencodeRoot(leaf, byId(all)).sessionId).toBe("ses_root");
  });

  it("stops at a parent that is not in the database", () => {
    const leaf = session("ses_leaf", "ses_mid");
    const all = [session("ses_mid", "ses_gone"), leaf];
    expect(opencodeRoot(leaf, byId(all)).sessionId).toBe("ses_mid");
  });

  it("takes a session without a parent and one of its own as the root", () => {
    const all = [session("ses_alone"), session("ses_self", "ses_self")];
    const map = byId(all);
    expect(all.map((item) => opencodeRoot(item, map).sessionId)).toEqual(ids(all));
  });

  it("ends a cycle at the last session before the start", () => {
    const all = [session("ses_a", "ses_b"), session("ses_b", "ses_a")];
    const map = byId(all);
    const roots = all.map((item) => opencodeRoot(item, map).sessionId);
    expect(roots).toEqual(["ses_b", "ses_a"]);
  });
});

describe("ancestorsFirst", () => {
  it("puts a parent read after its child first (T:623)", () => {
    const all = [session("ses_child", ID), session(ID)];
    expect(ids(ancestorsFirst(all, byId(all)))).toEqual([ID, "ses_child"]);
  });

  it("puts a grandchild after both its ancestors (T:633)", () => {
    const grand = session("ses_grand", "ses_child");
    const all = [grand, session("ses_child", ID), session(ID)];
    const ordered = ids(ancestorsFirst(all, byId(all)));
    expect(ordered).toEqual([ID, "ses_child", "ses_grand"]);
  });

  it("keeps the order of unrelated sessions and of missing parents", () => {
    const orphan = session("ses_a", "ses_gone");
    const all = [session("ses_b"), orphan, session("ses_c", "ses_b")];
    const ordered = ids(ancestorsFirst(all, byId(all)));
    expect(ordered).toEqual(["ses_b", "ses_a", "ses_c"]);
  });

  it("gives each session of a cycle once", () => {
    const cycle = [session("ses_a", "ses_b"), session("ses_b", "ses_a")];
    const all = [...cycle, session("ses_s", "ses_s")];
    const ordered = ids(ancestorsFirst(all, byId(all)));
    expect(ordered).toEqual(["ses_b", "ses_a", "ses_s"]);
  });
});

describe("detectImported", () => {
  it("finds nothing in an empty data dir", () => {
    const { context, place, said } = run();
    expect(detectImported(context, place)).toEqual({ kind: "absent" });
    expect(said).toEqual([]);
  });

  it("returns the one file of the tree before it looks at the target", () => {
    const { context, place, said } = run({ [ID]: ["/archive/a.jsonl"] });
    sessionFile(place.target, "ses_other");
    const expected = { kind: "tree", path: "/archive/a.jsonl" };
    expect(detectImported(context, place)).toEqual(expected);
    expect(said).toEqual([]);
  });

  it("leaves a session with several files of the tree as it is", () => {
    const files = ["/archive/a.jsonl", "/archive/b.jsonl"];
    const { context, place, said } = run({ [ID]: files });
    expect(detectImported(context, place)).toEqual({ kind: "conflict" });
    const paths = files.join(", ");
    const message = `session ${ID} has several files: ${paths}, left as is`;
    expect(said).toEqual([`problem: ${message}`]);
    expect(context.counts.get("problems")).toBe(1);
  });

  it("leaves a target taken by a file of another session (T:587)", () => {
    const { context, place, said } = run();
    sessionFile(place.target, "ses_other");
    expect(detectImported(context, place)).toEqual({ kind: "conflict" });
    const message = `${place.target} exists but is not a file of session ${ID}`;
    expect(said).toEqual([`problem: ${message}`]);
  });

  describe("recorded origin (RecordedOriginTest)", () => {
    it("finds the restored file at the recorded path (T:924)", () => {
      const { context, place } = run();
      sessionFile(join(tempDir(), "sessions-a", "parent.jsonl"));
      const recorded = `${tempDir()}/sessions-a/../sessions-a/parent.jsonl`;
      summary(place, recorded);
      expect(detectImported(context, place)).toEqual(restored(recorded));
      expect(context.counts.get("present")).toBe(0);
    });

    it("does not take a file of another session at the recorded path (T:935)", () => {
      const { context, place } = run();
      summary(place, sessionFile(join(tempDir(), "sessions-a", "p.jsonl"), "ses_other"));
      expect(detectImported(context, place)).toEqual({ kind: "absent" });
    });

    it("finds nothing when the recorded file is gone (T:943)", () => {
      const { context, place } = run();
      summary(place, join(tempDir(), "sessions-a", "parent.jsonl"));
      expect(detectImported(context, place)).toEqual({ kind: "absent" });
    });

    it("prefers the recorded path to the copy in the session dir (T:951)", () => {
      const { context, place } = run();
      const recorded = sessionFile(join(tempDir(), "sessions-a", "parent.jsonl"));
      summary(place, recorded);
      sessionFile(place.original);
      expect(detectImported(context, place)).toEqual(restored(recorded));
    });

    it("takes the copy in the session dir without the recorded file (T:965)", () => {
      const { context, place } = run();
      summary(place, join(tempDir(), "sessions-a", "parent.jsonl"));
      sessionFile(place.original);
      expect(detectImported(context, place)).toEqual(restored(place.original));
    });

    it("skips a record of the session with another cwd", () => {
      const { context, place } = run();
      summary(place, sessionFile(join(tempDir(), "sessions-a", "p.jsonl")), "/work/q");
      expect(detectImported(context, place)).toEqual({ kind: "absent" });
    });
  });

  describe("flat archive (FlatReimportTest)", () => {
    it("finds a renamed file by the record of its id (T:2585)", () => {
      const { context, place } = run();
      const renamed = sessionFile(flatPath("renamed.jsonl"));
      index([{ sessionId: ID, archivePath: renamed, originalPath: "/s/a.jsonl" }]);
      expect(detectImported(context, place)).toEqual(flatFound(renamed, "/s/a.jsonl"));
      index([{ sessionId: ID, archivePath: renamed, originalPath: "/s/b.jsonl" }]);
      expect(detectImported(context, place)).toEqual(flatFound(renamed, "/s/b.jsonl"));
    });

    it("finds a file no record names by its name (T:2597)", () => {
      const { context, place } = run();
      const flat = sessionFile(flatPath(place.session.fileName));
      index([]);
      expect(detectImported(context, place)).toEqual(flatFound(flat));
    });

    it("is not hidden by a record of another session (T:2603)", () => {
      const { context, place } = run();
      const other = sessionFile(flatPath("other.jsonl"));
      const flat = sessionFile(flatPath(place.session.fileName));
      index([{ sessionId: "ses_other", archivePath: other, originalPath: "/o.jsonl" }]);
      expect(detectImported(context, place)).toEqual(flatFound(flat));
    });

    it("takes the origin of the first record of the session (T:680)", () => {
      const { context, place } = run();
      const renamed = sessionFile(flatPath("renamed.jsonl"));
      index([
        { sessionId: ID, originalPath: "/elsewhere/first.jsonl" },
        { sessionId: ID, archivePath: renamed, originalPath: "/elsewhere/second.jsonl" },
      ]);
      const expected = flatFound(renamed, "/elsewhere/first.jsonl");
      expect(detectImported(context, place)).toEqual(expected);
    });

    it.each([
      { name: "bad UTF-8", contents: Uint8Array.from([0xff, 0xfe]) },
      { name: "bad JSON", contents: "{" },
      { name: "no sessions", contents: "{}\n" },
    ])("reads an index with $name as no records", ({ contents }) => {
      const { context, place } = run();
      write(indexPath(), contents);
      const flat = sessionFile(flatPath(place.session.fileName));
      expect(detectImported(context, place)).toEqual(flatFound(flat));
    });

    it("reads an index it cannot open as no records", () => {
      const { context, place } = run();
      mkdirSync(indexPath(), { recursive: true });
      const flat = sessionFile(flatPath(place.session.fileName));
      expect(detectImported(context, place)).toEqual(flatFound(flat));
    });

    it("prefers the restored file to the flat one", () => {
      const { context, place } = run();
      sessionFile(flatPath(place.session.fileName));
      sessionFile(place.original);
      expect(detectImported(context, place)).toEqual(restored(place.original));
    });

    it.skipIf(ROOT)("finds a file by its name in a flat dir it cannot list", () => {
      const { context, place } = run();
      const flat = sessionFile(flatPath(place.session.fileName));
      const closed = dirname(flat);
      chmodSync(closed, 0o311);
      try {
        expect(() => readdirSync(closed)).toThrow();
        expect(detectImported(context, place)).toEqual(flatFound(flat));
      } finally {
        chmodSync(closed, 0o755);
      }
    });
  });

  it("stops on an unreadable flat file of the index before both restored files", () => {
    const renamed = flatPath("renamed.jsonl");
    const { context, place, said } = run({}, failingOn(renamed));
    sessionFile(renamed);
    sessionFile(place.original);
    index([{ sessionId: ID, archivePath: renamed }]);
    expect(() => detectImported(context, place)).toThrow(ReadError);
    expect(said).toEqual([]);
    summary(place, sessionFile(join(tempDir(), "sessions-a", "parent.jsonl")));
    context.summaries.loaded.clear();
    expect(() => detectImported(context, place)).toThrow(ReadError);
    expect(said).toEqual([]);
  });

  it("lets a ReadError of the restored file out", () => {
    const { context, place } = run({}, failingOn(originalPath()));
    sessionFile(place.original);
    expect(() => detectImported(context, place)).toThrow(ReadError);
  });

  it("writes nothing", () => {
    const { context, place } = run();
    summary(place, join(tempDir(), "sessions-a", "parent.jsonl"));
    index([{ sessionId: ID, originalPath: "/s/a.jsonl" }]);
    const before = listed();
    expect(detectImported(context, place)).toEqual({ kind: "absent" });
    expect(listed()).toEqual(before);
  });
});
