import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import type * as Fs from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  archiveFiles,
  childDirs,
  monthDirs,
  removeDir,
  removeEmptyDirs,
  summaryFiles,
} from "./archiveDirs.js";
import { isObject } from "./json.js";

const ROOT = process.getuid?.() === 0;

// Directories whose typed listing fails as on a file system without entry types.
const blind = vi.hoisted((): { paths: Set<string> } => ({ paths: new Set() }));

vi.mock("node:fs", async (importOriginal) => {
  const actual: typeof Fs = await importOriginal();
  return {
    ...actual,
    readdirSync: (...args: unknown[]) => {
      const [path, options] = args;
      const typed = isObject(options) && options["withFileTypes"] === true;
      if (typed && typeof path === "string" && blind.paths.has(path)) {
        throw Object.assign(new Error(`EACCES: permission denied, scandir '${path}'`), {
          code: "EACCES",
          errno: -13,
          syscall: "scandir",
          path,
        });
      }
      const listing: unknown = Reflect.apply(actual.readdirSync, actual, args);
      return listing;
    },
  };
});

let dir: string | undefined;

afterEach(() => {
  blind.paths.clear();
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function root(): string {
  dir ??= mkdtempSync(join(tmpdir(), "pi-web-archive-dirs-"));
  return dir;
}

function made(...names: string[]): string {
  const path = join(root(), ...names);
  mkdirSync(path, { recursive: true });
  return path;
}

function file(...names: string[]): string {
  const path = join(root(), ...names);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "{}\n");
  return path;
}

function local(paths: Iterable<string>): string[] {
  return Array.from(paths, (path) => relative(root(), path));
}

// The code of the error an action throws.
function thrownCode(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return isObject(error) ? error["code"] : error;
  }
  return "nothing thrown";
}

describe("removeDir", () => {
  it("removes only an empty directory and reports the others", () => {
    const empty = made("empty");
    expect(removeDir(empty)).toBe(true);
    expect(existsSync(empty)).toBe(false);
    file("full", "a.jsonl");
    expect(removeDir(join(root(), "full"))).toBe(false);
    expect(removeDir(join(root(), "missing"))).toBe(false);
    expect(removeDir(file("a.jsonl"))).toBe(false);
    const target = made("target");
    symlinkSync(target, join(root(), "link"));
    expect(removeDir(join(root(), "link"))).toBe(false);
    expect(existsSync(join(root(), "link"))).toBe(true);
    expect(existsSync(target)).toBe(true);
  });
});

describe("removeEmptyDirs", () => {
  it("removes the emptied directories up to the root, the root kept", () => {
    const tree = made("tree");
    const day = made("tree", "p", "2025", "10", "09");
    file("tree", "p", "2025", "11", "a.jsonl");
    removeEmptyDirs(day, tree);
    expect(existsSync(join(tree, "p", "2025", "10"))).toBe(false);
    expect(existsSync(join(tree, "p", "2025", "11", "a.jsonl"))).toBe(true);
    const lone = made("tree", "q", "2025");
    removeEmptyDirs(join(lone, "10", "09"), tree);
    expect(existsSync(join(tree, "q"))).toBe(false);
    expect(existsSync(tree)).toBe(true);
    removeEmptyDirs(tree, tree);
    expect(existsSync(tree)).toBe(true);
  });

  it("removes every emptied directory under an empty root and keeps the root", () => {
    const tree = made("empty-tree");
    const leaf = made("empty-tree", "a", "b", "c");
    removeEmptyDirs(leaf, tree);
    expect(existsSync(join(tree, "a"))).toBe(false);
    expect(existsSync(tree)).toBe(true);
    removeEmptyDirs(tree, tree);
    expect(existsSync(tree)).toBe(true);
  });

  it("removes nothing when only one of start and root is absolute", () => {
    const tree = made("tree");
    const branch = made("tree", "p", "2025");
    removeEmptyDirs(relative(process.cwd(), branch), tree);
    expect(existsSync(branch)).toBe(true);
  });

  it("leaves a directory that only shares the beginning of the root's name", () => {
    const tree = made("tree");
    const other = made("tree-x", "p");
    removeEmptyDirs(other, tree);
    expect(existsSync(other)).toBe(true);
  });
});

describe("childDirs", () => {
  it("lists directories and links to them in the order of Python", () => {
    for (const name of ["a-b", "a", "B", "\u00e4", "2025"]) made("p", name);
    file("p", "a.jsonl");
    symlinkSync(join(root(), "p", "a"), join(root(), "p", "link"));
    symlinkSync(join(root(), "missing"), join(root(), "p", "dangling"));
    const project = join(root(), "p");
    expect(local(childDirs(project))).toEqual(
      ["p/2025", "p/B", "p/a", "p/a-b", "p/link", "p/\u00e4"],
    );
    expect(local(childDirs(project, /^\d{4}$/u))).toEqual(["p/2025"]);
    expect(childDirs(join(root(), "missing"))).toEqual([]);
    expect(childDirs(join(project, "a.jsonl"))).toEqual([]);
  });

  it("takes a name only when the pattern matches from its start", () => {
    for (const name of ["2025", "2025-x", "old-2025"]) made("p", name);
    const project = join(root(), "p");
    expect(local(childDirs(project, /2025/u))).toEqual(["p/2025", "p/2025-x"]);
    const global = /2025/gu;
    expect(local(childDirs(project, global))).toEqual(["p/2025", "p/2025-x"]);
    expect(local(childDirs(project, global))).toEqual(["p/2025", "p/2025-x"]);
  });

  it("gives month directories year by year", () => {
    for (const name of ["2025/10", "2025/02", "2024/12", "2024/1", "205/01", "x/01"]) {
      made("p", name);
    }
    file("p", "2025", "03");
    expect(local(monthDirs(join(root(), "p")))).toEqual(
      ["p/2024/12", "p/2025/02", "p/2025/10"],
    );
  });

  it.skipIf(ROOT)("reads a later year only when the search gets to it", () => {
    made("p", "2024", "12");
    const closed = made("p", "2025");
    chmodSync(closed, 0);
    try {
      const months = monthDirs(join(root(), "p"));
      const first = join(root(), "p", "2024", "12");
      expect(months.next()).toEqual({ done: false, value: first });
      expect(thrownCode(() => months.next())).toBe("EACCES");
    } finally {
      chmodSync(closed, 0o755);
    }
  });
});

