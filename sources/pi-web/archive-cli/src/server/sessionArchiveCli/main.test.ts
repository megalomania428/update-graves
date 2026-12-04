import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSIOND_OWNER_MARKER_FILENAME } from "../sessiond/sessiondStateOwnership.js";
import { Converter } from "./converter.js";
import { Interrupted } from "./interrupt.js";
import { main, runCli, type CliIo } from "./main.js";
import { HELP, USAGE } from "./options.js";

const DEAD_PID = 2 ** 30;

let root: string;
let dataDir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "pi-web-archive-main-test-"));
  dataDir = join(root, "data");
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

class Sink extends Writable {
  text = "";

  override _write(chunk: Buffer, _encoding: string, done: () => void): void {
    this.text += chunk.toString("utf8");
    done();
  }
}

// What the write to a pipe gives when its reader has closed it.
class ClosedPipe extends Writable {
  override _write(_chunk: Buffer, _encoding: string, done: (error: Error) => void): void {
    done(Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
  }
}

// A home and a missing PI WEB config in the test dir, so a run never reads the config
// of the host.
function testEnv(): NodeJS.ProcessEnv {
  return { HOME: root, PI_WEB_CONFIG: join(root, "config.json") };
}

async function run(
  ...argv: string[]
): Promise<{ code: number; stdout: string; stderr: string }> {
  return runWith(() => false, ...argv);
}

async function runWith(
  interrupted: () => boolean,
  ...argv: string[]
): Promise<{ code: number; stdout: string; stderr: string }> {
  const stdout = new Sink();
  const stderr = new Sink();
  const io = { env: testEnv(), cwd: root, stdout, stderr, interrupted };
  const code = await main(argv, io);
  return { code, stdout: stdout.text, stderr: stderr.text };
}

async function writeMarker(pid: number | string): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  const record = {
    pid,
    startedAt: "2026-01-01T00:00:00.000Z",
    endpoint: join(dataDir, "sessiond.sock"),
  };
  await writeFile(
    join(dataDir, SESSIOND_OWNER_MARKER_FILENAME),
    `${JSON.stringify(record)}\n`,
    "utf8",
  );
}

describe("pi-web-archive", () => {
  it("prints the help to stdout with exit code 0", async () => {
    expect(await run("--bogus", "-h")).toEqual({ code: 0, stdout: HELP, stderr: "" });
  });

  it("prints the usage and the error to stderr with exit code 2", async () => {
    const result = await run("--reverse", "--repair");
    expect(result.code).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr.startsWith(`${USAGE}pi-web-archive: error: `)).toBe(true);
  });

  it.each([
    [[]],
    [["--reverse"]],
    [["--repair", "--fix-mtime", "--dry-run"]],
    [["--name-unnamed", "--pi", "/nonexistent/pi"]],
  ])("has nothing to do without a data dir or with an empty one: %j", async (argv) => {
    expect(await run(...argv, "--data-dir", dataDir)).toEqual({
      code: 0,
      stdout: "nothing to do\n",
      stderr: "",
    });
    await expect(stat(dataDir)).rejects.toThrow();
    await mkdir(dataDir);
    expect(await run(...argv, "--data-dir", dataDir)).toEqual({
      code: 0,
      stdout: "nothing to do\n",
      stderr: "",
    });
  });

  it.each([
    [[], "forward"],
    [["--reverse"], "reverse"],
    [["--repair"], "repair"],
  ])("does not convert a data dir with entries yet: %j", async (argv, mode) => {
    await mkdir(dataDir);
    await writeFile(join(dataDir, "projects.json"), "[]\n", "utf8");
    expect(await run(...argv, "--data-dir", dataDir)).toEqual({
      code: 2,
      stdout: `error: not implemented yet: ${mode}\nnothing to do\n`,
      stderr: "",
    });
  });

  it("does not import from opencode yet, even into a missing data dir", async () => {
    expect(
      await run("--opencode", join(root, "opencode.db"), "--data-dir", dataDir),
    ).toEqual({
      code: 2,
      stdout: "error: not implemented yet: opencode\nnothing to do\n",
      stderr: "",
    });
  });

  it("refuses to run beside the session daemon, also with --dry-run", async () => {
    await writeMarker(process.pid);
    const pid = String(process.pid);
    const daemon = `PI WEB session daemon ${pid} is running for ${dataDir}`;
    expect(await run("--dry-run", "--data-dir", dataDir)).toEqual({
      code: 2,
      stdout: `error: ${daemon}, stop it first\nnothing to do\n`,
      stderr: "",
    });
  });

  it.each([[DEAD_PID], ["not a pid"]])(
    "takes a marker of a gone daemon or an invalid one for stale: %j",
    async (pid) => {
      await writeMarker(pid);
      const result = await run("--data-dir", dataDir);
      expect(result).toEqual({
        code: 2,
        stdout: "error: not implemented yet: forward\nnothing to do\n",
        stderr: "",
      });
    },
  );

  it("exits with code 1 when the run leaves a problem", async () => {
    await mkdir(dataDir);
    vi.spyOn(Converter.prototype, "run").mockImplementation(function (
      this: Converter,
    ) {
      this.problem("a session is left as is");
    });
    expect(await run("--data-dir", dataDir)).toEqual({
      code: 1,
      stdout: "problem: a session is left as is\nproblems: 1\n",
      stderr: "",
    });
  });

  it("stops with exit code 2 when the marker cannot be read", async () => {
    const markerPath = join(dataDir, SESSIOND_OWNER_MARKER_FILENAME);
    await mkdir(markerPath, { recursive: true });
    const message = await readFile(markerPath, "utf8").then(
      () => {
        throw new Error("the marker path must not be readable");
      },
      (error: unknown) => (error instanceof Error ? error.message : ""),
    );
    expect(await run("--data-dir", dataDir)).toEqual({
      code: 2,
      stdout: `error: ${message}\nnothing to do\n`,
      stderr: "",
    });
  });
});

