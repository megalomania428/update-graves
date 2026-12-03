import { describe, expect, it } from "vitest";
import { normalizedText, textDetails } from "./diffText.js";
import { readFixtures } from "./fixtures.testSupport.js";

const FUNCTIONS: Record<string, (...args: never[]) => unknown> = {
  normalized_text: normalizedText,
  text_details: textDetails,
};

describe("text diffs", () => {
  // The arguments are long texts, so a test is named by its function and fixture index.
  it.each(readFixtures("diff-text.jsonl"))("$fn matches Python, case %#", (fixture) => {
    const fn = FUNCTIONS[fixture.fn];
    if (fn === undefined) throw new Error(`no function for ${fixture.fn}`);
    expect(fixture.error).toBeUndefined();
    // Strict: details without a changed line have no firstChangedLine key at all.
    expect(Reflect.apply(fn, undefined, fixture.args)).toStrictEqual(fixture.result);
  });
});
