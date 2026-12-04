import type { ImageContent, TextContent, UserMessage } from "@earendil-works/pi-ai";
import type {
  CustomEntry,
  ModelChangeEntry,
  SessionMessageEntry,
} from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { readFixtures } from "./fixtures.testSupport.js";
import { getPath } from "./json.js";
import {
  assistantData,
  compactionPart,
  entriesOf,
  filePart,
  header,
  isStoredPart,
  message,
  messageRecords,
  NEW_YEAR,
  NEW_YEAR_MS,
  openedWriter,
  part,
  textPart,
  userData,
} from "./opencodeRows.testSupport.js";
import { OpencodeTranscript } from "./opencodeTranscript.js";
import type { OpencodeMessage } from "./opencodeValues.js";
import { restored } from "./restored.testSupport.js";
import { MESSAGE_RECORD, type WriterHeader } from "./sessionWriter.js";
import type { OpencodePart } from "./toolParts.js";

type Data = Readonly<Record<string, unknown>>;
type PartRow = readonly [string, Data, Data];
type MessageRow = readonly [string, number, Data, Data, readonly PartRow[]];
type Added = readonly [OpencodeMessage, readonly OpencodePart[]];

const PNG = "data:image/png;base64,QUJD";

// The adapter of tests/archive-golden/steps/s062_messages.py gives the result by the
// names of Python.
function transcript(first: WriterHeader, messages: readonly MessageRow[]): unknown {
  const { writer, lines } = openedWriter(first);
  const converter = new OpencodeTranscript(writer, undefined);
  for (const [messageId, created, data, columns, rows] of messages) {
    const parts = rows.map(([partId, partData, partColumns]) =>
      part(partId, partData, partColumns),
    );
    converter.add(message(messageId, created, data, columns), parts);
  }
  return { lines: lines.join("").split("\n"), message_count: writer.messageCount };
}

const FUNCTIONS: Record<string, (...args: never[]) => unknown> = { transcript };

// The entries of one session after the header.
function written(...added: readonly Added[]): unknown[] {
  const { writer, lines } = openedWriter(header("ses_t"));
  const converter = new OpencodeTranscript(writer, undefined);
  for (const [row, parts] of added) converter.add(row, parts);
  return entriesOf(lines).slice(1);
}

// The ids the entries of the session ses_t get in their order.
function firstIds(count: number): string[] {
  const { writer } = openedWriter(header("ses_t"));
  return Array.from({ length: count }, () => writer.add("custom", NEW_YEAR_MS, {}));
}

function texts(entry: unknown): unknown {
  return getPath(entry, ["message", "content"]);
}

