import {
  spawnSync,
  type SpawnSyncOptionsWithBufferEncoding,
  type SpawnSyncReturns,
} from "node:child_process";
import { basename } from "node:path";
import type { Say } from "./converter.js";
import { decodeText, LONE_SURROGATE } from "./json.js";
import { pythonStrip, type NamingOptions } from "./options.js";

const NAME_SYSTEM_PROMPT =
  "Generate a concise title for a coding-agent chat session. " +
  "Return only the title, with no quotes or punctuation wrapper.";
const NAME_USER_PROMPT = "Create a 2-6 word title for this request:\n\n";
const NAME_INPUT_LIMIT = 4000;
const NAME_LENGTH_LIMIT = 60;
const ELLIPSIS = "\u2026";
const LINE_BREAKS = /[\r\n]+/gu;
// Ctrl+C of a terminal goes to the whole group: the main thread raises the flag while
// this worker may already be back from pi, so it waits a little for the flag before it
// reports a failure of pi.
export const SIGINT_WAIT_MS = 500;
const SIGINT_POLL_MS = 10;

export interface NamedSession {
  readonly path: string;
  readonly firstUserText: string | undefined;
}

// Names unnamed sessions from their first user message with pi -p.
export class Namer {
  used = 0;

  constructor(private readonly options: NamingOptions, private readonly say: Say) {}

  // The check throws at Ctrl+C; it runs right before pi starts, after the output.
  nameFor(session: NamedSession, check?: () => void): string | undefined {
    const { limit, model } = this.options;
    let text = session.firstUserText;
    const exhausted = limit !== undefined && this.used >= limit;
    if (text === undefined || text === "" || exhausted) return undefined;
    this.used += 1;
    // Python counts code points, not UTF-16 units.
    const chars = Array.from(text);
    if (chars.length > NAME_INPUT_LIMIT) {
      text = chars.slice(0, NAME_INPUT_LIMIT).join("") + ELLIPSIS;
    }
    const file = basename(session.path);
    const args = ["-p", "--no-session", "--no-tools", "--no-extensions", "--no-skills"];
    args.push("--no-context-files", "--system-prompt", NAME_SYSTEM_PROMPT);
    if (model !== undefined && model !== "") args.push("--model", model);
    const timeout = timeoutMs(this.options.timeout);
    const spawnOptions: SpawnSyncOptionsWithBufferEncoding = {
      // A string input would be encoded with the encoding of the output, "buffer";
      // errors="replace" of Python writes a lone surrogate as "?".
      input: Buffer.from((NAME_USER_PROMPT + text).replace(LONE_SURROGATE, "?")),
      encoding: "buffer",
      killSignal: "SIGKILL",
      maxBuffer: Number.POSITIVE_INFINITY,
      ...(timeout === undefined ? {} : { timeout }),
    };
    let result: SpawnSyncReturns<Buffer>;
    this.say(`naming ${file}${ELLIPSIS}`);
    // The last statement before pi: what is left is the gap inside spawnSync before
    // the process starts, like the one of Python between the signal check and fork.
    check?.();
    try {
      result = spawnSync(this.options.pi, args, spawnOptions);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.say(`naming ${file} failed: ${reason}`);
      return undefined;
    }
    if (result.error !== undefined) {
      this.say(`naming ${file} failed: ${result.error.message}`);
      return undefined;
    }
    if (result.status !== 0) {
      if (result.signal === "SIGINT" && check !== undefined) awaitFlag(check);
      const code = result.signal ?? String(result.status);
      this.say(`naming ${file} failed: pi exited with ${code}`);
      return undefined;
    }
    const output = pythonStrip(decodeText(result.stdout).replace(LINE_BREAKS, " "));
    const name = pythonStrip(Array.from(output).slice(0, NAME_LENGTH_LIMIT).join(""));
    return name === "" ? undefined : name;
  }
}

// Seconds of --name-timeout as subprocess.run takes them: an infinite or NaN timeout
// never expires, and a zero or negative one expires at once.
function timeoutMs(seconds: number): number | undefined {
  if (!Number.isFinite(seconds)) return undefined;
  return Math.max(1, Math.ceil(seconds * 1000));
}

// Polls the check for the flag of the main thread, so that Ctrl+C that killed pi stops
// the run instead of being reported as a failure of pi.
function awaitFlag(check: () => void): void {
  const pause = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  const end = Date.now() + SIGINT_WAIT_MS;
  for (;;) {
    check();
    if (Date.now() >= end) return;
    Atomics.wait(pause, 0, 0, SIGINT_POLL_MS);
  }
}
