import { describe, expect, it } from "vitest";
import { readFixtures } from "./fixtures.testSupport.js";
import { fileDetails, patchDetails } from "./hunks.js";

const FUNCTIONS: Record<string, (...args: never[]) => unknown> = {
  patch_details: patchDetails,
  file_details: fileDetails,
};

describe("hunk diffs", () => {
  it.each(readFixtures("hunks.jsonl"))("$fn matches Python, case %#", (fixture) => {
    const fn = FUNCTIONS[fixture.fn];
    if (fn === undefined) throw new Error(`no function for ${fixture.fn}`);
    expect(fixture.error).toBeUndefined();
    // Strict: details without a changed line have no firstChangedLine key at all.
    // None of Python is undefined here.
    const expected = fixture.result === null ? undefined : fixture.result;
    expect(Reflect.apply(fn, undefined, fixture.args)).toStrictEqual(expected);
  });

  it("adds no empty line to a hunk short of its lines", () => {
    // The user chose not to repeat Python here: it shows the empty piece after the final
    // line break as one more context line, " 1 a\n 2 " and "-1 a\n 2 ".
    const short = "@@ -1,2 +1,2 @@\n a\n";
    expect(patchDetails(short)).toStrictEqual({ diff: " 1 a", patch: short });
    const crlf = "@@ -1,2 +1,1 @@\r\n-a\r\n";
    expect(patchDetails(crlf)).toStrictEqual({
      diff: "-1 a",
      patch: crlf,
      firstChangedLine: 1,
    });
  });

  it("differs from re of Python only on headers diff never writes", () => {
    // A difference of the environment: \d of Python takes any Unicode digit, so Python
    // reads this header and shows "-1 a\n+1 b".
    const patch = "@@ -\u0661,1 +\u0661,1 @@\n-a\n+b\n";
    expect(patchDetails(patch)).toStrictEqual({ diff: "", patch });
  });

  it("rounds line numbers past 2 ** 53 unlike int of Python", () => {
    // Python keeps starts and counts past 2 ** 53 exact, Number rounds them, so numbers
    // and width differ (16 digits in Python, 17 in TS for the second patch).
    const patch = "@@ -9007199254740993,1 +9007199254740993,1 @@\n-a\n+b\n";
    expect(patchDetails(patch)).toStrictEqual({
      diff: "-9007199254740992 a\n+9007199254740992 b",
      patch,
      firstChangedLine: 2 ** 53,
    });
    const counted = "@@ -1,9999999999999999 +1,9999999999999999 @@\n-a\n+b\n";
    expect(patchDetails(counted)).toStrictEqual({
      diff: "-                1 a\n+                1 b",
      patch: counted,
      firstChangedLine: 1,
    });
  });
});
