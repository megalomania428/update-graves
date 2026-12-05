import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  utimesSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SUMMARY_VERSION } from "../sessions/sessionArchiveStore.js";
import { ArchiveTree } from "./archiveTree.testSupport.js";
import { Converter } from "./converter.js";
import type { Linker } from "./fileMoves.js";
import { main } from "./main.js";
import { Summaries } from "./summaries.js";

type Fields = Record<string, unknown>;

const PROJECT = "work-p--";
const OTHER = "work-q--";
const STAMP = "2025-10-20T08:00:00.000Z";
// The latest entry of every session, in seconds since the epoch.
const LATEST_SECONDS = Date.parse("2025-10-20T09:30:00.000Z") / 1000;
// The fields of a record only PI WEB knows, which a repair must keep.
const STORED = { archivedAt: "2020-01-01T00:00:00.000Z", messageCount: 7 };

let tree: ArchiveTree;

beforeEach(() => {
  tree = new ArchiveTree();
});

afterEach(() => {
  vi.restoreAllMocks();
  tree.remove();
});

class Sink extends Writable {
  text = "";

  override _write(chunk: Buffer, _encoding: string, done: () => void): void {
    this.text += chunk.toString("utf8");
    done();
  }
}

// The day directory of STAMP in a project directory.
function day(project = PROJECT): string {
  return `${project}/2025/10/20`;
}

function summaryOf(project = PROJECT): string {
  return tree.tree(`${project}/2025/10/summary.json`);
}

// A session file of /work/p dated STAMP with a message at LATEST_SECONDS; more replaces
// fields of the header, extra entries follow the message.
function session(id: string, more: Fields = {}, ...extra: Fields[]): string {
  const entries = [
    { type: "session", id, cwd: "/work/p", timestamp: STAMP, ...more },
    { type: "message", timestamp: new Date(LATEST_SECONDS * 1000).toISOString() },
    ...extra,
  ];
  return entries.map((entry) => `${JSON.stringify(entry)}\n`).join("");
}

// Where pi keeps a session file of a project under the agent dir of the tree.
function origin(name: string, project = PROJECT): string {
  return join(tree.agentDir, "sessions", `--${project}`, name);
}

// A record of a session file of /work/p as PI WEB writes it.
function record(sessionId: string, name: string, more: Fields = {}): Fields {
  return {
    sessionId,
    cwd: "/work/p",
    archivedAt: "2025-10-21T00:00:00.000Z",
    originalPath: origin(name),
    messageCount: 1,
    ...more,
  };
}

function recorded(records: readonly Fields[], project = PROJECT): void {
  const text = JSON.stringify({ version: SUMMARY_VERSION, sessions: records });
  tree.write(summaryOf(project), text);
}

function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parsed(text: string): Fields {
  const value: unknown = JSON.parse(text);
  if (!isFields(value)) throw new Error(`not a JSON object: ${text}`);
  return value;
}

function sessionsOf(path: string): Fields[] {
  const sessions = parsed(readFileSync(path, "utf8"))["sessions"];
  if (!Array.isArray(sessions) || !sessions.every(isFields)) {
    throw new Error(`no sessions of records in ${path}`);
  }
  return sessions;
}

function records(project = PROJECT): Fields[] {
  const path = summaryOf(project);
  return existsSync(path) ? sessionsOf(path) : [];
}

function header(path: string): Fields {
  const [first = ""] = readFileSync(path, "utf8").split("\n");
  return parsed(first);
}

// The paths under archived-projects/ whose last part matches.
function treeFiles(matches: (name: string) => boolean): string[] {
  const root = tree.tree("");
  return readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((path) => matches(basename(path)))
    .map((path) => join(root, path))
    .sort();
}

function allRecords(): Fields[] {
  return treeFiles((name) => name === "summary.json").flatMap(sessionsOf);
}

// projects.json of PI WEB with the project of /work/q.
function registerOther(): void {
  const text = JSON.stringify({ projects: [{ path: "/work/q" }] });
  tree.write(join(tree.dataDir, "projects.json"), text);
}

