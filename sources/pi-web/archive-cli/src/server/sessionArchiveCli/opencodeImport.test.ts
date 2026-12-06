import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArchiveTree, brokenReader, type RunSetup } from "./archiveTree.testSupport.js";
import type { Converter } from "./converter.js";
import { TreeSlot } from "./entries.js";
import { NODE_READER, type Reader, timesOf } from "./fileTimes.js";
import { Interrupted } from "./interrupt.js";
import { objectOf } from "./json.js";
import { messageRow, partRow, writeDatabase } from "./opencodeDb.testSupport.js";
import { importOpencode } from "./opencodeImport.js";
import {
  assistantData,
  NEW_YEAR_MS,
  sessionRow,
  stepPart,
  textPart,
  toolPart,
  userData,
} from "./opencodeRows.testSupport.js";
import { OpencodeSession } from "./opencodeValues.js";
import type { NamingOptions } from "./options.js";
import { restoredRows } from "./restored.testSupport.js";

const copyingModes = vi.hoisted(() => new Map<string, number | undefined>());

vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs")>();
  const openSync: typeof original.openSync = (path, flags, mode) => {
    if (typeof path === "string" && path.endsWith(".copying") && flags === "wx") {
      copyingModes.set(path, typeof mode === "number" ? mode : undefined);
    }
    return original.openSync(path, flags, mode);
  };
  return { ...original, openSync };
});

type Data = Readonly<Record<string, unknown>>;
type Rows = Record<"session" | "message" | "part", Data[]>;

const CWD = "/work/p";
// 2025-10-09T08:53:20.000Z
const CREATED = 1_760_000_000_000;
const DAY_MS = 86_400_000;
const ROOT = process.getuid?.() === 0;
const DEFAULT_TITLE = "New session - 2025-10-09T08:53:20.000Z";
const MORE_MS = CREATED + 50;
const SECOND_NS = 1_000_000_000n;
// Whole seconds an hour after the sessions start, so the times set compare exactly.
const MTIME = Math.floor(CREATED / 1000) + 3600;

let current: ArchiveTree | undefined;
let databases = 0;

afterEach(() => {
  current?.remove();
  current = undefined;
});

function tree(): ArchiveTree {
  current ??= new ArchiveTree();
  return current;
}

interface SessionSpec {
  readonly created?: number;
  readonly parent?: string;
  readonly directory?: string;
  readonly title?: string;
  // The user messages, each with an answer, as OpencodeDb.exchange of the Python tests.
  readonly exchanges?: number;
}

function newRows(): Rows {
  return { session: [], message: [], part: [] };
}

function add(rows: Rows, sessionId: string, spec: SessionSpec = {}): OpencodeSession {
  const created = spec.created ?? CREATED;
  const row = sessionRow(sessionId, created, {
    parent_id: spec.parent ?? null,
    directory: spec.directory ?? CWD,
    title: spec.title ?? "A real title",
  });
  rows.session.push(row);
  for (let index = 0; index < (spec.exchanges ?? 1); index += 1) {
    const moment = created + 10 + index * 2;
    const replies = [
      ["u", moment, userData(), "hi"],
      ["a", moment + 1, assistantData(), "hello"],
    ] as const;
    for (const [suffix, at, data, words] of replies) {
      const messageId = `${sessionId}-${String(index)}${suffix}`;
      rows.message.push(messageRow(messageId, sessionId, at, data));
      rows.part.push(partRow(`prt_${messageId}`, messageId, sessionId, textPart(words)));
    }
  }
  return OpencodeSession.of(row);
}

// A converter of --opencode over a new database with the rows: a later run sees the
// rows opencode has added since.
function importer(rows: Rows, setup: RunSetup = {}): Converter {
  databases += 1;
  const database = tree().outside(`opencode-${String(databases)}.db`);
  writeDatabase(database, rows);
  return tree().converter({ ...setup, mode: "opencode", opencode: database });
}

function slotOf(session: OpencodeSession, cwd = CWD): TreeSlot {
  return TreeSlot.at(tree().tree(""), cwd, session.created);
}

function targetOf(session: OpencodeSession, cwd = CWD): string {
  return join(slotOf(session, cwd).dayDir, session.fileName);
}

// The file of a session in the default session dir of pi for its cwd.
function originOf(session: OpencodeSession, cwd = CWD): string {
  const name = `--${cwd.slice(1).replaceAll("/", "-")}--`;
  return join(tree().agentDir, "sessions", name, session.fileName);
}

function entriesOf(path: string): Record<string, unknown>[] {
  const text = readFileSync(path, "utf8").trimEnd();
  return text.split("\n").map((line) => objectOf(JSON.parse(line)));
}

function summaryOf(session: OpencodeSession): Record<string, unknown>[] {
  const data = objectOf(JSON.parse(readFileSync(slotOf(session).summary, "utf8")));
  const sessions = data["sessions"];
  return Array.isArray(sessions) ? sessions.map(objectOf) : [];
}

