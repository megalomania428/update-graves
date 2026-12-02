import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  MONTH_DIR_PATTERN,
  SESSION_FILE_TIME_PATTERN,
  SUMMARY_FILE_NAME,
  SUMMARY_VERSION,
  UUID_V7_PATTERN,
  YEAR_DIR_PATTERN,
} from "../sessions/sessionArchiveStore.js";
import {
  absolute,
  canonicalCwd,
  comparePaths,
  exists,
  FLAT_DIR_NAME,
  INDEX_NAME,
  isDir,
  isFile,
  MS_PER_SECOND,
  NS_PER_MS,
  PLACED,
  projectDirName,
  PROJECTS_NAME,
  textOf,
} from "./common.js";
import { readFixtures } from "./fixtures.testSupport.js";
import { isObject } from "./json.js";

const FUNCTIONS: Record<string, (...args: never[]) => unknown> = {
  canonical_cwd: canonicalCwd,
  project_dir_name: projectDirName,
  text_of: textOf,
};
const UUID = "019a1b2c-3d4e-7f60-8a7b-9c0d1e2f3a4b";

let dir: string | undefined;

afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function tempDir(): string {
  dir = mkdtempSync(join(tmpdir(), "pi-web-archive-common-"));
  return dir;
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

describe("shared helpers", () => {
  it.each(readFixtures("common.jsonl"))("$fn matches Python for $args", (fixture) => {
    const fn = FUNCTIONS[fixture.fn];
    if (fn === undefined) throw new Error(`no function for ${fixture.fn}`);
    const call = (): unknown => Reflect.apply(fn, undefined, fixture.args);
    expect(fixture.error).toBeUndefined();
    // None of Python is undefined here.
    expect(call()).toEqual(fixture.result === null ? undefined : fixture.result);
  });

  it("keeps the names and numbers of the Python script", () => {
    expect(INDEX_NAME).toBe("archived-sessions.json");
    expect(FLAT_DIR_NAME).toBe("archived-sessions");
    expect(PROJECTS_NAME).toBe("projects.json");
    expect(SUMMARY_FILE_NAME).toBe("summary.json");
    expect(SUMMARY_VERSION).toBe(1);
    expect(PLACED).toEqual(new Set(["moved", "present"]));
    expect(MS_PER_SECOND).toBe(1000);
    expect(NS_PER_MS).toBe(1_000_000n);
  });

  it("reads ids, file names and tree dirs with the patterns of the daemon", () => {
    expect(UUID_V7_PATTERN.test(UUID)).toBe(true);
    expect(UUID_V7_PATTERN.test(UUID.toUpperCase())).toBe(true);
    expect(UUID_V7_PATTERN.test(UUID.replace("-7f60-", "-4f60-"))).toBe(false);
    const name = "2026-01-02T03-04-05-678Z_x.jsonl";
    const parts = ["2026", "01", "02", "03", "04", "05", "678"];
    expect(SESSION_FILE_TIME_PATTERN.exec(name)?.slice(1)).toEqual(parts);
    expect(YEAR_DIR_PATTERN.test("2026")).toBe(true);
    expect(YEAR_DIR_PATTERN.test("202")).toBe(false);
    expect(MONTH_DIR_PATTERN.test("01")).toBe(true);
    expect(MONTH_DIR_PATTERN.test("1")).toBe(false);
  });

  it("differs from re of Python only on names pi and pi-web never write", () => {
    // A difference of the environment: \d of Python takes any Unicode digit and its $
    // matches before a final newline, JavaScript takes neither.
    expect(YEAR_DIR_PATTERN.test("\u0662\u0660\u0662\u0666")).toBe(false);
    expect(MONTH_DIR_PATTERN.test("01\n")).toBe(false);
    expect(UUID_V7_PATTERN.test(`${UUID}\n`)).toBe(false);
  });

  it("makes paths absolute against the cwd of the command", () => {
    expect(absolute("/work", "data")).toBe("/work/data");
    expect(absolute("/work", "../data/./x")).toBe("/data/x");
    expect(absolute("/work", "/data//x/")).toBe("/data/x");
    // A difference of the environment: Python keeps "//data", the same directory.
    expect(absolute("/work", "//data")).toBe("/data");
  });

  it("orders paths as sorted() of Python orders Path objects", () => {
    expect(["a-b", "a/b", "a"].sort(comparePaths)).toEqual(["a", "a/b", "a-b"]);
    expect(["/a-b", "/a/b", "/a"].sort(comparePaths)).toEqual(["/a", "/a/b", "/a-b"]);
    expect(["b", "/b", "/a"].sort(comparePaths)).toEqual(["/a", "/b", "b"]);
    const astral = ["/p/\u{1F600}", "/p/\uFFFF"].sort(comparePaths);
    expect(astral).toEqual(["/p/\uFFFF", "/p/\u{1F600}"]);
    const unpaired = ["/p/\uE000", "/p/\uD800"].sort(comparePaths);
    expect(unpaired).toEqual(["/p/\uD800", "/p/\uE000"]);
    expect(["a/.x", "a/./b"].sort(comparePaths)).toEqual(["a/.x", "a/./b"]);
    expect(["a/b-c", "a//b/"].sort(comparePaths)).toEqual(["a//b/", "a/b-c"]);
    expect(["/a", "//a", "///b"].sort(comparePaths)).toEqual(["//a", "/a", "///b"]);
    expect(comparePaths("/a/b", "/a/b")).toBe(0);
    expect(comparePaths("a//b/", "a/b")).toBe(0);
    expect(comparePaths("/a/./b", "/a/b")).toBe(0);
    expect(comparePaths("", ".")).toBe(0);
  });

  it("takes only missing paths for missing files, as pathlib of Python 3.13", () => {
    const root = tempDir();
    const file = join(root, "file");
    const sub = join(root, "dir");
    writeFileSync(file, "x");
    mkdirSync(sub);
    symlinkSync("loop", join(root, "loop"));
    expect([exists(file), isFile(file), isDir(file)]).toEqual([true, true, false]);
    expect([exists(sub), isFile(sub), isDir(sub)]).toEqual([true, false, true]);
    const missing = [
      join(root, "missing"),
      join(file, "x"),
      join(root, "loop"),
      join(root, "a\0b"),
    ];
    for (const path of missing) {
      expect([exists(path), isFile(path), isDir(path)]).toEqual([false, false, false]);
    }
    // Path("") of Python is the current directory.
    expect([exists(""), isFile(""), isDir("")]).toEqual([true, false, true]);
    const long = join(root, "n".repeat(300));
    expect(thrownCode(() => exists(long))).toBe("ENAMETOOLONG");
  });

  it("normalizes paths before stat, as pathlib of Python 3.13", () => {
    const root = tempDir();
    const file = join(root, "file");
    const sub = join(root, "dir");
    writeFileSync(file, "x");
    mkdirSync(sub);
    const kinds = (path: string): boolean[] => [exists(path), isFile(path), isDir(path)];
    for (const path of [`${file}/`, `${file}/.`, `${file}/./`, `${root}//file`]) {
      expect(kinds(path), path).toEqual([true, true, false]);
    }
    for (const path of [`${sub}/`, `${sub}/.`, `${sub}/./`, `${root}//dir`]) {
      expect(kinds(path), path).toEqual([true, false, true]);
    }
    // Python does not fold "..": a missing directory before it stops the lookup.
    expect(kinds(`${root}/missing/../file/.`)).toEqual([false, false, false]);
    expect(kinds(`${root}/dir/../file`)).toEqual([true, true, false]);
  });

  it.skipIf(process.getuid?.() === 0)("stops on a directory it may not search", () => {
    const closed = join(tempDir(), "closed");
    mkdirSync(closed);
    chmodSync(closed, 0);
    try {
      const inside = join(closed, "x");
      expect(thrownCode(() => exists(inside))).toBe("EACCES");
      expect(thrownCode(() => isFile(inside))).toBe("EACCES");
      expect(thrownCode(() => isDir(inside))).toBe("EACCES");
    } finally {
      chmodSync(closed, 0o700);
    }
  });
});
