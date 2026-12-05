import { linkSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { isNodeErrorWithCode } from "../workspaces/pathSafety.js";
import { removeEmptyDirs } from "./archiveDirs.js";
import { ArchiveIndex } from "./archiveIndex.js";
import { comparePaths } from "./common.js";
import type { Linker, MoveContext } from "./fileMoves.js";
import { FileTimes, NODE_READER, type Reader } from "./fileTimes.js";
import {
  readRegisteredProjects,
  resolveAgentDir,
  resolveSessionDir,
  type EnvContext,
} from "./env.js";
import { forward } from "./forward.js";
import { Interrupted } from "./interrupt.js";
import { compareText } from "./json.js";
import { Leftovers } from "./leftovers.js";
import { Namer } from "./namer.js";
import { importOpencode } from "./opencodeImport.js";
import type { Options } from "./options.js";
import { repair } from "./repair.js";
import { reverse } from "./reverse.js";
import { Summaries } from "./summaries.js";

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

export class Converter implements MoveContext, EnvContext {
  readonly counts = new Counts();
  readonly times: FileTimes;
  readonly treeRoot: string;
  readonly namer: Namer | undefined;
  readonly progress: Progress;
  readonly summaries: Summaries;
  // The index of --repair and --opencode: empty until scanArchive() reads the tree.
  readonly archive: ArchiveIndex;
  // The leftovers of interrupted operations that --repair resolves, with their state.
  readonly leftovers: Leftovers;
  // The directories to remove once empty after a run without an error and without
  // --dry-run; flush() adds those of emptied summaries. Strings as they are, so build
  // them with join from treeRoot: one directory, one key.
  readonly cleanup = new Set<string>();
  // The pi session dir of each cwd --repair places a file for, once per run, as
  // session_dirs of Python: filled for a record moved to a new cwd and for a file
  // without a record.
  readonly sessionDirs = new Map<string, string>();
  // The files --repair has placed, whose mtime --fix-mtime sets back, as settled of
  // Python.
  readonly settled: string[] = [];
  // The caches of agent_dir() and default_session_dir() of Python, one per run.
  private agent: string | undefined;
  private readonly defaultSessionDirs = new Map<string, string>();

  constructor(
    readonly options: Options,
    readonly say: Say,
    readonly env: NodeJS.ProcessEnv,
    readonly cwd: string,
    readonly reader: Reader = NODE_READER,
    readonly linker: Linker = { link: linkSync },
    // Whether Ctrl+C has come: the flag of the main thread, or a function of a test.
    readonly interrupted: () => boolean = () => false,
  ) {
    this.times = new FileTimes(cwd);
    this.treeRoot = join(options.dataDir, TREE_DIR_NAME);
    const { naming, dryRun } = options;
    this.namer = naming === undefined || dryRun ? undefined : new Namer(naming, say);
    this.progress = new Progress(this.counts, say);
    this.summaries = new Summaries(say, dryRun);
    this.archive = new ArchiveIndex(this, this.treeRoot, this.summaries);
    this.leftovers = new Leftovers(this);
  }

  run(): void {
    try {
      // Ctrl+C during the daemon check stops the run before the mode.
      this.checkInterrupt();
      this.dispatch();
    } finally {
      // After a mode error or Ctrl+C the summaries are written, then the times restored;
      // a flush error replaces it, as in Python. The flush itself has no checks.
      try {
        this.flush();
      } finally {
        this.times.restoreRewritten();
      }
    }
    // Only after a run without errors and without Ctrl+C, also one during the flush;
    // Ctrl+C stops it at any directory, as KeyboardInterrupt does. Children go before
    // their parents.
    this.checkInterrupt();
    if (this.options.dryRun) return;
    const directories = [...this.cleanup].sort(comparePaths).reverse();
    const check = (): void => {
      this.checkInterrupt();
    };
    for (const directory of directories) removeEmptyDirs(directory, this.treeRoot, check);
  }

  flush(): void {
    for (const directory of this.summaries.flush()) this.cleanup.add(directory);
  }

  // The other modes never read the tree at any depth, so only --repair and --opencode
  // call this, once per run.
  scanArchive(): void {
    this.archive.scan();
    for (const { path, reason } of this.archive.failed) {
      this.problem(`cannot read ${path}: ${reason}, left as is`);
    }
  }

  // Ctrl+C stops the run at the checks between its steps: the operation in progress
  // removes its temporary file, run() writes the summaries and gives back the times.
  checkInterrupt(): void {
    if (this.interrupted()) throw new Interrupted();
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

  agentDir(): string {
    this.agent ??= resolveAgentDir(this);
    return this.agent;
  }

  defaultSessionDir(cwd: string): string {
    let found = this.defaultSessionDirs.get(cwd);
    if (found === undefined) {
      found = resolveSessionDir(this, cwd);
      this.defaultSessionDirs.set(cwd, found);
    }
    return found;
  }

  registeredProjects(): Set<string> {
    return readRegisteredProjects(this);
  }

  private dispatch(): void {
    // Until its step ports a mode, a data dir without entries is all it handles, where
    // Python has nothing to do as well.
    const mode = this.options.mode;
    if (mode !== "opencode" && hasNoEntries(this.options.dataDir)) return;
    // PI WEB does not start with an agent dir it cannot use, so the modes that place
    // sessions stop on one before any write; --reverse does not need it.
    if (mode !== "reverse") this.agentDir();
    if (mode === "forward") forward(this);
    else if (mode === "reverse") reverse(this);
    else if (mode === "repair") repair(this);
    else if (mode === "opencode") importOpencode(this);
    else throw new Error(`not implemented yet: ${mode}`);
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