function said(prefix: string): string[] {
  return tree().lines.filter((line) => line.startsWith(prefix));
}

function unregistered(cwd: string, count: number): string {
  const sessions = `${String(count)} archived sessions`;
  return `warning: ${cwd} is not a pi-web project, add it to see its ${sessions}`;
}

// A user message opencode has added to the session since its import, with no answer.
function ask(rows: Rows, sessionId: string, moment: number, words: string): void {
  const messageId = `${sessionId}-${String(moment)}u`;
  rows.message.push(messageRow(messageId, sessionId, moment, userData()));
  rows.part.push(partRow(`prt_${messageId}`, messageId, sessionId, textPart(words)));
}

function indexRecords(): Record<string, unknown>[] {
  const data = objectOf(JSON.parse(readFileSync(tree().indexPath, "utf8")));
  const sessions = data["sessions"];
  return Array.isArray(sessions) ? sessions.map(objectOf) : [];
}

// BrokenFile(header=True) of the Python tests: each opening of the file reads its header
// line, the next read fails.
function brokenAfterHeader(path: string): Reader {
  const bytes = readFileSync(path);
  const header = bytes.subarray(0, bytes.indexOf(0x0a) + 1);
  const reads = new Map<number, number>();
  return {
    open: (file) => {
      const descriptor = NODE_READER.open(file);
      if (file === path) reads.set(descriptor, 0);
      return descriptor;
    },
    read: (descriptor, buffer) => {
      const count = reads.get(descriptor);
      if (count === undefined) return NODE_READER.read(descriptor, buffer);
      reads.set(descriptor, count + 1);
      if (count === 0) return header.copy(buffer);
      const message = `EIO: i/o error, read '${path}'`;
      throw Object.assign(new Error(message), { errno: -5, code: "EIO", path });
    },
    close: (descriptor) => {
      reads.delete(descriptor);
      NODE_READER.close(descriptor);
    },
  };
}

// A pi that reads the prompt and answers with a title, as the fake pi of golden does.
function fakePi(limit?: number): NamingOptions {
  const script = "#!/bin/sh\ncat > /dev/null || exit 1\nprintf '%s\\n' 'fake pi title'\n";
  const pi = tree().write(tree().outside("bin/fake-pi"), script);
  chmodSync(pi, 0o755);
  return { pi, model: undefined, limit, timeout: 60 };
}

// A repeated import over a pair of unnamed imported sessions: whether opencode has a
// new message in both, whether --reverse moved them into archived-sessions/, and
// whether the import names them or --name-limit 0 leaves them unnamed.
interface Kept {
  readonly changed: boolean;
  readonly flat?: boolean;
  readonly naming?: "named" | "unnamed";
}

interface Aged {
  readonly path: string;
  readonly atime: bigint;
}

// The pair gets the mode given and the mtime MTIME, the first file an access time
// before it and the second one after it, both with half a second, as reads on relatime
// leave them; then the import runs.
function keptTimes(kept: Kept, mode?: number): { files: Aged[]; run: Converter } {
  const rows = newRows();
  const sessions = [
    add(rows, "ses_a", { title: DEFAULT_TITLE }),
    add(rows, "ses_b", { created: CREATED + 100, title: DEFAULT_TITLE }),
  ];
  importer(rows).run();
  if (kept.flat === true) tree().converter({ mode: "reverse" }).run();
  const files = sessions.map((session, index) => {
    const path = kept.flat === true ? tree().flat(session.fileName) : targetOf(session);
    if (mode !== undefined) chmodSync(path, mode);
    const atime = MTIME + (index === 0 ? -1_000_000 : 1_000_000) + 0.5;
    utimesSync(path, atime, MTIME);
    return { path, atime: timesOf(path)[0] };
  });
  if (kept.changed) {
    for (const session of sessions) {
      ask(rows, session.sessionId, session.created + 50, "more");
    }
  }
  const named = kept.naming === "named" ? undefined : 0;
  const naming = kept.naming === undefined ? undefined : fakePi(named);
  const run = importer(rows, naming === undefined ? {} : { naming });
  run.run();
  return { files, run };
}

// The atime part of the Python tests: T:1607 names unchanged files, T:1645 and T:1648
// rewrite them unnamed and named, T:1731 and T:1736 rewrite them in the tree and in
// archived-sessions/. Golden compares no atimes, so these tests pin them.
const KEPT: readonly { label: string; kept: Kept }[] = [
  { label: "T:1607", kept: { changed: false, naming: "named" } },
  { label: "T:1645", kept: { changed: true, naming: "unnamed" } },
  { label: "T:1648", kept: { changed: true, naming: "named" } },
  { label: "T:1731", kept: { changed: true } },
  { label: "T:1736", kept: { changed: true, flat: true } },
];

