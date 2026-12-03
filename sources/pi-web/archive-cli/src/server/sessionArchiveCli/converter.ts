import { linkSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { isNodeErrorWithCode } from "../workspaces/pathSafety.js";
import type { Linker, MoveContext } from "./fileMoves.js";
import { FileTimes, NODE_READER, type Reader } from "./fileTimes.js";
import { compareText } from "./json.js";
import { Namer } from "./namer.js";
import type { Options } from "./options.js";

const TREE_DIR_NAME = "archived-projects";
const PROGRESS_SECONDS = 5;

// Every line of the command goes to stdout, as say() of the Python converter.
export type Say = (message: string) => void;

export class Counts {
  private readonly values = new Map<string, number>();

  add(key: string, by = 1): void {
    this.values.set(key, this.get(key) + by);
  }

  get(key: string): number {
    return this.values.get(key) ?? 0;
  }

  // "key: value" items sorted by key, as Python sorts the items of its Counter.
  items(): string[] {
    const keys = [...this.values.keys()].sort(compareText);
    return keys.map((key) => `${key}: ${String(this.get(key))}`);
  }
}

// A line with the processed count and the counters so far, once in a while.
export class Progress {
  total: number | undefined;
  done = 0;
  private shown: number;

  constructor(
    private readonly counts: Counts,
    private readonly say: Say,
    private readonly clock: () => number = () => performance.now() / 1000,
  ) {
    this.shown = clock();
  }

  start(total: number | undefined): void {
    this.total = total;
    this.done = 0;
    this.shown = this.clock();
  }

  step(): void {
    this.done += 1;
    this.show();
  }

  show(): void {
    const now = this.clock();
    if (now - this.shown < PROGRESS_SECONDS) return;
    this.shown = now;
    const total = this.total === undefined ? "" : `/${String(this.total)}`;
    const counts = this.counts.items().map((item) => `, ${item}`);
    this.say(`processed ${String(this.done)}${total}${counts.join("")}`);
  }
}

// A session file that cannot be opened or read; its session is reported, not changed.
export class ReadError extends Error {
  constructor(readonly path: string, readonly reason: string) {
    super(`cannot read ${path}: ${reason}`);
  }
}

export class Converter implements MoveContext {
  readonly counts = new Counts();
  readonly times: FileTimes;
  readonly treeRoot: string;
  readonly namer: Namer | undefined;
  readonly progress: Progress;

  constructor(
    readonly options: Options,
    readonly say: Say,
    readonly env: NodeJS.ProcessEnv,
    readonly cwd: string,
    readonly reader: Reader = NODE_READER,
    readonly linker: Linker = { link: linkSync },
  ) {
    this.times = new FileTimes(cwd);
    this.treeRoot = join(options.dataDir, TREE_DIR_NAME);
    const { naming, dryRun } = options;
    this.namer = naming === undefined || dryRun ? undefined : new Namer(naming, say);
    this.progress = new Progress(this.counts, say);
  }

  run(): void {
    try {
      // Until its step ports a mode, a data dir without entries is all it handles,
      // where Python has nothing to do as well.
      const mode = this.options.mode;
      if (mode !== "opencode" && hasNoEntries(this.options.dataDir)) return;
      throw new Error(`not implemented yet: ${mode}`);
    } finally {
      // However the run ends, as Python after the flush of the summaries.
      this.times.restoreRewritten();
    }
  }

  report(): void {
    const line = this.counts.items().join(", ");
    this.say(line === "" ? "nothing to do" : line);
  }

  past(done: string, would: string): string {
    return this.options.dryRun ? `would ${would}` : done;
  }

  problem(message: string): void {
    this.say(`problem: ${message}`);
    this.counts.add("problems");
  }

  warning(message: string): void {
    this.say(`warning: ${message}`);
    this.counts.add("warnings");
  }

  // A file that cannot be read is a problem of its session, the others go on; write
  // and move errors are not caught here.
  unreadable(left: string, action: () => void): void {
    try {
      action();
    } catch (error) {
      if (!(error instanceof ReadError)) throw error;
      this.problem(`cannot read ${error.path}: ${error.reason}, ${left} left as is`);
    }
  }

  warnPrefix(shorter: string, longer: string): void {
    // An unfinished copy or an older version that pi may still be writing: only reported.
    this.warning(`${shorter} is a strict prefix of ${longer}, both files are kept`);
  }
}

function hasNoEntries(directory: string): boolean {
  try {
    return readdirSync(directory).length === 0;
  } catch (error) {
    if (isNodeErrorWithCode(error, "ENOENT")) return true;
    throw error;
  }
}