// The whole command with --repair on the data dir of the tree.
async function runMain(...args: string[]): Promise<{ code: number; stdout: string }> {
  const stdout = new Sink();
  const env = {
    HOME: tree.dir,
    PI_CODING_AGENT_DIR: tree.agentDir,
    PI_WEB_CONFIG: join(tree.dir, "config.json"),
  };
  const io = { env, cwd: tree.dir, stdout, stderr: new Sink() };
  const code = await main(["--repair", "--data-dir", tree.dataDir, ...args], io);
  return { code, stdout: stdout.text };
}

describe("repair of a family whose records changed by hand", () => {
  // A parent a.jsonl and the child b.jsonl pi forked from it, both of the day of STAMP
  // with their records; parentAt puts the record of the parent at another path.
  function family(parentAt?: string): { parent: string; child: string } {
    const parent = tree.write(tree.tree(`${day()}/a.jsonl`), session("ses_parent"));
    const fork = { parentSession: origin("a.jsonl") };
    const child = tree.write(tree.tree(`${day()}/b.jsonl`), session("ses_child", fork));
    const moved = parentAt === undefined ? {} : { originalPath: parentAt };
    recorded([
      record("ses_parent", "a.jsonl", moved),
      record("ses_child", "b.jsonl", { parentSessionPath: origin("a.jsonl") }),
    ]);
    return { parent, child };
  }

  it("follows a parent recorded under a dot name", () => {
    const moved = tree.outside("restored/.a.jsonl");
    const { parent, child } = family(moved);
    renameSync(parent, tree.tree(`${day()}/.a.jsonl`));
    const converter = tree.converter();
    converter.run();
    expect(converter.counts.get("problems")).toBe(0);
    expect(tree.lines.join("\n")).not.toContain("is not found");
    expect(header(child)["parentSession"]).toBe(moved);
  });

  it("follows a parent recorded at another path", () => {
    const moved = tree.outside("restored/a.jsonl");
    const { child } = family(moved);
    const converter = tree.converter();
    converter.run();
    expect(converter.counts.get("problems")).toBe(0);
    expect(header(child)["parentSession"]).toBe(moved);
    expect(records()).toContainEqual(
      expect.objectContaining({ sessionId: "ses_child", parentSessionPath: moved }),
    );
  });

  it("finds a parent restored elsewhere despite its old record", () => {
    const { parent, child } = family();
    const elsewhere = tree.outside("restored/c.jsonl");
    tree.write(tree.tree(`${day()}/c.jsonl`), session("ses_x"));
    recorded([...records(), record("ses_x", "c.jsonl", { originalPath: elsewhere })]);
    const restored = tree.outside("restored/a.jsonl");
    mkdirSync(dirname(restored), { recursive: true });
    renameSync(parent, restored);
    const converter = tree.converter();
    converter.run();
    expect(converter.counts.get("problems")).toBe(0);
    expect(header(child)["parentSession"]).toBe(restored);
    expect(records().map((item) => item["sessionId"])).not.toContain("ses_parent");
  });
});

