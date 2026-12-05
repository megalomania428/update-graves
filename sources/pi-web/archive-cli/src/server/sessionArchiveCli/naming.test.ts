import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FLAT_DIR_NAME, INDEX_NAME } from "./common.js";
import { Converter } from "./converter.js";
import { ArchiveEntry, TreeSlot } from "./entries.js";
import { timesOf } from "./fileTimes.js";
import { forwardRecord } from "./forward.js";
import { Interrupted } from "./interrupt.js";
import { main } from "./main.js";
import type { Namer } from "./namer.js";
import { nameEntry } from "./naming.js";
import type { Options } from "./options.js";
import { SessionFile } from "./sessionFile.js";

const ROOT = process.getuid?.() === 0;
const NAMING = { pi: "/nonexistent/pi", model: undefined, limit: undefined, timeout: 60 };
const CWD = "/work/p";
const HEADER = {
  type: "session",
  id: "ses_a",
  cwd: CWD,
  timestamp: "2024-01-02T03:04:05.000Z",
};
const USER = {
  type: "message",
  id: "m1",
  timestamp: "2024-01-02T03:04:06.000Z",
  message: { role: "user", content: "Fix the build" },
};
const ANSWER = {
  type: "message",
  id: "m2",
  parentId: "m1",
  timestamp: "2024-01-02T03:04:07.000Z",
  message: { role: "assistant", content: [{ type: "text", text: "Done" }] },
};
const SECOND_NS = 1_000_000_000n;

let dir: string | undefined;

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function tempDir(): string {
  dir ??= mkdtempSync(join(tmpdir(), "pi-web-archive-naming-"));
  return dir;
}

class Sink extends Writable {
  text = "";

  override _write(chunk: Buffer, _encoding: string, done: () => void): void {
    this.text += chunk.toString("utf8");
    done();
  }
}

// The command through main as bin does, with a home and a missing PI WEB config in the
// test dir, so a run never reads the config of the host.
async function runCommand(
  argv: string[],
  interrupted: () => boolean,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const stdout = new Sink();
  const stderr = new Sink();
  const env = { HOME: tempDir(), PI_WEB_CONFIG: join(tempDir(), "config.json") };
  const io = { env, cwd: tempDir(), stdout, stderr, interrupted };
  const code = await main(argv, io);
  return { code, stdout: stdout.text, stderr: stderr.text };
}

interface Setup {
  readonly run: Converter;
  readonly lines: string[];
  readonly state: { raised: boolean };
}

function setup(options: Partial<Options> = {}): Setup {
  const lines: string[] = [];
  const state = { raised: false };
  const base: Options = {
    dataDir: join(tempDir(), "data"),
    mode: "forward",
    dryRun: false,
    naming: NAMING,
    opencode: undefined,
    fixMtime: false,
  };
  const env = { PI_CODING_AGENT_DIR: join(tempDir(), "agent") };
  const say = (line: string): void => {
    lines.push(line);
  };
  const interrupted = (): boolean => state.raised;
  const run = new Converter(
    { ...base, ...options },
    say,
    env,
    tempDir(),
    undefined,
    undefined,
    interrupted,
  );
  return { run, lines, state };
}

function namerOf(run: Converter): Namer {
  const namer = run.namer;
  if (namer === undefined) throw new Error("the run has no namer");
  return namer;
}

function write(path: string, ...entries: Record<string, unknown>[]): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, entries.map((line) => `${JSON.stringify(line)}\n`).join(""));
  return path;
}

function entry(name?: string): ArchiveEntry {
  return new ArchiveEntry({
    sessionId: "ses_a",
    cwd: CWD,
    archivedAt: "2024-06-01T00:00:00.000Z",
    originalPath: "/sessions/a.jsonl",
    messageCount: 1,
    name,
  });
}

function lastEntry(path: string): Record<string, unknown> {
  const lines = readFileSync(path, "utf8").trimEnd().split("\n");
  const parsed: unknown = JSON.parse(lines.at(-1) ?? "");
  if (typeof parsed !== "object" || parsed === null) throw new Error("no last entry");
  return Object.fromEntries(Object.entries(parsed));
}

