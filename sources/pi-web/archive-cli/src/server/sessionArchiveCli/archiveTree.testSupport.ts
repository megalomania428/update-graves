import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SUMMARY_VERSION } from "../sessions/sessionArchiveStore.js";
import { Converter } from "./converter.js";
import { NODE_READER, type Reader } from "./fileTimes.js";
import type { Options } from "./options.js";

// The fields of a summary record besides its session id and original path.
const RECORD_FIELDS = {
  cwd: "/work/p",
  archivedAt: "2025-10-09T09:00:00.000Z",
  messageCount: 1,
};

export interface RunSetup {
  readonly dryRun?: boolean;
  // The disk of the run, which a test replaces to fail as a broken one does.
  readonly reader?: Reader;
  // Ctrl+C of the run.
  readonly interrupted?: () => boolean;
  readonly fixMtime?: boolean;
}

// A data dir of --repair in a temporary directory: the archive tree, the pi session
// dirs of its agent dir and the lines the run says. remove() deletes it all.
export class ArchiveTree {
  readonly dir = mkdtempSync(join(tmpdir(), "pi-web-archive-tree-"));
  readonly dataDir = join(this.dir, "data");
  readonly agentDir = join(this.dir, "agent");
  readonly lines: string[] = [];

  // A path under archived-projects/ with "/" between its parts.
  tree(path: string): string {
    return join(this.dataDir, "archived-projects", ...path.split("/"));
  }

  // A path outside the data dir, such as a pi session dir, with "/" between its parts.
  outside(path: string): string {
    return join(this.dir, ...path.split("/"));
  }

  // The file at path with its directories; seconds sets its access and modification
  // times.
  write(path: string, text: string, seconds?: number): string {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    if (seconds !== undefined) utimesSync(path, seconds, seconds);
    return path;
  }

  // The header line of a pi session file, with a message line when text is given.
  static session(id: unknown, cwd = "/work/p", text?: string): string {
    const header = `${JSON.stringify({ type: "session", id, cwd })}\n`;
    return text === undefined ? header : `${header}${JSON.stringify({ text })}\n`;
  }

  // The text of a summary.json with a record per session id and original path, all of
  // the project cwd.
  static summary(
    records: Readonly<Record<string, string>>,
    cwd = RECORD_FIELDS.cwd,
  ): string {
    const sessions = Object.entries(records).map(([sessionId, originalPath]) => ({
      sessionId,
      originalPath,
      ...RECORD_FIELDS,
      cwd,
    }));
    return JSON.stringify({ version: SUMMARY_VERSION, sessions });
  }

  // A converter of --repair on the data dir with the agent dir of the tree; its say()
  // adds to lines.
  converter(setup: RunSetup = {}): Converter {
    const options: Options = {
      dataDir: this.dataDir,
      mode: "repair",
      dryRun: setup.dryRun ?? false,
      naming: undefined,
      opencode: undefined,
      fixMtime: setup.fixMtime ?? false,
    };
    const say = (line: string): void => {
      this.lines.push(line);
    };
    const env = { HOME: this.dir, PI_CODING_AGENT_DIR: this.agentDir };
    return new Converter(
      options,
      say,
      env,
      this.dir,
      setup.reader ?? NODE_READER,
      undefined,
      setup.interrupted ?? ((): boolean => false),
    );
  }

  // A converter of --repair whose index has read the tree.
  scanned(setup: RunSetup = {}): Converter {
    const converter = this.converter(setup);
    converter.scanArchive();
    return converter;
  }

  remove(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }
}

// A disk whose open() fails with EIO for the paths given, as BrokenFile of the Python
// tests does for a whole file.
export function brokenReader(...paths: string[]): Reader {
  return {
    ...NODE_READER,
    open: (path) => {
      if (!paths.includes(path)) return NODE_READER.open(path);
      const message = `EIO: i/o error, open '${path}'`;
      throw Object.assign(new Error(message), { errno: -5, code: "EIO", path });
    },
  };
}

// Ctrl+C that comes after left more checks; none until a test sets left.
export class Stop {
  left = Number.POSITIVE_INFINITY;

  readonly interrupted = (): boolean => {
    this.left -= 1;
    return this.left < 0;
  };
}
