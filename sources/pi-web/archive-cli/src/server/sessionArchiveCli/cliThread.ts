import { write, writeSync } from "node:fs";
import { Writable, type Readable } from "node:stream";
import { inspect } from "node:util";
import { Worker, workerData } from "node:worker_threads";
import { isNodeErrorWithCode } from "../workspaces/pathSafety.js";
import { INTERRUPTED_CODE } from "./interrupt.js";
import { isObject } from "./json.js";
import { runCli } from "./main.js";

const NOTICE =
  "interrupting after the current operation, press Ctrl+C again to stop now";
const STDOUT = 1;
const STDERR = 2;
// The pause before another write to a full pipe of a non-blocking descriptor.
const RETRY_MS = 1;
// The last pending write of the main thread per descriptor.
const passing = new Map<number, Promise<void>>();

// The main thread of the command. The converter runs in a worker and stays synchronous,
// this thread takes Ctrl+C: the first one raises the flag the converter checks, the
// second one stops the process at once. It never writes synchronously, so a full pipe
// cannot hold the second Ctrl+C.
export function startCli(entry: URL): void {
  const flag = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  process.on("SIGINT", () => {
    if (Atomics.load(flag, 0) !== 0) {
      dieBySigint();
      return;
    }
    Atomics.store(flag, 0, 1);
    pass(STDERR, `${NOTICE}\n`);
  });
  // Streams of its own: the default ones go through process.stdout of this thread,
  // which makes descriptor 1 non-blocking, and the worker writes to the descriptors.
  const worker = new Worker(entry, {
    workerData: { argv: process.argv.slice(2), flag: flag.buffer },
    stdout: true,
    stderr: true,
  });
  forward(worker.stdout, STDOUT);
  forward(worker.stderr, STDERR);
  // The exit event with code 1 follows, the code of an uncaught error of Node.
  worker.on("error", (error) => {
    pass(STDERR, `${inspect(error)}\n`);
  });
  worker.on("exit", (code) => {
    // Once the worker is gone, any Ctrl+C stops the command at once: there is no
    // operation left to finish, only output to pass on.
    const raised = Atomics.exchange(flag, 0, 1) !== 0;
    // Ctrl+C that came after the last check of the worker, while it wrote the report,
    // stops the command as well; an error of the run keeps its code 2, as in Python.
    if (code === INTERRUPTED_CODE || (code < 2 && raised)) {
      // The notice and an error trace go out first; a second Ctrl+C does not wait.
      void Promise.all(passing.values()).then(dieBySigint);
      return;
    }
    process.exitCode = code;
  });
}

// The worker thread: the command with its streams on the descriptors and the flag of
// the main thread.
export async function runWorker(): Promise<void> {
  const data: unknown = workerData;
  const argv = isObject(data) ? data["argv"] : undefined;
  const flag = isObject(data) ? data["flag"] : undefined;
  if (!isStrings(argv) || !(flag instanceof SharedArrayBuffer)) {
    throw new Error("the worker of pi-web-archive got no arguments or no flag");
  }
  const raised = new Int32Array(flag);
  process.exitCode = await runCli(argv, {
    env: process.env,
    cwd: process.cwd(),
    stdout: new DescriptorStream(STDOUT),
    stderr: new DescriptorStream(STDERR),
    interrupted: () => Atomics.load(raised, 0) !== 0,
  });
}

// A line is on the descriptor when write() returns: none is lost or reordered when the
// process dies by SIGINT right after. Only the worker blocks on it.
class DescriptorStream extends Writable {
  private readonly pause = new Int32Array(
    new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT),
  );

  constructor(private readonly descriptor: number) {
    super();
  }

  override _write(
    chunk: Buffer,
    _encoding: BufferEncoding,
    done: (error?: Error | null) => void,
  ): void {
    try {
      this.writeAll(chunk);
    } catch (error) {
      done(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    done();
  }

  // writeSync() may write a part of the bytes, and a descriptor another process has
  // made non-blocking refuses a full pipe with EAGAIN.
  private writeAll(bytes: Uint8Array): void {
    let written = 0;
    while (written < bytes.length) {
      try {
        written += writeSync(this.descriptor, bytes, written);
      } catch (error) {
        if (!isNodeErrorWithCode(error, "EAGAIN")) throw error;
        Atomics.wait(this.pause, 0, 0, RETRY_MS);
      }
    }
  }
}

// What else the worker writes to its own process.stdout and process.stderr, such as the
// warnings of Node.
function forward(stream: Readable, descriptor: number): void {
  stream.on("data", (chunk: Buffer) => {
    pass(descriptor, chunk);
  });
}

// A write of the main thread in the thread pool, after the earlier ones to the same
// descriptor. The command reports the errors of its own lines, so a closed pipe drops
// only these.
function pass(descriptor: number, data: string | Uint8Array): void {
  const bytes = typeof data === "string" ? Buffer.from(data) : data;
  const earlier = passing.get(descriptor) ?? Promise.resolve();
  passing.set(descriptor, earlier.then(() => writeOut(descriptor, bytes)));
}

// The rest of a short write and a pipe a non-blocking descriptor refuses with EAGAIN
// are written again after a pause, without blocking the thread.
function writeOut(descriptor: number, bytes: Uint8Array): Promise<void> {
  return new Promise((resolve) => {
    write(descriptor, bytes, (error, written) => {
      if (error !== null && !isNodeErrorWithCode(error, "EAGAIN")) {
        resolve();
        return;
      }
      const rest = bytes.subarray(error === null ? written : 0);
      if (rest.length === 0) {
        resolve();
        return;
      }
      setTimeout(() => {
        resolve(writeOut(descriptor, rest));
      }, RETRY_MS);
    });
  });
}

// Death by SIGINT, as Python and kill -INT give: the shell sees 130 and stops a loop of
// commands. process.exit() would wait for the worker, which a blocking call such as a
// read of a FIFO or a run of pi may hold for minutes.
function dieBySigint(): void {
  process.removeAllListeners("SIGINT");
  process.kill(process.pid, "SIGINT");
}

function isStrings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}
