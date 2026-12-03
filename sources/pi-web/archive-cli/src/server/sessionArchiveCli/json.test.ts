import { describe, expect, it } from "vitest";
import { readFixtures } from "./fixtures.testSupport.js";
import {
  decodeText,
  dropPath,
  getPath,
  isObject,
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

  it("writes a key named __proto__ as a key", () => {
    // Tool inputs of opencode may hold such a key, and a plain assignment would set the
    // prototype instead.
    const end: Record<string, unknown> = {};
    putPath(end, ["__proto__"], 1);
    expect(JSON.stringify(end)).toBe('{"__proto__":1}');
    expect(Object.getPrototypeOf(end)).toBe(Object.prototype);
    const middle: Record<string, unknown> = {};
    putPath(middle, ["a", "__proto__", "b"], 2);
    expect(JSON.stringify(middle)).toBe('{"a":{"__proto__":{"b":2}}}');
    expect(Object.getPrototypeOf(middle["a"])).toBe(Object.prototype);
    // An own key of that name, as JSON.parse makes it, is followed and replaced in place.
    const parsed = objectOf(JSON.parse('{"__proto__": {"x": 1}, "y": 0}'));
    putPath(parsed, ["__proto__", "b"], 3);
    expect(JSON.stringify(parsed)).toBe('{"__proto__":{"x":1,"b":3},"y":0}');
    putPath(parsed, ["__proto__"], 4);
    expect(JSON.stringify(parsed)).toBe('{"__proto__":4,"y":0}');
  });

  it("drops a key that putPath wrote, __proto__ included", () => {
    for (const key of ["__proto__", "plain"]) {
      const root: Record<string, unknown> = {};
      putPath(root, [key], 1);
      expect(Object.hasOwn(root, key)).toBe(true);
      dropPath(root, [key]);
      expect(Object.hasOwn(root, key)).toBe(false);
      const deep: Record<string, unknown> = {};
      putPath(deep, ["a", key], 1);
      expect(isObject(deep["a"])).toBe(true);
      expect(Object.hasOwn(objectOf(deep["a"]), key)).toBe(true);
      dropPath(deep, ["a", key]);
      expect(isObject(deep["a"])).toBe(true);
      expect(Object.hasOwn(objectOf(deep["a"]), key)).toBe(false);
    }
  });
});
