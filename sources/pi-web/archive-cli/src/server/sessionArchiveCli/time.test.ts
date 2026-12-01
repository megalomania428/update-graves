import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readFixtures } from "./fixtures.testSupport.js";
import { isoMs, laterStamp, mtimeIso, nowIso, parseIsoMs } from "./time.js";

const FUNCTIONS: Record<string, (...args: never[]) => unknown> = {
  iso_ms: isoMs,
  parse_iso_ms: parseIsoMs,
  later_stamp: laterStamp,
};

let dir: string | undefined;

afterEach(async () => {
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("time helpers", () => {
  it.each(readFixtures("time.jsonl"))("$fn matches Python for $args", (fixture) => {
    const fn = FUNCTIONS[fixture.fn];
    if (fn === undefined) throw new Error(`no function for ${fixture.fn}`);
    const call = (): unknown =>
      Reflect.apply(fn, undefined, fixture.args.map(fromPython));
    if (fixture.error === undefined) expect(call()).toEqual(fromPython(fixture.result));
    else expect(call).toThrow(RangeError);
  });

  it.each([
    "2026-01-02 03:04:05.678Z",
    "2026-01-02T03:04:05Z",
    "2026-01-02T03:04:05.678+00:00",
    "2026-01-02T03:04:05.678123Z",
    "2026-01-02T03:04:05.678z",
    "2026-01-02T03:04:05.67Z",
  ])("reads no time from the other form %j", (stamp) => {
    expect(parseIsoMs(stamp)).toBeUndefined();
  });

  it("formats the mtime of a file and the current time", async () => {
    dir = await mkdtemp(join(tmpdir(), "pi-web-archive-time-test-"));
    const path = join(dir, "session.jsonl");
    await writeFile(path, "", "utf8");
    await utimes(path, 1_760_000_000.5, 1_760_000_000.5);
    expect(mtimeIso(path)).toBe("2025-10-09T08:53:20.500Z");
    expect(nowIso()).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u);
  });
});

// None of Python is undefined here.
function fromPython(value: unknown): unknown {
  return value === null ? undefined : value;
}
