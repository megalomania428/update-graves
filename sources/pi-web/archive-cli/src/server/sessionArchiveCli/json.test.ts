import { describe, expect, it } from "vitest";
import { readFixtures } from "./fixtures.testSupport.js";
import {
  decodeText,
  dropPath,
  getPath,
  loadObject,
  objectOf,
  putPath,
  sameJson,
  whole,
  withoutCookies,
  withoutSurrogates,
} from "./json.js";

// Functions that change their first argument: the fixture result is that argument
// after the call.
const MUTATING: Record<string, (...args: never[]) => void> = {
  put_path: putPath,
  drop_path: dropPath,
};
const FUNCTIONS: Record<string, (...args: never[]) => unknown> = {
  whole,
  object_of: objectOf,
  without_surrogates: withoutSurrogates,
  load_object: loadObject,
  decode_text: decodeText,
  get_path: getPath,
  same_json: sameJson,
  without_cookies: withoutCookies,
};

describe("JSON helpers", () => {
  it.each(readFixtures("json.jsonl"))("$fn matches Python for $args", (fixture) => {
    const mutating = MUTATING[fixture.fn];
    const fn = mutating ?? FUNCTIONS[fixture.fn];
    if (fn === undefined) throw new Error(`no function for ${fixture.fn}`);
    const args = structuredClone(fixture.args);
    const call = (): unknown => Reflect.apply(fn, undefined, args);
    if (fixture.error !== undefined) {
      expect(call).toThrow(TypeError);
      return;
    }
    const result = call();
    expect(mutating === undefined ? result : args[0]).toEqual(fixture.result);
  });

  it("leaves the data without cookies unchanged", () => {
    const data = {
      error: { data: { responseHeaders: { "Set-Cookie": "a=1", etag: "x" } } },
    };
    const cleaned = withoutCookies(data);
    expect(cleaned).toEqual({ error: { data: { responseHeaders: { etag: "x" } } } });
    expect(data.error.data.responseHeaders["Set-Cookie"]).toBe("a=1");
  });
});
