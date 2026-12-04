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
import { Converter, ReadError } from "./converter.js";
import type { Options } from "./options.js";
import { place } from "./place.js";

const OPTIONS: Options = {
  dataDir: "/nonexistent/pi-web-archive-data",
  mode: "forward",
  dryRun: false,
  naming: undefined,
  opencode: undefined,
  fixMtime: false,
};
const ROOT = process.getuid?.() === 0;
const OWN = '{"type":"session","id":"ses_a"}\n{"type":"message"}\n';
const OTHER = '{"type":"session","id":"ses_b"}\n{"type":"message"}\n';

let dir: string | undefined;

afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function tempDir(): string {
  dir ??= mkdtempSync(join(tmpdir(), "pi-web-archive-place-"));
  return dir;
}

interface Setup {
  readonly run: Converter;
  readonly lines: string[];
  readonly source: string;
  readonly target: string;
}

function setup(options: Partial<Options> = {}): Setup {
  const lines: string[] = [];
  const say = (line: string): void => {
    lines.push(line);
  };
  const run = new Converter({ ...OPTIONS, ...options }, say, {}, tempDir());
  const source = join(tempDir(), "flat", "a.jsonl");
  const target = join(tempDir(), "tree", "2024", "01", "02", "a.jsonl");
  return { run, lines, source, target };
}

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function text(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

describe("place", () => {
  it("moves a file without a target", () => {
    const { run, lines, source, target } = setup();
    write(source, OWN);
    expect(place(run, source, target, "ses_a")).toBe("moved");
    expect([text(source), text(target)]).toEqual([undefined, OWN]);
    expect(run.counts.items()).toEqual(["moved: 1"]);
    expect([...run.cleanup]).toEqual([dirname(source)]);
    expect(lines).toEqual([]);
  });

  it("only reports the move under --dry-run", () => {
    const { run, lines, source, target } = setup({ dryRun: true });
    write(source, OWN);
    expect(place(run, source, target, "ses_a")).toBe("moved");
    expect(lines).toEqual([`would move ${source} -> ${target}`]);
    expect([text(source), text(target)]).toEqual([OWN, undefined]);
    expect(run.counts.items()).toEqual(["moved: 1"]);
    expect([...run.cleanup]).toEqual([dirname(source)]);
  });

  it.each(["copy", "link"])("drops a source identical to its target, a %s", (kind) => {
    const { run, lines, source, target } = setup();
    write(source, OWN);
    if (kind === "copy") {
      write(target, OWN);
    } else {
      mkdirSync(dirname(target), { recursive: true });
      linkSync(source, target);
    }
    expect(place(run, source, target, "ses_a")).toBe("moved");
    expect([text(source), text(target)]).toEqual([undefined, OWN]);
    expect(run.counts.items()).toEqual(["moved: 1"]);
    expect([...run.cleanup]).toEqual([dirname(source)]);
    expect(lines).toEqual([]);
  });

  it("only reports the identical source under --dry-run", () => {
    const { run, lines, source, target } = setup({ dryRun: true });
    write(source, OWN);
    write(target, OWN);
    expect(place(run, source, target, "ses_a")).toBe("moved");
    expect(lines).toEqual([`would remove ${source}, identical to ${target}`]);
    expect([text(source), text(target)]).toEqual([OWN, OWN]);
    expect(run.counts.items()).toEqual(["moved: 1"]);
  });

  it.each([
    ["a file of another session", OWN, OTHER],
    ["other bytes of the session", OWN, `${OWN}{"type":"message"}\n`],
    ["the same bytes of another session", OTHER, OTHER],
  ])("keeps both files when the target is %s", (_, sourceText, contents) => {
    const { run, lines, source, target } = setup();
    write(source, sourceText);
    write(target, contents);
    expect(place(run, source, target, "ses_a")).toBe("conflict");
    expect(lines).toEqual([`problem: both ${source} and ${target} exist, left as is`]);
    expect([text(source), text(target)]).toEqual([sourceText, contents]);
    expect(run.counts.items()).toEqual(["problems: 1"]);
    expect(run.cleanup.size).toBe(0);
  });

  it.each([false, true])("finds the file already placed, dry run %s", (dryRun) => {
    const { run, lines, source, target } = setup({ dryRun });
    write(target, OWN);
    expect(place(run, source, target, "ses_a")).toBe("present");
    expect(text(target)).toBe(OWN);
    expect(run.counts.items()).toEqual([]);
    expect(run.cleanup.size).toBe(0);
    expect(lines).toEqual([]);
  });

  it("reports a session without either file", () => {
    const { run, lines, source, target } = setup();
    expect(place(run, source, target, "ses_a")).toBe("missing");
    expect(lines).toEqual([`problem: session file ${source} is missing`]);
    expect(run.counts.items()).toEqual(["problems: 1"]);
    expect(run.cleanup.size).toBe(0);
  });

  it("keeps a target of another session without a source", () => {
    const { run, lines, source, target } = setup();
    write(target, OTHER);
    expect(place(run, source, target, "ses_a")).toBe("conflict");
    expect(lines).toEqual([
      `problem: ${target} exists but is not a file of session ses_a`,
    ]);
    expect(text(target)).toBe(OTHER);
    expect(run.counts.items()).toEqual(["problems: 1"]);
  });

  it.skipIf(ROOT)("stops on a target it cannot read and keeps both files", () => {
    const { run, source, target } = setup();
    write(source, OWN);
    write(target, OWN);
    chmodSync(target, 0);
    try {
      expect(() => place(run, source, target, "ses_a")).toThrow(ReadError);
    } finally {
      chmodSync(target, 0o644);
    }
    expect([text(source), text(target)]).toEqual([OWN, OWN]);
    expect(run.counts.items()).toEqual([]);
  });
});