describe("repair of records whose files changed by hand", () => {
  it("keeps the record of an emptied file", () => {
    const path = tree.write(tree.tree(`${day()}/a.jsonl`), "");
    const kept = record("ses_a", "a.jsonl");
    recorded([kept]);
    const converter = tree.converter();
    converter.run();
    expect(converter.counts.get("problems")).toBeGreaterThan(0);
    expect(tree.lines).toContain(`problem: ${path} has no session header with an id`);
    expect(records()).toEqual([kept]);
  });

  it("keeps the record of a file named for it with another id", () => {
    tree.write(tree.tree(`${day()}/a.jsonl`), session("ses_new"));
    const kept = record("ses_a", "a.jsonl");
    recorded([kept]);
    const converter = tree.converter();
    converter.run();
    expect(converter.counts.get("problems")).toBe(0);
    expect(records()).toContainEqual(kept);
  });

  // pi always writes cwd into the header.
  it("keeps the record of a hidden file without a cwd named for it", () => {
    tree.write(tree.tree(`${day()}/a.jsonl`), session("ses_a"));
    const bare = { type: "session", id: "ses_h", timestamp: STAMP };
    tree.write(tree.tree(`${day()}/.hidden.jsonl`), `${JSON.stringify(bare)}\n`);
    const hidden = record("ses_h", ".hidden.jsonl", {
      originalPath: "/elsewhere/.hidden.jsonl",
    });
    recorded([record("ses_a", "a.jsonl"), hidden]);
    const converter = tree.converter();
    converter.run();
    expect(converter.counts.get("problems")).toBe(0);
    expect(records()).toContainEqual(hidden);
  });

  it("keeps the record of a readable hidden file with another id", () => {
    const hidden = tree.write(tree.tree(`${day()}/.a.jsonl`), session("ses_new"));
    const kept = record("ses_a", "a.jsonl");
    recorded([kept]);
    const converter = tree.converter();
    converter.run();
    expect(converter.counts.get("problems")).toBe(0);
    expect(tree.lines.join("\n")).toContain(`added a record of ${hidden}`);
    expect(records()).toContainEqual(kept);
  });
});

// The script keeps these times too, and with --fix-mtime only differs in the atime it
// sets. Golden compares no atimes, so this test pins them.
it("keeps the access times of moved files with a new header", () => {
  registerOther();
  const stamped = ["a", "b"].map((name, index) => {
    const info = { type: "session_info", timestamp: STAMP, name: `Name of ${name}` };
    const text = session(`ses_${name}`, {}, info);
    const path = tree.write(tree.tree(`${OTHER}/stash/${name}.jsonl`), text);
    // One access before and one after the modification, as a read on relatime leaves.
    const atime = LATEST_SECONDS + (index === 0 ? -1_000_000 : 1_000_000);
    utimesSync(path, atime, LATEST_SECONDS);
    return { name, atime };
  });
  recorded([record("ses_a", "a.jsonl"), record("ses_b", "b.jsonl")]);
  tree.converter().run();
  const said = tree.lines.join("\n");
  expect(said).toContain("rewrote the header");
  expect(said).toContain("took the name");
  for (const { name, atime } of stamped) {
    const path = tree.tree(`${day(OTHER)}/${name}.jsonl`);
    const status = statSync(path);
    const times = [status.atimeMs, status.mtimeMs];
    expect(times).toEqual([atime * 1000, LATEST_SECONDS * 1000]);
    expect(header(path)["cwd"]).toBe("/work/q");
  }
});

it("finishes on the next run a repair whose second move failed", async () => {
  registerOther();
  const ids = ["a", "b"];
  for (const id of ids) {
    tree.write(tree.tree(`${OTHER}/stash/${id}.jsonl`), session(`ses_${id}`));
  }
  recorded(ids.map((id) => record(`ses_${id}`, `${id}.jsonl`)));
  const moves: string[] = [];
  // A header rewrite links its complete temporary copy too: only the moves count.
  const failing: Linker = {
    link: (source, target) => {
      if (!source.endsWith(".copying")) {
        moves.push(source);
        if (moves.length > 1) {
          throw Object.assign(new Error("EIO: i/o error, link"), { code: "EIO" });
        }
      }
      linkSync(source, target);
    },
  };
  const spy = vi.spyOn(Converter.prototype, "run");
  spy.mockImplementationOnce(function (this: Converter) {
    Object.defineProperty(this, "linker", { value: failing });
    spy.mockRestore();
    this.run();
  });
  const failed = await runMain();
  expect(failed.code).toBe(2);
  expect(failed.stdout).toContain("error: ");
  expect(moves).toHaveLength(2);
  const moved = `ses_${basename(moves[0] ?? "", ".jsonl")}`;
  const left = ids.map((id) => `ses_${id}`).filter((id) => id !== moved);
  expect(records(OTHER).map((item) => item["sessionId"])).toEqual([moved]);
  expect(records().map((item) => item["sessionId"])).toEqual(left);
  expect((await runMain()).code).toBe(0);
  for (const id of ids) {
    expect(header(tree.tree(`${day(OTHER)}/${id}.jsonl`))["cwd"]).toBe("/work/q");
  }
  expect(records(OTHER)).toHaveLength(2);
  expect(records()).toEqual([]);
  expect(treeFiles((name) => name.startsWith("."))).toEqual([]);
  expect(await runMain()).toEqual({ code: 0, stdout: "nothing to do\n" });
});

