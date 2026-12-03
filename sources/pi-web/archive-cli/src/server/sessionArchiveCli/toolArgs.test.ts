import { describe, expect, it } from "vitest";
import { readFixtures } from "./fixtures.testSupport.js";
import { objectOf } from "./json.js";
import { attachmentBlock, PiArguments } from "./toolArgs.js";

// The fields of PiArguments, as the adapter of tests/archive-golden/steps writes them.
// None of Python is null in the fixtures and undefined here.
function piArguments(
  tool: string,
  given: Readonly<Record<string, unknown>>,
  output: unknown,
  version: string | null,
): unknown {
  const made = new PiArguments(tool, given, output, version ?? undefined);
  return { name: made.name, values: made.values, kept: made.kept };
}

const FUNCTIONS: Record<string, (...args: never[]) => unknown> = {
  pi_arguments: piArguments,
  attachment_block: attachmentBlock,
};

function offsetOf(given: Readonly<Record<string, unknown>>, version: string): unknown {
  return new PiArguments("read", given, undefined, version).values["offset"];
}

function note(text: string): unknown {
  return { type: "text", text };
}

describe("tool arguments and attachments", () => {
  it.each(readFixtures("tool-args.jsonl"))("$fn matches Python, case %#", (fixture) => {
    const fn = FUNCTIONS[fixture.fn];
    if (fn === undefined) throw new Error(`no function for ${fixture.fn}`);
    expect(fixture.error).toBeUndefined();
    expect(Reflect.apply(fn, undefined, fixture.args)).toStrictEqual(fixture.result);
  });

  it("counts the reads of preview builds from one", () => {
    // The user chose not to repeat Python here (q1-preview): it takes 0.0.0-<channel>-
    // <stamp> for a version up to 1.1.59 and gives 11 and 1. Releases before 1.0 count
    // from 0 as in Python.
    const preview = "0.0.0-dev-202601010101";
    expect(offsetOf({ offset: 10 }, preview)).toBe(10);
    expect(offsetOf({ offset: 0 }, preview)).toBe(1);
    expect(offsetOf({ offset: 10 }, "0.1.0")).toBe(11);
    expect(offsetOf({ offset: 10 }, "0.0.1")).toBe(11);
  });

  it("gives the decoded size of base64 with line breaks, spaces and escapes", () => {
    // The user chose not to repeat Python here (q2-b64-size): it counts the characters
    // and gives 5, 5 and 9 bytes.
    for (const payload of ["QUJD\nRA==", "QUJD RA==", "QUJDRA%3D%3D"]) {
      const url = `data:application/pdf;base64,${payload}`;
      expect(attachmentBlock({ mime: "application/pdf", url })).toStrictEqual(
        note("[attachment application/pdf, 4 bytes omitted]"),
      );
    }
  });

  it("takes the data scheme and the base64 mark in any case", () => {
    // The user chose not to repeat Python here (q3-case): it gives "[attachment
    // application/octet-stream, linked file omitted]" for the first URL and
    // "[attachment image/png, 4 bytes omitted]" for the second.
    expect(attachmentBlock({ url: "DATA:application/pdf;base64,QUJD" })).toStrictEqual(
      note("[attachment application/pdf, 3 bytes omitted]"),
    );
    expect(attachmentBlock({ url: "data:image/png;BASE64,QUJD" })).toStrictEqual({
      type: "image",
      data: "QUJD",
      mimeType: "image/png",
    });
  });

  it("differs from Python only on forms opencode does not write", () => {
    // Differences of the environment. JSON.parse reads 10.0 as the integer 10, Python
    // keeps a float and does not shift it.
    const float = objectOf(JSON.parse('{"offset": 10.0}'));
    expect(new PiArguments("read", float, "<file>", undefined).values["offset"]).toBe(11);
    // \d of Python takes any Unicode digit, so Python reads 1.1.59 here and gives 11.
    expect(offsetOf({ offset: 10 }, "\u0661.\u0661.\u0665\u0669")).toBe(10);
    // An object lists keys that are integers first, a dict of Python keeps the order of
    // writing, so its kept starts with "b".
    const mixed = objectOf(JSON.parse('{"b": 1, "2": 2}'));
    expect(new PiArguments("mcp_x", mixed, undefined, undefined).kept).toStrictEqual([
      ["2", ["2"]],
      ["b", ["b"]],
    ]);
    // trim() drops U+FEFF, strip() of Python keeps it, so Python gives "[attachment
    // \uFEFFimage/png, 3 bytes omitted]".
    expect(attachmentBlock({ url: "data:\uFEFFimage/png;base64,QUJD" })).toStrictEqual({
      type: "image",
      data: "QUJD",
      mimeType: "image/png",
    });
  });
});