describe("nameEntry", () => {
  it("leaves a named entry and a run without --name-unnamed alone", () => {
    const missing = join(tempDir(), "missing.jsonl");
    const plain = setup({ naming: undefined });
    const unnamed = entry();
    nameEntry(plain.run, unnamed, missing);
    expect(unnamed.name).toBeUndefined();
    expect(plain.run.counts.items()).toEqual([]);
    const named = setup();
    const nameFor = vi.spyOn(namerOf(named.run), "nameFor");
    nameEntry(named.run, entry("Old"), missing);
    expect(nameFor).not.toHaveBeenCalled();
    expect(named.run.counts.items()).toEqual([]);
    // The name of the record wins over the one of the file, which stays as it is.
    const info = { type: "session_info", id: "n1", parentId: "m2", name: "New" };
    const path = write(join(tempDir(), "a.jsonl"), HEADER, USER, ANSWER, info);
    const text = readFileSync(path, "utf8");
    const old = entry("Old");
    nameEntry(named.run, old, path);
    expect(old.name).toBe("Old");
    expect(readFileSync(path, "utf8")).toBe(text);
    expect(nameFor).not.toHaveBeenCalled();
    expect(named.run.counts.items()).toEqual([]);
  });

  it("counts an unnamed entry under --dry-run without reading its file", () => {
    const { run, lines } = setup({ dryRun: true });
    const unnamed = entry();
    nameEntry(run, unnamed, join(tempDir(), "missing.jsonl"));
    expect(unnamed.name).toBeUndefined();
    expect(run.counts.items()).toEqual(["unnamed: 1"]);
    expect(lines).toEqual([]);
  });

  it("takes the name the file has without asking pi", () => {
    const { run } = setup();
    const info = { type: "session_info", id: "n1", parentId: "m2", name: " Old " };
    const path = write(join(tempDir(), "a.jsonl"), HEADER, USER, ANSWER, info);
    const text = readFileSync(path, "utf8");
    const nameFor = vi.spyOn(namerOf(run), "nameFor");
    const unnamed = entry();
    nameEntry(run, unnamed, path);
    expect(unnamed.name).toBe("Old");
    expect(nameFor).not.toHaveBeenCalled();
    expect(readFileSync(path, "utf8")).toBe(text);
    expect(run.counts.items()).toEqual(["unnamed: 1"]);
  });

  it("leaves a session without a user text unnamed and pi unasked", () => {
    const { run } = setup();
    // A header alone: no producer leaves it, so this case is not a golden one.
    const path = write(join(tempDir(), "a.jsonl"), HEADER);
    const unnamed = entry();
    nameEntry(run, unnamed, path);
    expect(unnamed.name).toBeUndefined();
    expect(namerOf(run).used).toBe(0);
    expect(readFileSync(path, "utf8")).toBe(`${JSON.stringify(HEADER)}\n`);
    expect(run.counts.items()).toEqual(["unnamed: 1"]);
  });

  it("appends the name pi gives and puts it in the entry", () => {
    const { run } = setup();
    const path = write(join(tempDir(), "a.jsonl"), HEADER, USER, ANSWER);
    vi.spyOn(namerOf(run), "nameFor").mockReturnValue("Build fix");
    const unnamed = entry();
    nameEntry(run, unnamed, path);
    expect(unnamed.name).toBe("Build fix");
    expect(lastEntry(path)).toMatchObject({
      type: "session_info",
      parentId: "m2",
      timestamp: ANSWER.timestamp,
      name: "Build fix",
    });
    expect(run.counts.items()).toEqual(["named: 1", "unnamed: 1"]);
  });

  it("gives the entry the name as the file has it", () => {
    // The answer of the user at step 061: a lone surrogate is replaced everywhere.
    const { run } = setup();
    const path = write(join(tempDir(), "a.jsonl"), HEADER, USER, ANSWER);
    vi.spyOn(namerOf(run), "nameFor").mockReturnValue("a\uD800b");
    const unnamed = entry();
    nameEntry(run, unnamed, path);
    expect(unnamed.name).toBe("a\uFFFDb");
    expect(lastEntry(path)["name"]).toBe("a\uFFFDb");
  });

  it("dates the name of a file without times by the clock", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2025-03-04T05:06:07.890Z"));
    const { run } = setup();
    const header = { type: "session", id: "ses_a", cwd: CWD };
    const user = { type: "message", id: "m1", message: { role: "user", content: "Hi" } };
    const path = write(join(tempDir(), "a.jsonl"), header, user);
    vi.spyOn(namerOf(run), "nameFor").mockReturnValue("Greeting");
    nameEntry(run, entry(), path);
    expect(lastEntry(path)).toMatchObject({
      parentId: "m1",
      timestamp: "2025-03-04T05:06:07.890Z",
      name: "Greeting",
    });
  });

  it.skipIf(ROOT)("warns about a read-only file and leaves it unnamed", () => {
    const { run, lines } = setup();
    const path = write(join(tempDir(), "a.jsonl"), HEADER, USER, ANSWER);
    chmodSync(path, 0o444);
    const text = readFileSync(path, "utf8");
    vi.spyOn(namerOf(run), "nameFor").mockReturnValue("Build fix");
    const unnamed = entry();
    nameEntry(run, unnamed, path);
    expect(unnamed.name).toBeUndefined();
    expect(readFileSync(path, "utf8")).toBe(text);
    expect(lines).toEqual([`warning: ${path} is read-only, left unnamed`]);
    expect(run.counts.items()).toEqual(["unnamed: 1", "warnings: 1"]);
  });

  it.skipIf(ROOT)("warns about a file in a directory it cannot write to", () => {
    // os.access of Python allows the file, the temporary copy beside it fails with
    // EACCES: PermissionError all the same.
    const { run, lines } = setup();
    const locked = join(tempDir(), "locked");
    const path = write(join(locked, "a.jsonl"), HEADER, USER, ANSWER);
    const text = readFileSync(path, "utf8");
    vi.spyOn(namerOf(run), "nameFor").mockReturnValue("Build fix");
    const unnamed = entry();
    chmodSync(locked, 0o555);
    try {
      nameEntry(run, unnamed, path);
    } finally {
      chmodSync(locked, 0o755);
    }
    expect(unnamed.name).toBeUndefined();
    expect(readFileSync(path, "utf8")).toBe(text);
    expect(lines).toEqual([`warning: ${path} is read-only, left unnamed`]);
    expect(run.counts.items()).toEqual(["unnamed: 1", "warnings: 1"]);
  });

  it.each(["EACCES", "EPERM"])("warns about %s met while the name is written", (code) => {
    // As PermissionError of Python, also one after the rename of the copy.
    const { run, lines } = setup();
    const path = write(join(tempDir(), "a.jsonl"), HEADER, USER, ANSWER);
    vi.spyOn(namerOf(run), "nameFor").mockReturnValue("Build fix");
    const failure = Object.assign(new Error(`${code}: denied, fsync`), { code });
    // The name is in the file before the error, as when fsync fails after the rename.
    const spy = vi.spyOn(SessionFile.prototype, "appendName");
    spy.mockImplementation(function (this: SessionFile, name: string) {
      spy.mockRestore();
      this.appendName(name);
      throw failure;
    });
    const unnamed = entry();
    nameEntry(run, unnamed, path);
    expect(unnamed.name).toBeUndefined();
    expect(lastEntry(path)).toMatchObject({ type: "session_info", name: "Build fix" });
    expect(lines).toEqual([`warning: ${path} is read-only, left unnamed`]);
    expect(run.counts.items()).toEqual(["unnamed: 1", "warnings: 1"]);
  });

  it("lets other write errors through", () => {
    const { run, lines } = setup();
    const path = write(join(tempDir(), "a.jsonl"), HEADER, USER, ANSWER);
    vi.spyOn(namerOf(run), "nameFor").mockReturnValue("Build fix");
    const failure = Object.assign(new Error("EIO: i/o error, write"), { code: "EIO" });
    vi.spyOn(SessionFile.prototype, "appendName").mockImplementation(() => {
      throw failure;
    });
    const unnamed = entry();
    expect(() => {
      nameEntry(run, unnamed, path);
    }).toThrow(failure);
    expect(unnamed.name).toBeUndefined();
    expect(lines).toEqual([]);
    expect(run.counts.items()).toEqual(["unnamed: 1"]);
  });

  it("stops at Ctrl+C that came while pi ran, before any write", () => {
    const { run, state } = setup();
    const path = write(join(tempDir(), "a.jsonl"), HEADER, USER, ANSWER);
    const text = readFileSync(path, "utf8");
    vi.spyOn(namerOf(run), "nameFor").mockImplementation(() => {
      state.raised = true;
      return "Build fix";
    });
    const unnamed = entry();
    expect(() => {
      nameEntry(run, unnamed, path);
    }).toThrow(Interrupted);
    expect(unnamed.name).toBeUndefined();
    expect(readFileSync(path, "utf8")).toBe(text);
    expect(run.counts.items()).toEqual(["unnamed: 1"]);
  });

  it("stops at Ctrl+C that came before pi started, without starting it", () => {
    const marker = join(tempDir(), "started");
    const pi = join(tempDir(), "fake-pi");
    const quoted = `'${marker.replaceAll("'", "'\\''")}'`;
    writeFileSync(pi, `#!/bin/sh\ntouch ${quoted}\n`);
    chmodSync(pi, 0o755);
    const { run, lines, state } = setup({ naming: { ...NAMING, pi } });
    const path = write(join(tempDir(), "a.jsonl"), HEADER, USER, ANSWER);
    const text = readFileSync(path, "utf8");
    state.raised = true;
    const unnamed = entry();
    expect(() => {
      nameEntry(run, unnamed, path);
    }).toThrow(Interrupted);
    expect(existsSync(marker)).toBe(false);
    expect(lines).toEqual(["naming a.jsonl\u2026"]);
    expect(unnamed.name).toBeUndefined();
    expect(readFileSync(path, "utf8")).toBe(text);
    expect(run.counts.items()).toEqual(["unnamed: 1"]);
  });
});

