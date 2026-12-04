import type { TextContent, ThinkingContent } from "@earendil-works/pi-ai";
import { buildSessionContext, type SessionEntry } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { readFixtures } from "./fixtures.testSupport.js";
import { getPath, isObject } from "./json.js";
import {
  assistantData,
  compactionPart,
  entriesOf,
  header,
  isStoredPart,
  message,
  messageRecords,
  NEW_YEAR_MS,
  openedWriter,
  part,
  reasoningPart,
  stepPart,
  textPart,
  toolPart,
  userData,
} from "./opencodeRows.testSupport.js";
import { OpencodeTranscript } from "./opencodeTranscript.js";
import { opencodeError, type OpencodeMessage } from "./opencodeValues.js";
import { restored } from "./restored.testSupport.js";
import { PART_RECORD, type WriterHeader } from "./sessionWriter.js";
import type { OpencodePart, StoredPart } from "./toolParts.js";

type Data = Readonly<Record<string, unknown>>;
type PartRow = readonly [string, Data, Data];
type MessageRow = readonly [string, number, Data, Data, readonly PartRow[]];
type Added = readonly [OpencodeMessage, readonly OpencodePart[]];

// The adapter of tests/archive-golden/steps/s063_assistant.py gives the result by the
// names of Python. The writer is closed, so a held compaction is in the lines too.
function transcript(first: WriterHeader, messages: readonly MessageRow[]): unknown {
  const { writer, lines } = openedWriter(first);
  const converter = new OpencodeTranscript(writer, undefined);
  for (const [messageId, created, data, columns, rows] of messages) {
    const parts = rows.map(([partId, partData, partColumns]) =>
      part(partId, partData, partColumns),
    );
    converter.add(message(messageId, created, data, columns), parts);
  }
  writer.close();
  return { lines: lines.join("").split("\n"), message_count: writer.messageCount };
}

const TRANSCRIPT: (...args: never[]) => unknown = transcript;

// Objects as lists of their keys and values in order, so the order of keys counts.
function pairs(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item: unknown) => pairs(item));
  if (!isObject(value)) return value;
  return Object.entries(value).map(([key, item]) => [key, pairs(item)]);
}

// Python writes the float cost 1.0 where Node writes 1, so the lines compare by value.
function byValue(result: unknown): unknown {
  const lines = getPath(result, ["lines"]);
  if (!Array.isArray(lines)) throw new Error("no lines");
  const entries = lines.map((line: unknown): unknown =>
    typeof line === "string" && line !== "" ? pairs(JSON.parse(line)) : line,
  );
  return { entries, count: getPath(result, ["message_count"]) };
}

// The entries of one session after the header, with the writer closed.
function written(...added: readonly Added[]): unknown[] {
  const { writer, lines } = openedWriter(header("ses_t"));
  const converter = new OpencodeTranscript(writer, undefined);
  for (const [row, parts] of added) converter.add(row, parts);
  writer.close();
  return entriesOf(lines).slice(1);
}

// A message at a second of the new year with the parts <id>-p1, <id>-p2 and so on.
function row(messageId: string, second: number, data: Data, parts: Data[] = []): Added {
  return [
    message(messageId, NEW_YEAR_MS + second * 1000, data),
    parts.map((item, index) => part(`${messageId}-p${String(index + 1)}`, item)),
  ];
}

function ofType(entries: readonly unknown[], type: string): unknown[] {
  return entries.filter((entry) => getPath(entry, ["type"]) === type);
}

function messagesOf(entries: readonly unknown[], role: string): unknown[] {
  return ofType(entries, "message")
    .map((entry) => getPath(entry, ["message"]))
    .filter((item) => getPath(item, ["role"]) === role);
}

function isSessionEntry(value: unknown): value is SessionEntry {
  if (!isObject(value)) return false;
  return typeof value["type"] === "string" && typeof value["id"] === "string";
}

// A tool part of a message record waits in a custom entry of its own after its results,
// where Restored of T:422 takes it from.
function storedOf(item: unknown, entries: readonly unknown[]): StoredPart {
  if (getPath(item, ["record"]) !== PART_RECORD) {
    if (!isStoredPart(item)) throw new Error("not a stored part");
    return item;
  }
  const partId = getPath(item, ["partID"]);
  for (const entry of entries) {
    const data = getPath(entry, ["data"]);
    const own = getPath(data, ["partID"]) === partId;
    if (getPath(entry, ["customType"]) === PART_RECORD && own && isStoredPart(data)) {
      return data;
    }
  }
  throw new Error(`no part record for ${String(partId)}`);
}

