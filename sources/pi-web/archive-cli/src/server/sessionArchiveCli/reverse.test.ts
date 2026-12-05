import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FLAT_DIR_NAME, INDEX_NAME } from "./common.js";
import { Converter } from "./converter.js";
import { TreeSlot } from "./entries.js";
import { NODE_READER, type Reader } from "./fileTimes.js";
import { Interrupted } from "./interrupt.js";
import type { Options } from "./options.js";
import { reverse } from "./reverse.js";

const OPTIONS: Options = {
  dataDir: "/nonexistent/pi-web-archive-data",
  mode: "reverse",
  dryRun: false,
  naming: undefined,
  opencode: undefined,
  fixMtime: false,
};
const CWD = "/work/p";
const SESSIONS = "/home/user/.pi/agent/sessions/--work-p--";
const ARCHIVED_AT = "2024-06-01T00:00:00.000Z";

interface Session {
  readonly id: string;
  readonly stamp: string;
}

// UUIDv7 ids with the time of their stamps.
const FIRST: Session = {
  id: "018cc820-d888-7000-8000-000000000001",
  stamp: "2024-01-02T03:04:05.000Z",
};
const THIRD: Session = {
  id: "018cd83b-82e0-7000-8000-000000000003",
  stamp: "2024-01-05T06:07:08.000Z",
};
const SECOND: Session = {
  id: "018d6d24-3550-7000-8000-000000000002",
  stamp: "2024-02-03T04:05:06.000Z",
};

let dir: string | undefined;

afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function tempDir(): string {
  dir ??= mkdtempSync(join(tmpdir(), "pi-web-archive-reverse-"));
  return dir;
}

interface Setup {
  readonly run: Converter;
  readonly lines: string[];
  readonly dataDir: string;
  readonly flatDir: string;
  readonly indexPath: string;
}

function setup(
  options: Partial<Options> = {},
  reader?: Reader,
  linker?: Converter["linker"],
  interrupted?: () => boolean,
): Setup {
  const lines: string[] = [];
  const say = (line: string): void => {
    lines.push(line);
  };
  const dataDir = join(tempDir(), "data");
  const all = { ...OPTIONS, dataDir, ...options };
  const run = new Converter(all, say, {}, tempDir(), reader, linker, interrupted);
  const flatDir = join(dataDir, FLAT_DIR_NAME);
  return { run, lines, dataDir, flatDir, indexPath: join(dataDir, INDEX_NAME) };
}

function nameOf(session: Session): string {
  return `${session.stamp.replaceAll(/[:.]/gu, "-")}_${session.id}.jsonl`;
}

function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

// A session file of pi with its header and one user message.
function text(id: string, header: Record<string, unknown> = {}): string {
  const lines = [
    { type: "session", version: 3, id, cwd: CWD, ...header },
    {
      type: "message",
      message: { role: "user", content: [{ type: "text", text: "Hi" }] },
    },
  ];
  return lines.map((line) => `${JSON.stringify(line)}\n`).join("");
}

function entry(id: string, name: string, cwd = CWD): Record<string, unknown> {
  return {
    sessionId: id,
    cwd,
    archivedAt: ARCHIVED_AT,
    originalPath: `${SESSIONS}/${name}`,
    messageCount: 1,
  };
}

function slot(run: Converter, session: Session): TreeSlot {
  return TreeSlot.at(run.treeRoot, CWD, Date.parse(session.stamp));
}

// The sessions in their days of the tree and their records in the summaries of their
// months, as PI WEB archives them. Returns the paths of the files.
function archive(run: Converter, ...sessions: Session[]): string[] {
  const summaries = new Map<string, Record<string, unknown>[]>();
  const paths = sessions.map((session) => {
    const place = slot(run, session);
    const path = join(place.dayDir, nameOf(session));
    put(path, text(session.id, { timestamp: session.stamp }));
    const entries = summaries.get(place.summary) ?? [];
    entries.push(entry(session.id, nameOf(session)));
    summaries.set(place.summary, entries);
    return path;
  });
  for (const [path, entries] of summaries) {
    put(path, `${JSON.stringify({ version: 1, sessions: entries }, undefined, 2)}\n`);
  }
  return paths;
}