describe("importOpencode", () => {
  it("writes a new session with the time of its latest entry and a usual mode", () => {
    const rows = newRows();
    const session = add(rows, "ses_a");
    const run = importer(rows);
    run.run();
    const target = targetOf(session);
    const entries = entriesOf(target);
    expect(entries[0]).toMatchObject({ type: "session", id: "ses_a", cwd: CWD });
    const stamps = entries.map((entry) => entry["timestamp"]);
    const times = stamps.filter((stamp) => typeof stamp === "string").map(Date.parse);
    expect(Math.round(statSync(target).mtimeMs)).toBe(Math.max(...times));
    // The mode a new file gets under the umask of the test, as Python creates it.
    const probe = tree().write(tree().outside("probe"), "");
    expect(statSync(target).mode & 0o777).toBe(statSync(probe).mode & 0o777);
    expect(readdirSync(dirname(target))).toEqual([session.fileName]);
    const record = { sessionId: "ses_a", cwd: CWD, originalPath: originOf(session) };
    expect(summaryOf(session)).toEqual([expect.objectContaining(record)]);
    expect(run.counts.items()).toEqual(["imported: 1", "warnings: 1"]);
    expect(said("warning: ")).toEqual([unregistered(CWD, 1)]);
  });

  it("warns for each cwd without a project in the order of code points", () => {
    const rows = newRows();
    add(rows, "ses_a", { directory: "/work/\u{10000}" });
    add(rows, "ses_b", { directory: "/work/\uE000" });
    add(rows, "ses_c", { directory: "/work/\uE000" });
    add(rows, "ses_d");
    const projects = { projects: [{ path: CWD }] };
    tree().write(join(tree().dataDir, "projects.json"), JSON.stringify(projects));
    importer(rows).run();
    expect(said("warning: ")).toEqual([
      unregistered("/work/\uE000", 2),
      unregistered("/work/\u{10000}", 1),
    ]);
  });

  it.each(["", "/"])("leaves a session with the directory %j", (directory) => {
    const rows = newRows();
    add(rows, "ses_a", { directory });
    const run = importer(rows);
    run.run();
    const message = "opencode session ses_a has no directory other than /";
    expect(said("problem: ")).toEqual([`problem: ${message}`]);
    expect(existsSync(tree().tree(""))).toBe(false);
  });

  it("counts a restored parent present and links its child to it (T:924)", () => {
    const rows = newRows();
    const parent = add(rows, "ses_p");
    const child = add(rows, "ses_c", { parent: "ses_p", created: CREATED + 100 });
    const recorded = tree().outside("sessions-a/parent.jsonl");
    tree().write(recorded, ArchiveTree.session("ses_p"));
    tree().write(slotOf(parent).summary, ArchiveTree.summary({ ses_p: recorded }));
    const run = importer(rows);
    run.run();
    expect(run.counts.get("present")).toBe(1);
    expect(run.counts.get("imported")).toBe(1);
    expect(existsSync(targetOf(parent))).toBe(false);
    expect(entriesOf(targetOf(child))[0]).toMatchObject({ parentSession: recorded });
    expect(said("warning: ")).toEqual([unregistered(CWD, 2)]);
  });

  it("leaves a target of another session and imports the child unlinked (T:587)", () => {
    const rows = newRows();
    const parent = add(rows, "ses_p");
    const child = add(rows, "ses_c", { parent: "ses_p", created: CREATED + 100 });
    const taken = tree().write(targetOf(parent), ArchiveTree.session("ses_other"));
    const run = importer(rows);
    run.run();
    const message = `${taken} exists but is not a file of session ses_p`;
    expect(said("problem: ")).toEqual([`problem: ${message}`]);
    expect(readFileSync(taken, "utf8")).toBe(ArchiveTree.session("ses_other"));
    expect(entriesOf(targetOf(child))[0]).not.toHaveProperty("parentSession");
    expect(run.counts.get("imported")).toBe(1);
  });

  it("leaves a session an unreadable file may hold and imports the others", () => {
    const rows = newRows();
    const first = add(rows, "ses_a");
    const second = add(rows, "ses_b", { created: CREATED + 100 });
    const broken = tree().write(targetOf(first), ArchiveTree.session("ses_a"));
    const run = importer(rows, { reader: brokenReader(broken) });
    run.run();
    const blocked = `session ses_a may be in ${broken}, which cannot be read, left as is`;
    expect(said("problem: ")).toContain(`problem: ${blocked}`);
    expect(run.counts.get("problems")).toBe(2);
    expect(readFileSync(broken, "utf8")).toBe(ArchiveTree.session("ses_a"));
    expect(existsSync(targetOf(second))).toBe(true);
  });

  // T:1912-T:1927: the file was moved into a stash of its project, maybe under a hidden
  // name and without its record; only its name tells its session.
  it.each([
    { hidden: false, record: true },
    { hidden: false, record: false },
    { hidden: true, record: true },
    { hidden: true, record: false },
  ])("leaves a session an unreadable stash file may hold, %o", (stash) => {
    const rows = newRows();
    const first = add(rows, "ses_a");
    const second = add(rows, "ses_b", { created: CREATED + 100 });
    const name = stash.hidden ? `.${first.fileName}` : first.fileName;
    const stashed = tree().tree(`work-p--/stash/${name}`);
    const moved = tree().write(stashed, ArchiveTree.session("ses_a"));
    if (stash.record) {
      const records = { ses_a: originOf(first) };
      tree().write(slotOf(first).summary, ArchiveTree.summary(records));
    }
    const run = importer(rows, { reader: brokenReader(moved) });
    run.run();
    expect(said(`problem: cannot read ${moved}: `)).toHaveLength(1);
    expect(said("problem: ").filter((line) => line.includes("ses_a"))).not.toEqual([]);
    expect(readFileSync(moved, "utf8")).toBe(ArchiveTree.session("ses_a"));
    expect(existsSync(targetOf(first))).toBe(false);
    expect(existsSync(targetOf(second))).toBe(true);
    expect(run.counts.get("imported")).toBe(1);
  });

  it("imports a session next to an unreadable file of an unknown name (T:1929)", () => {
    const rows = newRows();
    const session = add(rows, "ses_b");
    const unknown = tree().tree("work-p--/unknown.jsonl");
    const other = tree().write(unknown, ArchiveTree.session("ses_x"));
    const run = importer(rows, { reader: brokenReader(other) });
    run.run();
    expect(said(`problem: cannot read ${other}: `)).toHaveLength(1);
    expect(existsSync(targetOf(session))).toBe(true);
    expect(run.counts.get("imported")).toBe(1);
  });

  it("reports a restored file it cannot read and goes on", () => {
    const rows = newRows();
    const first = add(rows, "ses_a");
    const second = add(rows, "ses_b", { created: CREATED + 100 });
    tree().write(originOf(first), ArchiveTree.session("ses_a"));
    const run = importer(rows, { reader: brokenReader(originOf(first)) });
    run.run();
    const left = `problem: cannot read ${originOf(first)}: `;
    const problems = said("problem: ");
    expect(problems).toHaveLength(1);
    expect(problems[0]?.startsWith(left)).toBe(true);
    expect(problems[0]?.endsWith(", session ses_a left as is")).toBe(true);
    expect(existsSync(targetOf(first))).toBe(false);
    expect(existsSync(targetOf(second))).toBe(true);
  });

  describe.each([false, true])("with dryRun %s", (dryRun) => {
    it("updates a changed session in the tree and keeps an unchanged one", () => {
      const rows = newRows();
      const changed = add(rows, "ses_a");
      const kept = add(rows, "ses_b", { created: CREATED + 100 });
      importer(rows).run();
      const text = readFileSync(targetOf(changed), "utf8");
      const keptMtime = statSync(targetOf(kept)).mtimeMs;
      ask(rows, "ses_a", MORE_MS, "more");
      const run = importer(rows, { dryRun });
      const before = tree().snapshot();
      run.run();
      expect(run.counts.get("updated")).toBe(1);
      expect(run.counts.get("present")).toBe(1);
      expect(said(dryRun ? "would update " : "updated ")).toEqual([
        `${dryRun ? "would update" : "updated"} ${targetOf(changed)}`,
      ]);
      expect(statSync(targetOf(kept)).mtimeMs).toBe(keptMtime);
      if (dryRun) {
        expect(tree().snapshot()).toEqual(before);
        expect(readFileSync(targetOf(changed), "utf8")).toBe(text);
        return;
      }
      const messages = entriesOf(targetOf(changed)).filter(
        (entry) => entry["type"] === "message",
      );
      expect(messages).toHaveLength(3);
      const record = summaryOf(changed).find((item) => item["sessionId"] === "ses_a");
      expect(record).toMatchObject({ messageCount: 3, originalPath: originOf(changed) });
    });

    it("updates a session in the flat archive and its record", () => {
      const rows = newRows();
      const session = add(rows, "ses_a");
      importer(rows).run();
      tree().converter({ mode: "reverse" }).run();
      const flat = tree().flat(session.fileName);
      ask(rows, "ses_a", MORE_MS, "more");
      tree().lines.length = 0;
      const run = importer(rows, { dryRun });
      const before = tree().snapshot();
      run.run();
      const record = `the record of ${session.fileName} in archived-sessions.json`;
      expect(said(dryRun ? "would update " : "updated ")).toEqual(
        dryRun
          ? [`would update ${flat}`, `would update ${record}`]
          : [`updated ${flat}`, `updated ${record}`],
      );
      expect(run.counts.get("updated")).toBe(1);
      expect(existsSync(targetOf(session))).toBe(false);
      if (dryRun) {
        expect(tree().snapshot()).toEqual(before);
        return;
      }
      const [entry] = indexRecords();
      expect(entry).toMatchObject({ sessionId: "ses_a", messageCount: 3 });
      // pop() and a new key of Python put the name last.
      expect(Object.keys(entry ?? {}).at(-1)).toBe("name");
    });
  });

  it("updates a renamed flat file its record names (T:2585)", () => {
    // Only a manual rename gives this input, so it is no golden case.
    const rows = newRows();
    const session = add(rows, "ses_a");
    importer(rows).run();
    tree().converter({ mode: "reverse" }).run();
    const renamed = tree().flat("renamed.jsonl");
    const text = readFileSync(tree().flat(session.fileName));
    tree().write(renamed, text);
    rmSync(tree().flat(session.fileName));
    const records = indexRecords().map((item) => ({ ...item, archivePath: renamed }));
    tree().index(records);
    ask(rows, "ses_a", MORE_MS, "more");
    const run = importer(rows);
    run.run();
    expect(said("updated ")[0]).toBe(`updated ${renamed}`);
    const messages = entriesOf(renamed).filter((entry) => entry["type"] === "message");
    expect(messages).toHaveLength(3);
    expect(indexRecords()[0]).toMatchObject({ messageCount: 3, archivePath: renamed });
    expect(existsSync(targetOf(session))).toBe(false);
  });

  it("finds a flat file by its name when its record names another file (T:2603)", () => {
    // Only a manual change of the index gives this input, so it is no golden case.
    const rows = newRows();
    const session = add(rows, "ses_a");
    importer(rows).run();
    tree().converter({ mode: "reverse" }).run();
    const other = tree().write(tree().flat("other.jsonl"), ArchiveTree.session("ses_o"));
    const records = indexRecords().map((item) => ({ ...item, archivePath: other }));
    tree().index(records);
    ask(rows, "ses_a", MORE_MS, "more");
    const run = importer(rows);
    run.run();
    expect(said("updated ")[0]).toBe(`updated ${tree().flat(session.fileName)}`);
    expect(readFileSync(other, "utf8")).toBe(ArchiveTree.session("ses_o"));
    const messages = entriesOf(tree().flat(session.fileName)).filter(
      (entry) => entry["type"] === "message",
    );
    expect(messages).toHaveLength(3);
    expect(run.counts.get("updated")).toBe(1);
  });

  it("goes on past a file that fails after its header (T:1880)", () => {
    const rows = newRows();
    const broken = add(rows, "ses_a");
    const updated = add(rows, "ses_b", { created: CREATED + 100 });
    importer(rows).run();
    const fresh = add(rows, "ses_c", { created: CREATED + 200 });
    ask(rows, "ses_a", MORE_MS, "more");
    ask(rows, "ses_b", MORE_MS + 100, "more");
    const text = readFileSync(targetOf(broken), "utf8");
    const reader = brokenAfterHeader(targetOf(broken));
    tree().lines.length = 0;
    const run = importer(rows, { reader });
    run.run();
    const problems = said("problem: ");
    expect(problems).toHaveLength(1);
    expect(problems[0]?.startsWith(`problem: cannot read ${targetOf(broken)}: `)).toBe(
      true,
    );
    expect(problems[0]?.endsWith(", session ses_a left as is")).toBe(true);
    expect(readFileSync(targetOf(broken), "utf8")).toBe(text);
    expect(said("updated ")).toEqual([`updated ${targetOf(updated)}`]);
    const messages = entriesOf(targetOf(updated)).filter(
      (entry) => entry["type"] === "message",
    );
    expect(messages).toHaveLength(3);
    expect(existsSync(targetOf(fresh))).toBe(true);
    expect(run.counts.get("updated")).toBe(1);
    expect(run.counts.get("imported")).toBe(1);
  });

  it("leaves a session continued in pi by a user message without an answer", () => {
    // An agreed deviation from Python (step 076), which overwrites the file and loses
    // the message: pi gives its entries random ids, the import ids of its chain.
    const rows = newRows();
    const session = add(rows, "ses_a");
    importer(rows).run();
    const target = targetOf(session);
    const last = entriesOf(target).at(-1) ?? {};
    const content = [{ type: "text", text: "go on" }];
    const message = { role: "user", content, timestamp: CREATED + DAY_MS };
    const line = {
      type: "message",
      id: "a1b2c3d4",
      parentId: last["id"],
      timestamp: "2025-10-10T08:53:20.000Z",
      message,
    };
    const text = `${readFileSync(target, "utf8")}${JSON.stringify(line)}\n`;
    tree().write(target, text);
    ask(rows, "ses_a", MORE_MS, "more");
    tree().lines.length = 0;
    const run = importer(rows);
    run.run();
    expect(readFileSync(target, "utf8")).toBe(text);
    const kinds = "has entries the opencode import does not write (message)";
    expect(said("warning: ")).toContain(`warning: ${target} ${kinds}, left as is`);
    expect(run.counts.get("present")).toBe(1);
    expect(run.counts.get("updated")).toBe(0);
  });

  it("writes nothing and starts no pi in a dry run", () => {
    const rows = newRows();
    const parent = add(rows, "ses_p", { title: DEFAULT_TITLE });
    add(rows, "ses_c", { parent: "ses_p", created: CREATED + 100, title: DEFAULT_TITLE });
    const naming = {
      pi: tree().outside("no-pi"),
      model: undefined,
      limit: undefined,
      timeout: 1,
    };
    const run = importer(rows, { dryRun: true, naming });
    const before = tree().snapshot();
    run.run();
    expect(tree().snapshot()).toEqual(before);
    expect(run.counts.get("imported")).toBe(2);
    expect(run.counts.get("unnamed")).toBe(2);
    expect(said("would import ")[0]).toBe(`would import ses_p -> ${targetOf(parent)}`);
  });

  it("removes its file when Ctrl+C comes during the translation", () => {
    const rows = newRows();
    const first = add(rows, "ses_a");
    const second = add(rows, "ses_b", { created: CREATED + DAY_MS, exchanges: 2 });
    const dayDir = slotOf(second).dayDir;
    // Ctrl+C once the file of the second session exists, before its first message.
    const interrupted = (): boolean =>
      existsSync(dayDir) && readdirSync(dayDir).some((name) => name.endsWith(".copying"));
    const run = importer(rows, { interrupted });
    expect(() => {
      run.run();
    }).toThrow(Interrupted);
    expect(readdirSync(dayDir)).toEqual([]);
    expect(existsSync(targetOf(first))).toBe(true);
    expect(summaryOf(first).map((record) => record["sessionId"])).toEqual(["ses_a"]);
  });

  it.each([
    ["022", 0o022],
    ["000", 0o000],
    ["0277", 0o277],
  ])(
    "writes the file of an update privately at umask %s and keeps the old mode",
    (_label, mask) => {
      const rows = newRows();
      const session = add(rows, "ses_a");
      importer(rows).run();
      const target = targetOf(session);
      chmodSync(target, 0o600);
      ask(rows, "ses_a", MORE_MS, "more");
      const modes = new Set<number>();
      const interrupted = (): boolean => {
        for (const name of readdirSync(dirname(target))) {
          if (name.endsWith(".copying")) {
            modes.add(statSync(join(dirname(target), name)).mode & 0o777);
          }
        }
        return false;
      };
      const old = process.umask(mask);
      try {
        importer(rows, { interrupted }).run();
      } finally {
        process.umask(old);
      }
      expect([...modes]).toEqual([0o600]);
      expect(statSync(target).mode & 0o777).toBe(0o600);
      expect(entriesOf(target).filter((entry) => entry["type"] === "message")).toHaveLength(
        3,
      );
    },
  );

  it("creates the file of an update with mode 0600 at umask 000", () => {
    const rows = newRows();
    const session = add(rows, "ses_a");
    importer(rows).run();
    ask(rows, "ses_a", MORE_MS, "more");
    copyingModes.clear();
    const old = process.umask(0o000);
    try {
      importer(rows).run();
    } finally {
      process.umask(old);
    }
    const dayDir = dirname(targetOf(session));
    const paths = [...copyingModes.keys()].filter((path) => dirname(path) === dayDir);
    expect(paths).toHaveLength(1);
    expect(copyingModes.get(paths[0] ?? "")).toBe(0o600);
  });

  it("gives a new file the mode of the umask while an update is private", () => {
    const rows = newRows();
    const session = add(rows, "ses_a");
    const old = process.umask(0o000);
    try {
      importer(rows).run();
    } finally {
      process.umask(old);
    }
    expect(statSync(targetOf(session)).mode & 0o777).toBe(0o666);
  });

  it("removes its file when the link fails", () => {
    const rows = newRows();
    const session = add(rows, "ses_a");
    const linker = {
      link: (): void => {
        const message = "EIO: i/o error, link";
        throw Object.assign(new Error(message), { errno: -5, code: "EIO" });
      },
    };
    const run = importer(rows, { linker });
    expect(() => {
      run.run();
    }).toThrow("EIO");
    expect(readdirSync(slotOf(session).dayDir)).toEqual([]);
  });

  it("leaves the share and cookies of a real database out of the file (T:1522)", () => {
    const link = "https://share.example/s/abc123";
    const secret = "share-secret-1f2e3d";
    const row = sessionRow("ses_a", CREATED, { directory: CWD, share_url: link });
    const times = { time_created: CREATED, time_updated: CREATED };
    const share = { session_id: "ses_a", id: "abc123", secret, url: link, ...times };
    const headers = { "Set-Cookie": "_cfuvid=1", "request-id": "req_1" };
    const data = { message: "bad gateway", isRetryable: false, responseHeaders: headers };
    const reply = assistantData({ error: { name: "APIError", data } });
    const message = messageRow("ses_a-a", "ses_a", CREATED + 11, reply);
    const step = partRow("prt_ses_a-a", "ses_a-a", "ses_a", stepPart(1, 1, 0));
    const database = tree().outside("opencode.db");
    const tables = { session: [row], session_share: [share], message: [message] };
    writeDatabase(database, { ...tables, part: [step] });
    tree().converter({ mode: "opencode", opencode: database }).run();
    const text = readFileSync(targetOf(OpencodeSession.of(row)), "utf8");
    for (const hidden of [secret, link, "_cfuvid", "set-cookie"]) {
      expect(text.toLowerCase()).not.toContain(hidden);
    }
    expect(text).toContain("req_1");
  });

  it("rebuilds tool parts from the file (T:1189, T:1362, T:2707)", () => {
    const row = sessionRow("ses_a", CREATED, { directory: CWD });
    const patchText = [
      "*** Begin Patch",
      "*** Update File: a.py",
      "@@",
      "-x",
      "+y",
      "*** Add File: b.md",
      "+new",
      "*** End Patch",
      "",
    ].join("\n");
    const diffOf = (name: string, hunks: string): string => {
      const path = `${CWD}/${name}`;
      return `Index: ${path}\n${"=".repeat(67)}\n--- ${path}\n+++ ${path}\n${hunks}`;
    };
    const updated = { filePath: `${CWD}/a.py`, relativePath: "a.py", type: "update" };
    const created = { filePath: `${CWD}/b.md`, relativePath: "b.md", type: "add" };
    const counts = { additions: 1, deletions: 1 };
    const added = { additions: 1, deletions: 0 };
    const head = "Success. Updated the following files:\nM a.py\nA b.md";
    const lsp = [
      "",
      "",
      "LSP errors detected in b.md, please fix:",
      `<diagnostics file="${CWD}/b.md">`,
      "ERROR [1:1] bad",
      "</diagnostics>",
    ].join("\n");
    const first = diffOf("a.py", "@@ -1,1 +1,1 @@\n-x\n+y\n");
    const second = diffOf("b.md", "@@ -0,0 +1,1 @@\n+new\n");
    const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } };
    const errors = { [`${CWD}/b.md`]: [{ range, message: "bad", severity: 1 }] };
    // The metadata apply_patch of opencode writes: both diffs joined and the LSP errors.
    const metadataOf = (files: readonly Data[], diagnostics: Data = {}): Data => ({
      diff: `${first}\n${second}\n`,
      files,
      diagnostics,
      truncated: false,
    });
    // A key grep of opencode does not declare stays in the input of the model.
    const given = { pattern: "TODO", include: "*.py", glob: "*.md" };
    const grep = toolPart("grep", given, "No files found", {
      metadata: { matches: 0, truncated: false },
      title: "TODO",
    });
    // apply_patch of opencode takes its whole output as the title.
    const texts = toolPart("apply_patch", { patchText }, head + lsp, {
      metadata: metadataOf(
        [
          { ...updated, diff: first, before: "x\n", after: "y\n", ...counts },
          { ...created, diff: second, before: "", after: "new\n", ...added },
        ],
        errors,
      ),
      title: head + lsp,
    });
    const patches = toolPart("apply_patch", { patchText }, head, {
      metadata: metadataOf([
        { ...updated, patch: first, ...counts },
        { ...created, patch: second, ...added },
      ]),
      title: head,
    });
    const parts: [string, string, Data][] = [
      ["prt_1", "ses_a-u", textPart("go")],
      ["prt_2", "ses_a-a", { ...grep, callID: "call_grep_1" }],
      ["prt_3", "ses_a-a", { ...texts, callID: "call_patch_1" }],
      ["prt_4", "ses_a-a", { ...patches, callID: "call_patch_2" }],
      ["prt_5", "ses_a-a", stepPart(1, 1, 0)],
    ];
    const reply = assistantData({ finish: "tool-calls" });
    const messages = [
      messageRow("ses_a-u", "ses_a", CREATED + 10, userData()),
      messageRow("ses_a-a", "ses_a", CREATED + 11, reply),
    ];
    const times = (index: number): Data => ({
      time_created: NEW_YEAR_MS + index,
      time_updated: NEW_YEAR_MS + index + 100,
    });
    const part = parts.map(([id, message, data], index) => ({
      ...partRow(id, message, "ses_a", data),
      ...times(index),
    }));
    const database = tree().outside("opencode.db");
    writeDatabase(database, { session: [row], message: messages, part });
    tree().converter({ mode: "opencode", opencode: database }).run();
    const rebuilt = restoredRows(entriesOf(targetOf(OpencodeSession.of(row))));
    expect(rebuilt.parts).toStrictEqual(
      parts.map(([id, message, data], index) => ({
        id,
        message_id: message,
        session_id: "ses_a",
        ...times(index),
        data,
      })),
    );
  });

  it.each(KEPT)("keeps the access times of the files ($label)", ({ kept }) => {
    const { files, run } = keptTimes(kept);
    // Times first: a read moves the access time on relatime file systems.
    const times = files.map((file) => timesOf(file.path));
    // Python sets the times exactly; utimes() of Node misses them by under 1 µs.
    files.forEach((file, index) => {
      const lost = (times[index]?.[0] ?? 0n) - file.atime;
      expect(lost).toBeGreaterThan(-1000n);
      expect(lost).toBeLessThan(1000n);
    });
    if (!kept.changed) {
      const mtimes = files.map(() => BigInt(MTIME) * SECOND_NS);
      expect(times.map(([, mtime]) => mtime)).toEqual(mtimes);
    }
    expect(run.counts.get(kept.changed ? "updated" : "present")).toBe(2);
    for (const file of files) {
      const entries = entriesOf(file.path);
      const messages = entries.filter((entry) => entry["type"] === "message");
      expect(messages).toHaveLength(kept.changed ? 3 : 2);
      const named = entries.some((entry) => entry["type"] === "session_info");
      expect(named).toBe(kept.naming === "named");
    }
  });

  it.skipIf(ROOT)("rewrites read-only files with their mode and times (T:1651)", () => {
    const { files, run } = keptTimes({ changed: true, naming: "named" }, 0o444);
    // Times first: a read moves the access time on relatime file systems.
    const times = files.map((file) => timesOf(file.path));
    // Python sets the times exactly; utimes() of Node misses them by under 1 µs.
    files.forEach((file, index) => {
      const lost = (times[index]?.[0] ?? 0n) - file.atime;
      expect(lost).toBeGreaterThan(-1000n);
      expect(lost).toBeLessThan(1000n);
    });
    expect(run.counts.get("updated")).toBe(2);
    for (const file of files) {
      expect(statSync(file.path).mode & 0o777).toBe(0o444);
      const entries = entriesOf(file.path);
      expect(entries.some((entry) => entry["type"] === "session_info")).toBe(false);
      const messages = entries.filter((entry) => entry["type"] === "message");
      expect(messages).toHaveLength(3);
    }
    const readOnly = said("warning: ").filter((line) => line.includes("read-only"));
    expect(readOnly).toHaveLength(2);
  });

  it("updates a file without a record in a stash where it lies (T:1834)", () => {
    const rows = newRows();
    const session = add(rows, "ses_a");
    importer(rows).run();
    rmSync(slotOf(session).summary);
    const stashed = tree().tree(`work-p--/stash/${session.fileName}`);
    tree().write(stashed, readFileSync(targetOf(session)));
    rmSync(targetOf(session));
    ask(rows, "ses_a", MORE_MS, "more");
    tree().lines.length = 0;
    const run = importer(rows);
    run.run();
    const homeless = `${stashed} has no summary record, run --repair to add one`;
    expect(said("warning: ")).toContain(`warning: ${homeless}`);
    expect(run.counts.get("updated")).toBe(1);
    const messages = entriesOf(stashed).filter((entry) => entry["type"] === "message");
    expect(messages).toHaveLength(3);
    expect(existsSync(targetOf(session))).toBe(false);
    expect(existsSync(slotOf(session).summary)).toBe(false);
  });

  it("finishes on the next run an update whose index write failed (T:1852)", () => {
    const rows = newRows();
    const session = add(rows, "ses_a");
    importer(rows).run();
    tree().converter({ mode: "reverse" }).run();
    const flat = tree().flat(session.fileName);
    // As in T:1852 the record of the file lacks the name and has the old count.
    const unnamed = indexRecords().map((record) => ({
      ...Object.fromEntries(Object.entries(record).filter(([key]) => key !== "name")),
      messageCount: 2,
    }));
    tree().index(unnamed);
    expect(indexRecords()[0]).not.toHaveProperty("name");
    const index = readFileSync(tree().indexPath, "utf8");
    ask(rows, "ses_a", MORE_MS, "more");
    const failing = (): void => {
      const message = "ENOSPC: no space left on device, write";
      throw Object.assign(new Error(message), { errno: -28, code: "ENOSPC" });
    };
    const run = importer(rows);
    expect(() => {
      importOpencode(run, failing);
    }).toThrow("ENOSPC");
    // The file is written before its record, as in Python.
    const messages = entriesOf(flat).filter((entry) => entry["type"] === "message");
    expect(messages).toHaveLength(3);
    expect(readFileSync(tree().indexPath, "utf8")).toBe(index);
    const next = importer(rows);
    next.run();
    expect(next.counts.get("present")).toBe(1);
    expect(indexRecords()[0]).toMatchObject({ messageCount: 3, name: "A real title" });
    tree().lines.length = 0;
    const last = importer(rows);
    const before = tree().snapshot();
    const written = statSync(tree().indexPath, { bigint: true }).mtimeNs;
    last.run();
    expect(last.counts.get("present")).toBe(1);
    expect(said("updated ")).toEqual([]);
    expect(tree().snapshot()).toEqual(before);
    expect(statSync(tree().indexPath, { bigint: true }).mtimeNs).toBe(written);
  });

  it.skipIf(ROOT)("stops on an archive tree it cannot list", () => {
    const rows = newRows();
    add(rows, "ses_a");
    const root = tree().tree("");
    mkdirSync(root, { recursive: true });
    const run = importer(rows);
    chmodSync(root, 0o000);
    try {
      expect(() => {
        run.run();
      }).toThrow(`cannot list ${root}: `);
    } finally {
      chmodSync(root, 0o755);
    }
    expect(readdirSync(root)).toEqual([]);
  });
});