describe("pi-web-archive after Ctrl+C", () => {
  it("reports the stop with exit code 130 before the mode starts", async () => {
    await mkdir(dataDir);
    await writeFile(join(dataDir, "projects.json"), "[]\n", "utf8");
    expect(await runWith(() => true, "--data-dir", dataDir)).toEqual({
      code: 130,
      stdout: "interrupted\nnothing to do\n",
      stderr: "",
    });
  });

  it("reports the counters of the stopped run", async () => {
    await mkdir(dataDir);
    vi.spyOn(Converter.prototype, "run").mockImplementation(function (
      this: Converter,
    ) {
      this.problem("a session is left as is");
      throw new Interrupted();
    });
    expect(await runWith(() => true, "--data-dir", dataDir)).toEqual({
      code: 130,
      stdout: "problem: a session is left as is\ninterrupted\nproblems: 1\n",
      stderr: "",
    });
  });

  it("takes Ctrl+C that came after the last check for a stop", async () => {
    await mkdir(dataDir);
    let raised = false;
    vi.spyOn(Converter.prototype, "run").mockImplementation(() => {
      raised = true;
    });
    expect(await runWith(() => raised, "--data-dir", dataDir)).toEqual({
      code: 130,
      stdout: "interrupted\nnothing to do\n",
      stderr: "",
    });
  });

  it("reports an error that replaced the stop as an error", async () => {
    await mkdir(dataDir);
    vi.spyOn(Converter.prototype, "run").mockImplementation(() => {
      throw new Error("No space left on device");
    });
    expect(await runWith(() => true, "--data-dir", dataDir)).toEqual({
      code: 2,
      stdout: "error: No space left on device\nnothing to do\n",
      stderr: "",
    });
  });
});

describe("pi-web-archive with a closed pipe", () => {
  // Runs in the data dir, with the converter leaving a problem when asked to.
  const RUNS: [string, boolean, number][] = [
    ["--help", false, 0],
    ["--bogus", false, 2],
    ["", false, 0],
    ["", true, 1],
  ];

  async function runIn(
    flag: string,
    problem: boolean,
    streams: Pick<CliIo, "stdout" | "stderr">,
  ): Promise<number> {
    await mkdir(dataDir);
    if (problem) {
      vi.spyOn(Converter.prototype, "run").mockImplementation(function (
        this: Converter,
      ) {
        this.problem("a session is left as is");
      });
    }
    const argv = flag === "" ? ["--data-dir", dataDir] : [flag];
    return runCli(argv, { env: testEnv(), cwd: root, ...streams });
  }

  it.each(RUNS)("keeps the exit code on open streams: %j %j", async (...run) => {
    const [flag, problem, code] = run;
    const stdout = new Sink();
    const stderr = new Sink();
    expect(await runIn(flag, problem, { stdout, stderr })).toBe(code);
    expect(stdout.text + stderr.text).not.toBe("");
  });

  it.each(RUNS)("exits with code 2 when stdout is closed: %j %j", async (...run) => {
    const [flag, problem] = run;
    const stderr = new Sink();
    expect(await runIn(flag, problem, { stdout: new ClosedPipe(), stderr })).toBe(2);
    expect(stderr.text).not.toMatch(/EPIPE|^\s+at /mu);
  });

  it("exits with code 2 when stderr is closed", async () => {
    const stdout = new Sink();
    expect(await runIn("--bogus", false, { stdout, stderr: new ClosedPipe() })).toBe(2);
    expect(stdout.text).toBe("");
  });

  it("keeps the code of Ctrl+C when stdout is closed", async () => {
    await mkdir(dataDir);
    const io = {
      env: testEnv(),
      cwd: root,
      stdout: new ClosedPipe(),
      stderr: new Sink(),
      interrupted: () => true,
    };
    expect(await runCli(["--data-dir", dataDir], io)).toBe(130);
  });
});
