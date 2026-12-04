import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import {
  isOwnershipRecordAlive,
  readOwnershipRecord,
  SESSIOND_OWNER_MARKER_FILENAME,
} from "../sessiond/sessiondStateOwnership.js";
import { Converter, type Say } from "./converter.js";
import { Interrupted, INTERRUPTED_CODE } from "./interrupt.js";
import { HELP, parseOptions, USAGE, UsageError, type Options } from "./options.js";

export interface CliIo {
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly stdout: NodeJS.WritableStream;
  readonly stderr: NodeJS.WritableStream;
  // Whether Ctrl+C has come; the worker thread reads the flag of the main thread.
  readonly interrupted?: () => boolean;
}

// A reader that closed the pipe gives EPIPE as an "error" event, which unhandled ends
// the process with a trace and code 1, the code of problems; here a failed write makes
// code 2, except after Ctrl+C: `| tee` dies of it too, and the run still has to die
// by SIGINT, so a failed write keeps code 130.
export async function runCli(argv: readonly string[], io: CliIo): Promise<number> {
  const errors: unknown[] = [];
  for (const stream of [io.stdout, io.stderr]) {
    stream.on("error", (error: unknown) => errors.push(error));
  }
  const code = await main(argv, io);
  // The event of a failed write comes after the write, not with it.
  await setImmediate();
  return errors.length > 0 && code !== INTERRUPTED_CODE ? 2 : code;
}

// Exit codes as in Python: 0 – done, 1 – problems left something unconverted,
// 2 – a bad command line or an error that stopped the run, 130 – Ctrl+C stopped it.
export async function main(argv: readonly string[], io: CliIo): Promise<number> {
  let options: Options | "help";
  try {
    options = parseOptions(argv, io.env, io.cwd);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    io.stderr.write(`${USAGE}pi-web-archive: error: ${error.message}\n`);
    return 2;
  }
  if (options === "help") {
    io.stdout.write(HELP);
    return 0;
  }
  const say: Say = (message) => {
    io.stdout.write(`${message}\n`);
  };
  const interrupted = io.interrupted ?? ((): boolean => false);
  const converter = new Converter(
    options,
    say,
    io.env,
    io.cwd,
    undefined,
    undefined,
    interrupted,
  );
  let stopped = false;
  try {
    await refuseRunningDaemon(options.dataDir);
    converter.run();
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    // Another error, also one of the summaries after Ctrl+C, replaces it, as in Python.
    if (!(error instanceof Interrupted)) {
      say(`error: ${error.message}`);
      converter.report();
      return 2;
    }
    stopped = true;
  }
  // Ctrl+C that came after the last check stops the run as well: Python takes it at
  // any moment.
  if (stopped || interrupted()) {
    say("interrupted");
    converter.report();
    return INTERRUPTED_CODE;
  }
  converter.report();
  return converter.counts.get("problems") > 0 ? 1 : 0;
}

// The session daemon owns the data dir while it runs, as its ownership marker says.
async function refuseRunningDaemon(dataDir: string): Promise<void> {
  const owner = await readOwnershipRecord(join(dataDir, SESSIOND_OWNER_MARKER_FILENAME));
  if (owner === undefined || owner === "invalid" || !isOwnershipRecordAlive(owner)) {
    return;
  }
  const daemon = `PI WEB session daemon ${String(owner.pid)}`;
  throw new Error(`${daemon} is running for ${dataDir}, stop it first`);
}