describe("the default mode under --name-unnamed", () => {
  const files = [
    { name: "2024-01-02T03-04-05-000Z_ses_a.jsonl", id: "ses_a", atime: 1_600_000_000 },
    { name: "2024-02-03T04-05-06-000Z_ses_b.jsonl", id: "ses_b", atime: 1_800_000_000 },
  ];
  const MTIME = 1_700_000_000;

  it("names the session of a record whose name is blank", () => {
    const { run } = setup();
    const flatDir = join(run.options.dataDir, FLAT_DIR_NAME);
    const name = "2024-01-02T03-04-05-000Z_ses_a.jsonl";
    write(join(flatDir, name), HEADER, USER, ANSWER);
    const record = {
      sessionId: "ses_a",
      cwd: CWD,
      originalPath: `/sessions/${name}`,
      archivedAt: "2024-06-01T00:00:00.000Z",
      name: " \t",
    };
    vi.spyOn(namerOf(run), "nameFor").mockReturnValue("Generated name");
    expect(forwardRecord(run, record, flatDir)).toBe(true);
    expect(run.counts.items()).toEqual(["moved: 1", "named: 1", "unnamed: 1"]);
  });

  it("ends with 130 and the summary of the command at Ctrl+C while pi runs", async () => {
    const root = tempDir();
    const dataDir = join(root, "data");
    const name = "2024-01-02T03-04-05-000Z_ses_a.jsonl";
    const archivePath = join(dataDir, "archived-sessions", name);
    const original = join(dataDir, "archived-sessions.json");
    const marker = join(root, "fake-pi.stdin");
    const pi = join(root, "bin", "fake-pi");
    mkdirSync(dirname(pi), { recursive: true });
    const quoted = `'${marker.replaceAll("'", "'\\''")}'`;
    const script = `#!/bin/sh\ncat > ${quoted} || exit 1\nkill -INT $$\n`;
    writeFileSync(pi, script);
    chmodSync(pi, 0o755);
    write(archivePath, HEADER, USER, ANSWER);
    const record = {
      sessionId: "ses_a",
      cwd: CWD,
      archivedAt: "2024-06-01T00:00:00.000Z",
      originalPath: `/sessions/${name}`,
      archivePath,
      messageCount: 1,
    };
    const index = `${JSON.stringify({ sessions: [record] }, null, 2)}\n`;
    writeFileSync(original, index);
    const text = readFileSync(archivePath, "utf8");
    const result = await runCommand(
      ["--data-dir", dataDir, "--name-unnamed", "--pi", pi],
      () => existsSync(marker),
    );
    // Python prints only the naming line and a traceback at Ctrl+C; the summary of an
    // interrupted run is set by step 028. pi dies of the same Ctrl+C, but the flag of
    // the main thread comes within the wait, so no line of a failure of pi follows.
    expect(result.code).toBe(130);
    expect(result.stdout).toBe(
      `naming ${name}\u2026\ninterrupted\nmoved: 1, unnamed: 1\n`,
    );
    expect(result.stderr).toBe("");
    const day = join(dataDir, "archived-projects", "work-p--", "2024", "01", "02");
    const target = join(day, name);
    expect(readFileSync(target, "utf8")).toBe(text);
    expect(existsSync(archivePath)).toBe(false);
    expect(readFileSync(original, "utf8")).toBe(index);
  });

  it("waits for the late flag of Ctrl+C and leaves the second session alone", async () => {
    const root = tempDir();
    const dataDir = join(root, "data");
    const original = join(dataDir, "archived-sessions.json");
    const marker = join(root, "fake-pi.stdin");
    const pi = join(root, "bin", "fake-pi");
    mkdirSync(dirname(pi), { recursive: true });
    const quoted = `'${marker.replaceAll("'", "'\\''")}'`;
    writeFileSync(pi, `#!/bin/sh\ncat > ${quoted} || exit 1\nkill -INT $$\n`);
    chmodSync(pi, 0o755);
    const records = files.map((file) => {
      const archivePath = join(dataDir, "archived-sessions", file.name);
      write(archivePath, { ...HEADER, id: file.id }, USER, ANSWER);
      return {
        sessionId: file.id,
        cwd: CWD,
        archivedAt: "2024-06-01T00:00:00.000Z",
        originalPath: `/sessions/${file.name}`,
        archivePath,
        messageCount: 1,
      };
    });
    const index = `${JSON.stringify({ sessions: records }, null, 2)}\n`;
    writeFileSync(original, index);
    const second = records[1]?.archivePath ?? "";
    const secondText = readFileSync(second, "utf8");
    // The flag is late: the first call after the death of pi still sees nothing.
    let seen = false;
    const interrupted = (): boolean => {
      if (!existsSync(marker)) return false;
      const late = seen;
      seen = true;
      return late;
    };
    const result = await runCommand(
      ["--data-dir", dataDir, "--name-unnamed", "--pi", pi],
      interrupted,
    );
    const first = files[0]?.name ?? "";
    expect(result.code).toBe(130);
    expect(result.stdout).toBe(
      `naming ${first}\u2026\ninterrupted\nmoved: 1, unnamed: 1\n`,
    );
    expect(result.stderr).toBe("");
    expect(readFileSync(second, "utf8")).toBe(secondText);
    expect(readFileSync(original, "utf8")).toBe(index);
  });

  // test_direct_naming_keeps_the_times_of_an_archived_file and its twin without a record
  // in the Python tests: the access time earlier and later than the modification time.
  it.each([true, false])("keeps the times of the files it names: %s", (indexed) => {
    const { run } = setup();
    const flatDir = join(run.options.dataDir, FLAT_DIR_NAME);
    for (const file of files) {
      const header = { ...HEADER, id: file.id };
      const path = write(join(flatDir, file.name), header, USER, ANSWER);
      utimesSync(path, file.atime, MTIME);
    }
    if (indexed) {
      const records = files.map((file) => ({
        sessionId: file.id,
        cwd: CWD,
        originalPath: `/sessions/${file.name}`,
        archivedAt: "2024-06-01T00:00:00.000Z",
      }));
      const text = `${JSON.stringify({ sessions: records })}\n`;
      writeFileSync(join(run.options.dataDir, INDEX_NAME), text);
    }
    vi.spyOn(namerOf(run), "nameFor").mockReturnValue("Generated name");
    run.run();
    for (const file of files) {
      const moment = Date.parse(file.name.slice(0, 10));
      const target = join(TreeSlot.at(run.treeRoot, CWD, moment).dayDir, file.name);
      // Times first: a read moves the access time on relatime file systems.
      const times = timesOf(target);
      expect(times).toEqual([BigInt(file.atime) * SECOND_NS, BigInt(MTIME) * SECOND_NS]);
      expect(lastEntry(target)["name"]).toBe("Generated name");
    }
    expect(run.counts.get("named")).toBe(2);
  });
});
