import { getPath, MISSING, objectOf, putPath } from "./json.js";
import { isStoredPart } from "./opencodeRows.testSupport.js";
import {
  EVENT_RECORD,
  MESSAGE_RECORD,
  PART_RECORD,
  SESSION_RECORD,
} from "./sessionWriter.js";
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

// The opencode rows Restored of T:386-433 rebuilds from the entries of a whole session
// file, the header first.
export interface RestoredRows {
  readonly session: unknown;
  readonly events: unknown[];
  readonly messages: Record<string, unknown>[];
  readonly parts: Record<string, unknown>[];
}

export function restoredRows(entries: readonly unknown[]): RestoredRows {
  const sessionId = getPath(entries[0], ["id"]);
  const dataOf = (customType: string): unknown[] =>
    entries
      .filter((entry) => getPath(entry, ["type"]) === "custom")
      .filter((entry) => getPath(entry, ["customType"]) === customType)
      .map((entry) => getPath(entry, ["data"]));
  const stored = new Map<unknown, StoredPart>();
  for (const data of dataOf(PART_RECORD)) {
    if (isStoredPart(data)) stored.set(data.partID, data);
  }
  const messages: Record<string, unknown>[] = [];
  const parts: Record<string, unknown>[] = [];
  for (const record of dataOf(MESSAGE_RECORD)) {
    const messageId = getPath(record, ["messageID"]);
    const columns = objectOf(getPath(record, ["message"]));
    const data = getPath(record, ["data"]);
    messages.push({ id: messageId, session_id: sessionId, ...columns, data });
    const items = getPath(record, ["parts"]);
    if (!Array.isArray(items)) throw new Error(`no parts in ${String(messageId)}`);
    const list: readonly unknown[] = items;
    for (const item of list) {
      // A part with a record key waits in a custom entry of its own, T:422.
      const own = getPath(item, ["record"]) === MISSING ? item : undefined;
      const part = own ?? stored.get(getPath(item, ["partID"]));
      if (!isStoredPart(part)) throw new Error(`no stored part in ${String(messageId)}`);
      const row = { message_id: messageId, session_id: sessionId, ...part.part };
      parts.push({ id: part.partID, ...row, data: restored(part, entries) });
    }
  }
  const session = dataOf(SESSION_RECORD)[0];
  const events = dataOf(EVENT_RECORD).map((data) => getPath(data, ["row"]));
  return { session, events, messages, parts };
}
