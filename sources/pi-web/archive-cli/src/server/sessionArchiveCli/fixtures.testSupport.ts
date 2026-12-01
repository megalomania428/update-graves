import { readFileSync } from "node:fs";
import { isObject, MISSING } from "./json.js";

// One call of a Python function with its result, as tests/archive-golden/fixtures.py
// of the recipe wrote it: "error" names the exception the call raised.
export interface Fixture {
  readonly fn: string;
  readonly args: unknown[];
  readonly result: unknown;
  readonly error: string | undefined;
}

export function readFixtures(name: string): Fixture[] {
  const text = readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const value = decode(JSON.parse(line));
      if (
        !isObject(value) ||
        typeof value["fn"] !== "string" ||
        !Array.isArray(value["args"])
      ) {
        throw new Error(`bad fixture line in ${name}: ${line}`);
      }
      const error = value["error"];
      return {
        fn: value["fn"],
        args: value["args"],
        result: value["result"],
        error: typeof error === "string" ? error : undefined,
      };
    });
}

// Values JSON cannot hold are tagged: {"$missing": true} for MISSING and
// {"$bytes": "<hex>"} for bytes.
function decode(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => decode(item));
  if (!isObject(value)) return value;
  if (value["$missing"] === true) return MISSING;
  const bytes = value["$bytes"];
  if (typeof bytes === "string") return Uint8Array.from(Buffer.from(bytes, "hex"));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, decode(item)]),
  );
}