describe("the pi entries of opencode assistant messages", () => {
  it.each(readFixtures("opencode-assistant.jsonl"))(
    "$fn matches Python, case %#",
    (fixture) => {
      expect(fixture.fn).toBe("transcript");
      expect(fixture.error).toBeUndefined();
      const result: unknown = Reflect.apply(TRANSCRIPT, undefined, fixture.args);
      expect(byValue(result)).toStrictEqual(byValue(fixture.result));
    },
  );

  it("writes the blocks in the order of the parts and the results after them", () => {
    // satisfies checks the expected blocks against the types of pi.
    const parts = [
      reasoningPart("plan"),
      textPart("first"),
      toolPart("bash", { command: "ls" }),
      textPart("then"),
      toolPart("read", { filePath: "/work/a.py" }),
    ];
    const entries = written(row("m1", 1, assistantData({ finish: "tool-calls" }), parts));
    expect(entries.map((entry) => getPath(entry, ["type"]))).toStrictEqual([
      "model_change",
      "message",
      "custom",
      "message",
      "custom",
      "message",
      "custom",
    ]);
    const [reply] = messagesOf(entries, "assistant");
    const content = getPath(reply, ["content"]);
    const thinking = { type: "thinking", thinking: "plan" } satisfies ThinkingContent;
    const text = { type: "text", text: "first" } satisfies TextContent;
    expect(getPath(content, [0])).toStrictEqual(thinking);
    expect(getPath(content, [1])).toStrictEqual(text);
    const kinds = [2, 3, 4].map((index) => getPath(content, [index, "type"]));
    expect(kinds).toStrictEqual(["toolCall", "text", "toolCall"]);
    expect(getPath(reply, ["stopReason"])).toBe("toolUse");
    const results = messagesOf(entries, "toolResult");
    const ids = results.map((result) => getPath(result, ["toolCallId"]));
    expect(ids).toStrictEqual(["call_bash", "call_read"]);
  });

  it("keeps the tool calls of a reply that stopped with an error", () => {
    // Decision q1-tools: pi drops a reply that stopped with an error or an abort before
    // the provider, but not the tool results after it, and the provider refuses results
    // without their calls. A reply with calls gets the stop reason toolUse and keeps its
    // error message, where the script keeps its stop reason; one without calls keeps it.
    // An empty reply stopped by the filter is a reply with an error by the README item.
    const aborted = { name: "MessageAbortedError", data: { message: "stopped" } };
    const failed = { name: "UnknownError", data: { message: "lost" } };
    const call = toolPart("bash", { command: "ls" });
    const cases: [Data, Data[], string][] = [
      [{ error: aborted }, [textPart("partial"), call], "toolUse"],
      [{ error: failed }, [call], "toolUse"],
      [{ finish: "content-filter" }, [textPart("cut"), call], "toolUse"],
      [{ error: aborted }, [textPart("partial")], "aborted"],
      [{ error: failed }, [textPart("partial")], "error"],
      [{ finish: "content-filter" }, [], "error"],
    ];
    for (const [fields, parts, stop] of cases) {
      const data = assistantData(fields);
      const entries = written(
        row("m1", 1, userData(), [textPart("go")]),
        row("m2", 2, data, parts),
      );
      const [reply] = messagesOf(entries, "assistant");
      expect(getPath(reply, ["stopReason"])).toBe(stop);
      expect(getPath(reply, ["errorMessage"])).toBe(opencodeError(data));
      const results = messagesOf(entries, "toolResult");
      const ids = results.map((result) => getPath(result, ["toolCallId"]));
      expect(ids).toStrictEqual(stop === "toolUse" ? ["call_bash"] : []);
      const content = getPath(reply, ["content"]);
      const blocks = Array.isArray(content) ? content : [];
      const calls = blocks.flatMap((_, index) =>
        getPath(content, [index, "type"]) === "toolCall"
          ? [getPath(content, [index, "id"])]
          : [],
      );
      expect(calls).toStrictEqual(ids);
      if (parts.length === 0) {
        expect(content).toStrictEqual([]);
      }
    }
  });

  it("keeps a summary with an error an ordinary reply", () => {
    // Decision q2-summary: opencode takes a summary with an error for a failed compaction
    // even with a text and keeps the whole history, where the script compacts. The
    // compaction waiting for the summary is used up all the same, so the next summary
    // has no tail and points to itself.
    const error = { name: "MessageAbortedError", data: { message: "stopped" } };
    const half = assistantData({ summary: true, error });
    const entries = written(
      row("m1", 1, userData(), [textPart("first")]),
      row("cu", 2, userData(), [compactionPart("m1")]),
      row("cs", 3, half, [textPart("half"), stepPart(1, 1, 0)]),
      row("cs2", 4, assistantData({ summary: true }), [textPart("whole")]),
    );
    const [reply] = messagesOf(entries, "assistant");
    expect(getPath(reply, ["content"])).toStrictEqual([{ type: "text", text: "half" }]);
    expect(getPath(reply, ["stopReason"])).toBe("aborted");
    expect(getPath(reply, ["errorMessage"])).toBe(opencodeError(half));
    const compactions = ofType(entries, "compaction");
    expect(compactions).toHaveLength(1);
    const [compaction] = compactions;
    expect(getPath(compaction, ["summary"])).toBe("whole");
    const self = getPath(compaction, ["id"]);
    expect(getPath(compaction, ["firstKeptEntryId"])).toBe(self);
  });

  it("leaves the custom entries out of the context of pi", () => {
    // CompactionTailTest T:886-904 with the context buildSessionContext of pi builds.
    const summary = [textPart("the summary"), stepPart(1, 1, 0.1)];
    const entries = written(
      row("m1", 10, userData(), [textPart("first")]),
      row("m2", 11, assistantData(), [textPart("answer")]),
      row("m3", 12, userData(), [textPart("second")]),
      row("m4", 13, assistantData(), [textPart("tail"), stepPart(1, 1, 0)]),
      row("cu", 20, userData(), [compactionPart("m4")]),
      row("cs", 21, assistantData({ summary: true }), summary),
      row("m5", 30, userData(), [textPart("after")]),
    );
    expect(ofType(entries, "custom")).not.toHaveLength(0);
    const [compaction] = ofType(entries, "compaction");
    const keptId = getPath(compaction, ["firstKeptEntryId"]);
    const kept = entries.find((entry) => getPath(entry, ["id"]) === keptId);
    expect(getPath(kept, ["type"])).toBe("message");
    const context = buildSessionContext(entries.filter(isSessionEntry));
    const seen = context.messages.map((item) =>
      getPath(item, ["role"]) === "compactionSummary"
        ? getPath(item, ["summary"])
        : getPath(item, ["content", 0, "text"]),
    );
    expect(seen).toStrictEqual(["the summary", "tail", "after"]);
  });

  it("rebuilds the assistant rows of opencode from the session file", () => {
    // LosslessTest T:1504-1529 for the replies: the custom entries with the moved values
    // give back every part, a tool part from its own record, and an API error loses
    // only its cookie.
    const columns = { time_created: NEW_YEAR_MS, time_updated: NEW_YEAR_MS + 1 };
    const headers = { "Set-Cookie": "_cfuvid=1", "request-id": "req_1" };
    const failure = (responseHeaders: Data): Data => ({
      name: "APIError",
      data: { message: "bad gateway", responseHeaders },
    });
    const calls = [
      reasoningPart("plan"),
      textPart("calling"),
      toolPart("bash", { command: "ls" }),
      stepPart(2, 1, 0),
    ];
    const rows: [string, Data, Data[]][] = [
      ["m1", userData(), [textPart("go")]],
      ["m2", assistantData({ finish: "tool-calls" }), calls],
      ["m3", assistantData({ error: failure(headers) }), [stepPart(1, 1, 0)]],
      ["m4", userData(), [compactionPart()]],
      ["m5", assistantData({ summary: true }), [textPart("brief"), reasoningPart("why")]],
    ];
    const entries = written(
      ...rows.map(([id, data, parts], index): Added => [
        message(id, NEW_YEAR_MS + index, data, columns),
        parts.map((item, at) => part(`${id}-p${String(at + 1)}`, item, columns)),
      ]),
    );
    const records = messageRecords(entries);
    const cookieless = assistantData({ error: failure({ "request-id": "req_1" }) });
    const messages = rows.map(([id, data]) => [id, id === "m3" ? cookieless : data]);
    expect(records.map((record) => [record["messageID"], record["data"]])).toStrictEqual(
      messages,
    );
    const rebuilt = records.map((record) => {
      const items = getPath(record, ["parts"]);
      if (!Array.isArray(items)) throw new Error("no parts");
      return items.map((item: unknown) => restored(storedOf(item, entries), entries));
    });
    expect(rebuilt).toStrictEqual(rows.map(([, , parts]) => parts));
  });
});