describe("the pi entries of opencode user messages", () => {
  it.each(readFixtures("opencode-transcript.jsonl"))(
    "$fn matches Python, case %#",
    (fixture) => {
      const fn = FUNCTIONS[fixture.fn];
      if (fn === undefined) throw new Error(`no function for ${fixture.fn}`);
      expect(fixture.error).toBeUndefined();
      expect(Reflect.apply(fn, undefined, fixture.args)).toStrictEqual(fixture.result);
    },
  );

  it("writes the entries pi reads", () => {
    // satisfies checks the expected entries against the types of pi.
    const image = filePart(PNG, "image/png");
    const parts = [part("m1-p1", textPart("hi")), part("m1-p2", image)];
    const entries = written([message("m1", NEW_YEAR_MS, userData()), parts]);
    const [modelId = "", messageId = "", customId = ""] = firstIds(3);
    const content = [
      { type: "text", text: "hi" } satisfies TextContent,
      { type: "image", data: "QUJD", mimeType: "image/png" } satisfies ImageContent,
    ];
    const user = { role: "user", content, timestamp: NEW_YEAR_MS } satisfies UserMessage;
    const target = ["message", "content", 0, "text"];
    const moved = { from: ["text"], entry: messageId, to: target };
    const items = [
      { partID: "m1-p1", part: {}, data: { type: "text" }, moved: [moved] },
      { partID: "m1-p2", part: {}, data: image },
    ];
    const record = { messageID: "m1", message: {}, data: userData(), parts: items };
    const base = { timestamp: NEW_YEAR };
    expect(entries).toStrictEqual([
      {
        type: "model_change",
        id: modelId,
        parentId: null,
        ...base,
        provider: "p",
        modelId: "m1",
      } satisfies ModelChangeEntry,
      {
        type: "message",
        id: messageId,
        parentId: modelId,
        ...base,
        message: user,
      } satisfies SessionMessageEntry,
      {
        type: "custom",
        id: customId,
        parentId: messageId,
        ...base,
        customType: MESSAGE_RECORD,
        data: record,
      } satisfies CustomEntry,
    ]);
  });

  it("keeps an ignored text out of the user message", () => {
    // Decision q1-ignored: opencode shows such a text only to the user and keeps it from
    // the model, where the script makes a user text of it. A synthetic text goes to the
    // model in opencode and stays a user text. Decision A04: a model change is written for
    // such a message too, as for any user message.
    const hidden = { type: "text", text: "hidden", ignored: true };
    const synthetic = { type: "text", text: "auto", synthetic: true };
    const first = [part("m1-p1", textPart("shown")), part("m1-p2", hidden)];
    const entries = written(
      [message("m1", NEW_YEAR_MS, userData()), [...first, part("m1-p3", synthetic)]],
      [message("m2", NEW_YEAR_MS, userData("m2")), [part("m2-p1", hidden)]],
    );
    expect(entries.map((entry) => getPath(entry, ["type"]))).toStrictEqual([
      "model_change",
      "message",
      "custom",
      "model_change",
      "custom",
    ]);
    expect(texts(entries[1])).toStrictEqual([
      { type: "text", text: "shown" },
      { type: "text", text: "auto" },
    ]);
    const [firstRecord, secondRecord] = messageRecords(entries);
    expect(getPath(firstRecord, ["parts", 1])).toStrictEqual({
      partID: "m1-p2",
      part: {},
      data: hidden,
    });
    expect(getPath(secondRecord, ["parts"])).toStrictEqual([
      { partID: "m2-p1", part: {}, data: hidden },
    ]);
  });

  it("keeps inlined files out of the user message", () => {
    // Decision q1-plain: opencode gives the model the contents of a text file or a
    // directory as synthetic text parts and not the file itself, where the script adds a
    // note that the file was omitted. Other files keep their note.
    const read = { type: "text", text: "Called the Read tool", synthetic: true };
    const body = { type: "text", text: "body", synthetic: true };
    const plain = filePart("data:text/plain;base64,Ym9keQ==", "text/plain");
    const directory = filePart("file:///work/src", "application/x-directory");
    const pdf = filePart("data:application/pdf;base64,QUJD", "application/pdf");
    const rows = [read, body, plain, directory, pdf];
    const parts = rows.map((data, index) => part(`m1-p${String(index + 1)}`, data));
    const entries = written([message("m1", NEW_YEAR_MS, userData()), parts]);
    expect(texts(entries[1])).toStrictEqual([
      { type: "text", text: "Called the Read tool" },
      { type: "text", text: "body" },
      { type: "text", text: "[attachment application/pdf, 3 bytes omitted]" },
    ]);
    const [record] = messageRecords(entries);
    expect(getPath(record, ["parts", 2, "data"])).toStrictEqual(plain);
    expect(getPath(record, ["parts", 3, "data"])).toStrictEqual(directory);
  });

  it("refuses an assistant message until step 063", () => {
    // Decision q1-stub: the assistant leaves no entry and no model behind.
    const { writer, lines } = openedWriter(header("ses_t"));
    const converter = new OpencodeTranscript(writer, undefined);
    for (const data of [assistantData(), assistantData({ summary: true })]) {
      const reply = message("m1", NEW_YEAR_MS, data);
      expect(() => {
        converter.add(reply, [part("m1-p1", textPart("answer"))]);
      }).toThrow(new Error("not implemented yet: opencode assistant"));
    }
    expect(lines).toHaveLength(1);
    const next = message("m2", NEW_YEAR_MS, userData());
    converter.add(next, [part("m2-p1", textPart("go"))]);
    const types = entriesOf(lines).map((entry) => getPath(entry, ["type"]));
    expect(types).toStrictEqual(["session", "model_change", "message", "custom"]);
  });

  it("rebuilds the user rows of opencode from the session file", () => {
    // LosslessTest T:1504-1520 for the user messages m1 and m4: the custom entries with
    // the moved values give back every row as it was.
    const summary = { diffs: [{ file: "a.py", before: "x\n", after: "y\n" }] };
    const columns = { time_created: NEW_YEAR_MS, time_updated: NEW_YEAR_MS + 1 };
    const first = { ...userData(), summary };
    const image = filePart(PNG, "image/png");
    const rows: [string, Data, Data][] = [
      ["m1", first, columns],
      ["m4", userData(), columns],
    ];
    const parts: [string, Data, Data][][] = [
      [
        ["m1-p1", textPart("please"), columns],
        ["m1-p2", image, columns],
      ],
      [["m4-p1", compactionPart(), columns]],
    ];
    const entries = written(
      ...rows.map(([id, data, row], index): Added => [
        message(id, NEW_YEAR_MS, data, row),
        (parts[index] ?? []).map(([partId, partData, partRow]) =>
          part(partId, partData, partRow),
        ),
      ]),
    );
    const records = messageRecords(entries);
    const messages = records.map((record) => [
      record["messageID"],
      record["data"],
      record["message"],
    ]);
    expect(messages).toStrictEqual(rows);
    const rebuilt = records.map((record) => {
      const items = getPath(record, ["parts"]);
      if (!Array.isArray(items)) throw new Error("no parts");
      return items.map((item: unknown) => {
        if (!isStoredPart(item)) throw new Error("not a stored part");
        return [item.partID, restored(item, entries), item.part];
      });
    });
    expect(rebuilt).toStrictEqual(parts);
  });
});
