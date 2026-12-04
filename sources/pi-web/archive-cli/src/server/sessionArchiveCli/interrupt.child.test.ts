import { execFileSync, spawn, type ChildProcessByStdio } from "node:child_process";
import {
  closeSync,
  constants,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { SESSIOND_OWNER_MARKER_FILENAME } from "../sessiond/sessiondStateOwnership.js";

type Child = ChildProcessByStdio<null, Readable, Readable>;

interface Started {
  readonly child: Child;
  readonly output: { stdout: string; stderr: string };
  readonly closed: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  // The write end of the FIFO in place of the daemon marker, open once the worker reads.
  readonly writer: number;
}

// The text the user decided on, not the one of the source, so changing it fails here.
const NOTICE =
  "interrupting after the current operation, press Ctrl+C again to stop now";
const WAIT_MS = 15_000;
// Before Node 24 the loader of tsx does not reach worker threads, so the worker cannot
// load the sources; the built command is checked on Node 22 by hand.
const NODE_MAJOR = Number(process.versions.node.split(".")[0]);
const POLL_MS = 20;
const roots: string[] = [];
const children = new Set<Child>();
const writers = new Set<number>();

afterEach(() => {
  for (const child of children) child.kill("SIGKILL");
  children.clear();
  for (const writer of writers) closeSync(writer);
  writers.clear();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function until<T>(what: string, get: () => T | undefined): Promise<T> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const found = get();
    if (found !== undefined) return found;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(POLL_MS);
  }
}

// The command from its sources, as the bin runs it, in a data dir whose daemon marker
// is a FIFO: the daemon check of the worker waits on it until the test writes, so the
// signals come while the worker runs, with no hook in the code of the command.
async function start(): Promise<Started> {
  const root = mkdtempSync(join(tmpdir(), "pi-web-archive-interrupt-"));
  roots.push(root);
  const dataDir = join(root, "data");
  mkdirSync(dataDir);
  const marker = join(dataDir, SESSIOND_OWNER_MARKER_FILENAME);
  // Through sh, which knip knows: Node has no call that makes a FIFO.
  execFileSync("sh", ["-c", 'mkfifo "$1"', "sh", marker]);
  const child = spawn(
    process.execPath,
    ["--import", "tsx", "src/server/sessionArchiveCli/index.ts", "--data-dir", dataDir],
    {
      cwd: process.cwd(),
      env: { PATH: process.env["PATH"], HOME: root, PI_WEB_CONFIG: join(root, "c.json") },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  children.add(child);
  const output = { stdout: "", stderr: "" };
  child.stdout.on("data", (chunk: Buffer) => {
    output.stdout += chunk.toString("utf8");
  });
  child.stderr.on("data", (chunk: Buffer) => {
    output.stderr += chunk.toString("utf8");
  });
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve) => {
      child.on("close", (code, signal) => {
        resolve({ code, signal });
      });
    },
  );
  // A FIFO opens for writing without blocking only once a reader has it open.
  const writer = await until("the daemon check", () => {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`the command ended before its daemon check: ${output.stderr}`);
    }
    try {
      return openSync(marker, constants.O_WRONLY | constants.O_NONBLOCK);
    } catch {
      return undefined;
    }
  });
  writers.add(writer);
  return { child, output, closed, writer };
}

async function noticed(started: Started): Promise<void> {
  started.child.kill("SIGINT");
  await until("the notice", () => {
    if (started.output.stderr.includes(NOTICE)) return true;
    const { child, output } = started;
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`the command ended before the notice: ${output.stderr}`);
    }
    return undefined;
  });
}

const SKIPPED = process.platform === "win32" || NODE_MAJOR < 24;

describe.skipIf(SKIPPED)("pi-web-archive and Ctrl+C", () => {
  it("ends the run after the first one and dies by SIGINT", async () => {
    const started = await start();
    await noticed(started);
    // An invalid marker lets the run go on to its first check.
    writeSync(started.writer, "x");
    closeSync(started.writer);
    writers.delete(started.writer);
    expect(await started.closed).toEqual({ code: null, signal: "SIGINT" });
    expect(started.output).toEqual({
      stdout: "interrupted\nnothing to do\n",
      stderr: `${NOTICE}\n`,
    });
  }, 30_000);

  it("stops at once on the second one, while the worker still waits", async () => {
    const started = await start();
    await noticed(started);
    started.child.kill("SIGINT");
    expect(await started.closed).toEqual({ code: null, signal: "SIGINT" });
    expect(started.output).toEqual({ stdout: "", stderr: `${NOTICE}\n` });
  }, 30_000);
});
