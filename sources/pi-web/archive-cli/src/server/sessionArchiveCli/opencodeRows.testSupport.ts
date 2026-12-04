import { isObject } from "./json.js";
import { OpencodeMessage } from "./opencodeValues.js";
import { MESSAGE_RECORD, PiSessionWriter, type WriterHeader } from "./sessionWriter.js";
import type { OpencodePart, StoredPart } from "./toolParts.js";

type Data = Readonly<Record<string, unknown>>;

// 2026-01-01T00:00:00.000Z
export const NEW_YEAR_MS = 1_767_225_600_000;
export const NEW_YEAR = "2026-01-01T00:00:00.000Z";
const DECODER = new TextDecoder("utf-8", { fatal: true });

// The rows of opencode messages and parts in memory, as the helpers of the Python tests
// T:193-301 build them.
export function textPart(text: string): Data {
  return { type: "text", text };
}

export function filePart(url: string, mime: string): Data {
  return { type: "file", mime, url };
}

export function reasoningPart(text: string): Data {
  return { type: "reasoning", text };
}

// The start of the tail opencode keeps, as in CompactionTailTest T:797-814.
export function compactionPart(tail?: string): Data {
  return tail === undefined
    ? { type: "compaction", auto: true }
    : { type: "compaction", auto: true, tail_start_id: tail };
}

export function stepPart(
  input: number,
  output: number,
  cost: number,
  reasoning = 0,
): Data {
  return {
    type: "step-finish",
    cost,
    tokens: { input, output, reasoning, cache: { read: 0, write: 0 } },
  };
}

// A completed opencode tool part.
export function toolPart(name: string, given: Data): Data {
  return {
    type: "tool",
    callID: `call_${name}`,
    tool: name,
    state: {
      status: "completed",
      input: given,
      title: name,
      metadata: { truncated: false },
      time: { start: NEW_YEAR_MS + 50, end: NEW_YEAR_MS + 60 },
      output: "done",
    },
  };
}

export function userData(model = "m1"): Data {
  return { role: "user", model: { providerID: "p", modelID: model } };
}

export function assistantData(fields: Data = {}): Data {
  return { role: "assistant", providerID: "p", modelID: "m1", ...fields };
}

export function message(
  messageId: string,
  created: number,
  data: Data,
  columns: Data = {},
): OpencodeMessage {
  return new OpencodeMessage({ messageId, created, data, columns });
}

export function part(partId: string, data: Data, columns: Data = {}): OpencodePart {
  return { partId, data, columns };
}

export function header(id: string): WriterHeader {
  return { type: "session", version: 3, id, timestamp: NEW_YEAR, cwd: "/work" };
}

// A writer whose sink keeps the text of each line it gets, with its line feed.
export function openedWriter(first: WriterHeader): {
  writer: PiSessionWriter;
  lines: string[];
} {
  const lines: string[] = [];
  const sink = (bytes: Uint8Array): void => {
    lines.push(DECODER.decode(bytes));
  };
  return { writer: new PiSessionWriter(sink, first, []), lines };
}

export function entriesOf(lines: readonly string[]): unknown[] {
  return lines.map((line): unknown => JSON.parse(line));
}

// The data of the opencode-import.message entries in the order of the file.
export function messageRecords(entries: readonly unknown[]): Record<string, unknown>[] {
  return entries.flatMap((entry) =>
    isObject(entry) && entry["customType"] === MESSAGE_RECORD && isObject(entry["data"])
      ? [entry["data"]]
      : [],
  );
}

// A part of a message record as restored() takes it.
export function isStoredPart(value: unknown): value is StoredPart {
  return (
    isObject(value) &&
    typeof value["partID"] === "string" &&
    isObject(value["part"]) &&
    isObject(value["data"]) &&
    (value["moved"] === undefined || Array.isArray(value["moved"]))
  );
}