// A JSON file of the archive as the command left it; the matchers check the records.
function json(path: string): unknown {
  const data: unknown = JSON.parse(readFileSync(path, "utf8"));
  return data;
}

describe("reverse", () => {
  it("tells what it would do under --dry-run and changes nothing", () => {
    const { run, lines, flatDir, indexPath } = setup({ dryRun: true });
    const [source = ""] = archive(run, FIRST);
    const summary = slot(run, FIRST).summary;
    run.run();
    expect(lines).toEqual([
      `would move ${source} -> ${join(flatDir, nameOf(FIRST))}`,
      `would write ${indexPath}`,
      `would remove ${summary}`,
    ]);
    expect(run.counts.items()).toEqual(["moved: 1"]);
    expect(existsSync(source)).toBe(true);
    expect(existsSync(indexPath)).toBe(false);
    expect(json(summary)).toMatchObject({ sessions: [{ sessionId: FIRST.id }] });
  });

  // As in Python: the second session of a name is not seen as a clash by the forecast,
  // because nothing is moved yet.
  it("promises to move both sessions of one flat name from two projects", () => {
    const { run, lines, flatDir, indexPath } = setup({ dryRun: true });
    const place = (cwd: string, id: string): [string, string] => {
      const slotOf = TreeSlot.at(run.treeRoot, cwd, Date.parse(ARCHIVED_AT));
      const source = join(slotOf.dayDir, "plain.jsonl");
      put(source, text(id, { cwd }));
      const summary = { version: 1, sessions: [entry(id, "plain.jsonl", cwd)] };
      put(slotOf.summary, `${JSON.stringify(summary)}\n`);
      return [source, slotOf.summary];
    };
    const [first, firstSummary] = place(CWD, "0b5c3d2e-1f4a-4b6c-8d7e-9f0a1b2c3d4e");
    const other = "1c6d4e3f-2a5b-4c7d-9e8f-0a1b2c3d4e5f";
    const [second, secondSummary] = place("/work/q", other);
    const kept = [firstSummary, secondSummary].map((path) => readFileSync(path, "utf8"));
    const sources = [first, second].map((path) => readFileSync(path, "utf8"));
    run.run();
    const target = join(flatDir, "plain.jsonl");
    expect(run.counts.items()).toEqual(["moved: 2"]);
    expect(lines).toContain(`would move ${first} -> ${target}`);
    expect(lines).toContain(`would move ${second} -> ${target}`);
    expect(lines.filter((line) => line.startsWith("would move "))).toHaveLength(2);
    expect(existsSync(first)).toBe(true);
    expect(existsSync(second)).toBe(true);
    expect([first, second].map((p) => readFileSync(p, "utf8"))).toEqual(sources);
    expect(existsSync(target)).toBe(false);
    expect([firstSummary, secondSummary].map((p) => readFileSync(p, "utf8"))).toEqual(
      kept,
    );
    expect(existsSync(indexPath)).toBe(false);
  });

  // As in Python: such an index is fixed by hand.
  it("keeps a session whose index record names another file", () => {
    const { run, lines, indexPath } = setup();
    const [source = ""] = archive(run, FIRST);
    const other = { sessionId: FIRST.id, archivePath: `/old/data/${nameOf(FIRST)}` };
    const index = `${JSON.stringify({ sessions: [other] })}\n`;
    put(indexPath, index);
    const summary = slot(run, FIRST).summary;
    const kept = readFileSync(summary, "utf8");
    run.run();
    expect(lines).toEqual([
      `problem: ${INDEX_NAME} already has another record of ${FIRST.id}`,
    ]);
    expect(run.counts.items()).toEqual(["problems: 1"]);
    expect(existsSync(source)).toBe(true);
    expect(readFileSync(indexPath, "utf8")).toBe(index);
    expect(readFileSync(summary, "utf8")).toBe(kept);
  });

  it.each([
    ["another version of the session beside its file", true, FIRST.id],
    ["a file of another session without its file", false, THIRD.id],
  ])("keeps both places when the flat directory has %s", (_, inTree, flatId) => {
    const { run, flatDir, indexPath } = setup();
    const [source = ""] = archive(run, FIRST);
    if (!inTree) rmSync(source);
    const target = join(flatDir, nameOf(FIRST));
    const other = `${text(flatId, { timestamp: FIRST.stamp })}{"type":"custom"}\n`;
    put(target, other);
    const summary = slot(run, FIRST).summary;
    const kept = readFileSync(summary, "utf8");
    run.run();
    expect(run.counts.items()).toEqual(["problems: 1"]);
    expect(existsSync(source)).toBe(inTree);
    expect(readFileSync(target, "utf8")).toBe(other);
    expect(readFileSync(summary, "utf8")).toBe(kept);
    expect(existsSync(indexPath)).toBe(false);
  });

  it("finds the file of a session in another day of its month", () => {
    const { run, flatDir, indexPath } = setup();
    const [expected = ""] = archive(run, FIRST);
    const moved = join(slot(run, FIRST).monthDir, "17", nameOf(FIRST));
    put(moved, readFileSync(expected, "utf8"));
    rmSync(expected);
    run.run();
    expect(run.counts.items()).toEqual(["moved: 1"]);
    expect(existsSync(join(flatDir, nameOf(FIRST)))).toBe(true);
    expect(json(indexPath)).toMatchObject({
      sessions: [{ sessionId: FIRST.id, created: FIRST.stamp }],
    });
  });

  it("moves an empty file without an id and dates it by the id of its record", () => {
    const { run, flatDir, indexPath } = setup();
    const [source = ""] = archive(run, FIRST);
    writeFileSync(source, "");
    run.run();
    expect(run.counts.items()).toEqual(["moved: 1"]);
    expect(readFileSync(join(flatDir, nameOf(FIRST)), "utf8")).toBe("");
    expect(json(indexPath)).toMatchObject({
      sessions: [{ sessionId: FIRST.id, created: FIRST.stamp, firstMessage: "" }],
    });
  });

  it("dates a session without a time in its id, name and header by archive time", () => {
    const { run, flatDir, indexPath } = setup();
    const id = "0b5c3d2e-1f4a-4b6c-8d7e-9f0a1b2c3d4e";
    const month = join(run.treeRoot, "work-p--", "2024", "06");
    put(join(month, "01", "plain.jsonl"), text(id));
    const summary = { version: 1, sessions: [entry(id, "plain.jsonl")] };
    put(join(month, "summary.json"), `${JSON.stringify(summary)}\n`);
    run.run();
    expect(run.counts.items()).toEqual(["moved: 1"]);
    expect(existsSync(join(flatDir, "plain.jsonl"))).toBe(true);
    expect(json(indexPath)).toMatchObject({
      sessions: [{ sessionId: id, created: ARCHIVED_AT }],
    });
  });

  it("leaves a directory that is not a year alone", () => {
    const { run, indexPath } = setup();
    const month = join(run.treeRoot, "work-p--", "not-a-year", "01");
    const file = join(month, "02", nameOf(FIRST));
    put(file, text(FIRST.id));
    const summary = { version: 1, sessions: [entry(FIRST.id, nameOf(FIRST))] };
    put(join(month, "summary.json"), `${JSON.stringify(summary)}\n`);
    run.run();
    expect(run.counts.items()).toEqual([]);
    expect(existsSync(file)).toBe(true);
    expect(existsSync(indexPath)).toBe(false);
  });

  // The message is that of the other modes; Python stops at the same place with the
  // error of the system. Every level of the listing wraps it, not only the last one.
  it.skipIf(process.getuid?.() === 0).each([
    ["the root of the tree", (root: string): string => root],
    ["a directory of a project", (root: string): string => join(root, "work-p--")],
    [
      "a directory of a year",
      (root: string): string => join(root, "work-q--", "2024"),
    ],
  ])("stops before any move at %s it cannot list", (_, closedOf) => {
    const { run, indexPath } = setup();
    const [source = ""] = archive(run, FIRST);
    const closed = closedOf(run.treeRoot);
    mkdirSync(join(closed, "01"), { recursive: true });
    chmodSync(closed, 0);
    let message = "";
    try {
      run.run();
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    } finally {
      chmodSync(closed, 0o700);
    }
    expect(message.startsWith(`cannot list ${closed}: `)).toBe(true);
    expect(existsSync(source)).toBe(true);
    expect(existsSync(indexPath)).toBe(false);
  });

  it("reads every summary before the first move", () => {
    const { run, indexPath } = setup();
    const [source = ""] = archive(run, FIRST);
    put(slot(run, SECOND).summary, "{");
    expect(() => {
      run.run();
    }).toThrow(SyntaxError);
    expect(existsSync(source)).toBe(true);
    expect(existsSync(indexPath)).toBe(false);
  });

  it("keeps the records in the summary when the index cannot be written", () => {
    const { run, flatDir, indexPath } = setup();
    archive(run, FIRST);
    const summary = slot(run, FIRST).summary;
    const kept = readFileSync(summary, "utf8");
    const failing = (): void => {
      throw new Error("No space left on device");
    };
    expect(() => {
      reverse(run, failing);
    }).toThrow("No space left on device");
    run.flush();
    expect(readFileSync(summary, "utf8")).toBe(kept);
    expect(existsSync(join(flatDir, nameOf(FIRST)))).toBe(true);
    expect(existsSync(indexPath)).toBe(false);
  });

  it("writes the index of the sessions moved before a failed move", () => {
    const state = { links: 0 };
    const linker = {
      link: (existing: string, path: string): void => {
        state.links += 1;
        if (state.links > 1) throw new Error("link failed");
        linkSync(existing, path);
      },
    };
    const { run, flatDir, indexPath } = setup({}, undefined, linker);
    const [, third = ""] = archive(run, FIRST, THIRD);
    expect(() => {
      run.run();
    }).toThrow("link failed");
    expect(json(indexPath)).toMatchObject({ sessions: [{ sessionId: FIRST.id }] });
    expect(existsSync(join(flatDir, nameOf(FIRST)))).toBe(true);
    expect(existsSync(third)).toBe(true);
    expect(json(slot(run, FIRST).summary)).toMatchObject({
      sessions: [{ sessionId: THIRD.id }],
    });
  });

  it("keeps the record in the summary when the moved file cannot be read", () => {
    const flatDir = join(tempDir(), "data", FLAT_DIR_NAME);
    const reader: Reader = {
      ...NODE_READER,
      open: (path) => {
        if (path.startsWith(flatDir)) {
          const error = new Error("EIO: i/o error, open");
          throw Object.assign(error, { errno: -5, code: "EIO" });
        }
        return NODE_READER.open(path);
      },
    };
    const { run, indexPath } = setup({}, reader);
    const [source = ""] = archive(run, FIRST);
    expect(() => {
      run.run();
    }).toThrow(`cannot read ${join(flatDir, nameOf(FIRST))}: i/o error`);
    expect(existsSync(source)).toBe(false);
    expect(existsSync(join(flatDir, nameOf(FIRST)))).toBe(true);
    expect(existsSync(indexPath)).toBe(false);
    expect(json(slot(run, FIRST).summary)).toMatchObject({
      sessions: [{ sessionId: FIRST.id }],
    });
  });

  it.each([
    ["between the sessions of a month", THIRD],
    ["between months", SECOND],
  ])("stops at Ctrl+C %s with the index of the moved session", (_, later) => {
    const state = { moved: (): number => 0 };
    const interrupted = (): boolean => state.moved() > 0;
    const { run, flatDir, indexPath } = setup({}, undefined, undefined, interrupted);
    state.moved = () => run.counts.get("moved");
    const [, left = ""] = archive(run, FIRST, later);
    expect(() => {
      run.run();
    }).toThrow(Interrupted);
    expect(json(indexPath)).toMatchObject({ sessions: [{ sessionId: FIRST.id }] });
    expect(existsSync(join(flatDir, nameOf(FIRST)))).toBe(true);
    expect(existsSync(left)).toBe(true);
    expect(json(slot(run, later).summary)).toMatchObject({
      sessions: [{ sessionId: later.id }],
    });
  });
});