describe("archiveFiles", () => {
  it("finds session files at any depth as rglob() of Python does", () => {
    const project = made("p");
    file("p", "2025", "10", "a.jsonl");
    file("p", "a-b", "x.jsonl");
    file("p", "a", "x.jsonl");
    file("p", ".hidden", ".h.jsonl");
    file("p", ".jsonl");
    file("p", "z.JSONL");
    file("p", "a.jsonl.copying");
    file("p", "dir.jsonl", "in.jsonl");
    const outside = file("outside", "o.jsonl");
    symlinkSync(outside, join(project, "link.jsonl"));
    symlinkSync(join(root(), "missing.jsonl"), join(project, "dangling.jsonl"));
    symlinkSync(dirname(outside), join(project, "linked"));
    expect(local(archiveFiles(project))).toEqual([
      "p/.hidden/.h.jsonl",
      "p/.jsonl",
      "p/2025/10/a.jsonl",
      "p/a/x.jsonl",
      "p/a-b/x.jsonl",
      "p/dir.jsonl/in.jsonl",
      "p/link.jsonl",
    ]);
  });

  it("follows a project directory that is a link", () => {
    file("real", "a.jsonl");
    symlinkSync(join(root(), "real"), join(root(), "p"));
    expect(local(archiveFiles(join(root(), "p")))).toEqual(["p/a.jsonl"]);
  });

  it("stops on a project directory that is missing or is a file", () => {
    const missing = join(root(), "missing");
    expect(() => archiveFiles(missing)).toThrow(
      `cannot list ${missing}: no such file or directory`,
    );
    const plain = file("plain.txt");
    expect(() => archiveFiles(plain)).toThrow(`cannot list ${plain}: not a directory`);
  });

  it.skipIf(ROOT)("stops on a directory it cannot list and a file it cannot stat", () => {
    file("p", "a.jsonl");
    const closed = made("p", "closed");
    file("p", "closed", "b.jsonl");
    chmodSync(closed, 0);
    const blind = made("q", "blind");
    file("q", "blind", "c.jsonl");
    chmodSync(blind, 0o444);
    try {
      // rglob() of Python skips the directory and hides its sessions.
      const message = `cannot list ${closed}: permission denied`;
      expect(() => archiveFiles(join(root(), "p"))).toThrow(message);
      expect(() => summaryFiles(join(root(), "p"))).toThrow(message);
      // rglob() lists the name, and is_file() of Python fails on it as well.
      expect(thrownCode(() => archiveFiles(join(root(), "q")))).toBe("EACCES");
    } finally {
      chmodSync(closed, 0o755);
      chmodSync(blind, 0o755);
    }
  });

  describe("when the entry types cannot be read", () => {
    it("stops on the directory, not skipping its subdirectories", () => {
      const project = made("p");
      file("p", "2025", "10", "summary.json");
      file("p", "2025", "a.jsonl");
      blind.paths.add(join(project, "2025"));
      const message = `cannot list ${join(project, "2025")}: permission denied`;
      expect(() => archiveFiles(project)).toThrow(message);
      expect(() => summaryFiles(project)).toThrow(message);
    });
  });
});

describe("summaryFiles", () => {
  it("finds summary.json of any type at any depth as rglob() of Python does", () => {
    const project = made("p");
    file("p", "summary.json");
    file("p", "2025", "10", "summary.json");
    file("p", ".old", "summary.json");
    file("p", "summary.json.tmp");
    made("p", "dir", "summary.json");
    symlinkSync(join(root(), "missing.json"), join(project, "2025", "summary.json"));
    const outside = file("outside", "summary.json");
    symlinkSync(dirname(outside), join(project, "linked"));
    expect(local(summaryFiles(project))).toEqual([
      "p/.old/summary.json",
      "p/2025/10/summary.json",
      "p/2025/summary.json",
      "p/dir/summary.json",
      "p/summary.json",
    ]);
  });

  it("stops on a project directory that is missing or is a file", () => {
    const missing = join(root(), "missing");
    expect(() => summaryFiles(missing)).toThrow(
      `cannot list ${missing}: no such file or directory`,
    );
    const plain = file("plain.txt");
    expect(() => summaryFiles(plain)).toThrow(`cannot list ${plain}: not a directory`);
  });
});