describe("repair with a summary write that fails", () => {
  function storedRecord(): Fields {
    tree.write(tree.tree(`${day()}/a.jsonl`), session("ses_a"));
    const stored = record("ses_a", "a.jsonl", STORED);
    recorded([stored]);
    return stored;
  }

  function moveDayToOther(): void {
    registerOther();
    mkdirSync(tree.tree(`${OTHER}/2025/10`), { recursive: true });
    renameSync(tree.tree(day()), tree.tree(day(OTHER)));
  }

  // The summaries that gain records are written first: the first write is of target,
  // and every write of target fails as on a full disk, so a repeated write cannot hide
  // the failure.
  async function failingOn(target: string): Promise<void> {
    const write: unknown = Reflect.get(Summaries.prototype, "write");
    if (typeof write !== "function") throw new Error("Summaries has no write");
    const spy = vi.spyOn(Summaries.prototype, "write").mockImplementation(function (
      this: Summaries,
      path,
      entries,
    ) {
      if (path !== target) {
        Reflect.apply(write, this, [path, entries]);
        return;
      }
      const message = `ENOSPC: no space left on device, open '${path}'`;
      throw Object.assign(new Error(message), { code: "ENOSPC", path });
    });
    const failed = await runMain();
    expect(spy.mock.calls[0]?.[0]).toBe(target);
    expect(failed.code).toBe(2);
    expect(failed.stdout).toContain("error: ");
    expect(allRecords().map((item) => item["sessionId"])).toEqual(["ses_a"]);
    spy.mockRestore();
  }

  it("keeps a record moved between projects", async () => {
    const stored = storedRecord();
    moveDayToOther();
    await failingOn(summaryOf(OTHER));
    expect((await runMain()).code).toBe(0);
    expect(records()).toEqual([]);
    expect(records(OTHER)).toEqual([
      { ...stored, cwd: "/work/q", originalPath: origin("a.jsonl", OTHER) },
    ]);
    expect(await runMain()).toEqual({ code: 0, stdout: "nothing to do\n" });
  });

  it("keeps a record moved between months", async () => {
    const stored = storedRecord();
    mkdirSync(tree.tree(`${PROJECT}/2001`), { recursive: true });
    renameSync(tree.tree(`${PROJECT}/2025/10`), tree.tree(`${PROJECT}/2001/01`));
    await failingOn(summaryOf());
    expect((await runMain()).code).toBe(0);
    expect(records()).toEqual([stored]);
    expect(treeFiles((name) => name === "summary.json")).toEqual([summaryOf()]);
    expect(await runMain()).toEqual({ code: 0, stdout: "nothing to do\n" });
  });

  it("names every summary with --dry-run", async () => {
    storedRecord();
    moveDayToOther();
    const snapshot = () =>
      treeFiles(() => true).map((path) => {
        const status = statSync(path);
        if (!status.isFile()) return { path };
        return { path, text: readFileSync(path, "utf8"), mtimeMs: status.mtimeMs };
      });
    const before = snapshot();
    const result = await runMain("--dry-run");
    expect(snapshot()).toEqual(before);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(`would write ${summaryOf(OTHER)}`);
    expect(result.stdout).toContain(`would remove ${summaryOf()}`);
  });
});
