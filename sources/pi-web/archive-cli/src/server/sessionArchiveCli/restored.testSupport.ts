import { getPath, MISSING, putPath } from "./json.js";
import type { StoredPart } from "./toolParts.js";

// Restored of the Python tests, T:386-433: each moved value of a stored part comes back
// from the pi entry with its id. The script itself never reads moved values back.
export function restored(
  part: StoredPart,
  entries: readonly unknown[],
): Record<string, unknown> {
  const data = structuredClone(part.data);
  for (const item of part.moved ?? []) {
    const entry = entries.find((each) => getPath(each, ["id"]) === item.entry);
    if (entry === undefined) throw new Error(`no entry ${item.entry}`);
    const value = getPath(entry, item.to);
    if (value === MISSING) throw new Error(`no value at ${item.to.join(".")}`);
    putPath(data, item.from, value);
  }
  return data;
}
