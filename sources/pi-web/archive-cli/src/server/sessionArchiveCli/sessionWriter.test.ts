import type { UserMessage } from "@earendil-works/pi-ai";
import type {
  CompactionEntry,
  CustomEntry,
  ModelChangeEntry,
  SessionHeader,
  SessionInfoEntry,
  SessionMessageEntry,
} from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { readFixtures } from "./fixtures.testSupport.js";
import { OpencodeMessage } from "./opencodeValues.js";
import {
  EVENT_RECORD,
  MESSAGE_RECORD,
  messageRecord,
  PART_RECORD,
  PiSessionWriter,
  RECORD_PREFIX,
  SESSION_RECORD,
  type WriterHeader,
} from "./sessionWriter.js";

type Data = Readonly<Record<string, unknown>>;
type Operation =
  | readonly ["add", string, number, Data]
  | readonly ["carry", Data]
  | readonly ["close"];

// 2026-01-01T00:00:00.000Z
const NEW_YEAR_MS = 1_767_225_600_000;
const NEW_YEAR = "2026-01-01T00:00:00.000Z";

function header(id: string): WriterHeader {
  return { type: "session", version: 3, id, timestamp: NEW_YEAR, cwd: "/work" };
}

// The decoder fails on bytes that are not strict UTF-8 and keeps a BOM as a character.
const DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// One call of the sink is one whole line, as one handle.write() of the script: a JSON
// object, never empty, with the only line feed at the end.
function wholeLine(bytes: Uint8Array): string {
  const line = DECODER.decode(bytes);
  if (!line.startsWith("{") || line.indexOf("\n") !== line.length - 1) {
    throw new Error(`not one whole line: ${JSON.stringify(line)}`);
  }
  return line;
}

// A writer whose sink keeps each line it gets.
function opened(
  first: WriterHeader,
  taken: Iterable<string> = [],
): { writer: PiSessionWriter; lines: string[] } {
  const lines: string[] = [];
  const sink = (bytes: Uint8Array): void => {
    lines.push(wholeLine(bytes));
  };
  return { writer: new PiSessionWriter(sink, first, taken), lines };
}

// The adapter of tests/archive-golden/steps/s061_session_writer.py gives the result by
// the names of Python; None of Python is null here.
function sessionWriter(
  first: WriterHeader,
  taken: readonly string[],
  operations: readonly Operation[],
): unknown {
  const { writer, lines } = opened(first, taken);
  const ids: string[] = [];
  for (const operation of operations) {
    if (operation[0] === "add") {
      ids.push(writer.add(operation[1], operation[2], operation[3]));
    } else if (operation[0] === "carry") {
      writer.carry(operation[1]);
    } else {
      writer.close();
    }
  }
  return {
    lines: lines.join("").split("\n"),
    ids,
    message_count: writer.messageCount,
    latest_stamp: writer.latestStamp ?? null,
    name: writer.name ?? null,
  };
}

function record(
  messageId: string,
  created: number,
  data: Data,
  columns: Data,
  items: readonly unknown[],
): unknown {
  return messageRecord(new OpencodeMessage({ messageId, created, data, columns }), items);
}

const FUNCTIONS: Record<string, (...args: never[]) => unknown> = {
  session_writer: sessionWriter,
  message_record: record,
  record_names: () => ({
    RECORD_PREFIX,
    SESSION_RECORD,
    MESSAGE_RECORD,
    PART_RECORD,
    EVENT_RECORD,
  }),
};

describe("the pi session file of the opencode import", () => {
  it.each(readFixtures("session-writer.jsonl"))(
    "$fn matches Python, case %#",
    (fixture) => {
      const fn = FUNCTIONS[fixture.fn];
      if (fn === undefined) throw new Error(`no function for ${fixture.fn}`);
      expect(fixture.error).toBeUndefined();
      expect(Reflect.apply(fn, undefined, fixture.args)).toStrictEqual(fixture.result);
    },
  );

  it("writes the entries pi reads", () => {
    // satisfies checks the expected lines against the types of pi.
    const first = {
      type: "session",
      version: 3,
      id: "ses_types",
      timestamp: NEW_YEAR,
      cwd: "/work",
    } satisfies SessionHeader;
    const { writer, lines } = opened(first);
    const user = {
      role: "user",
      content: "hi",
      timestamp: NEW_YEAR_MS,
    } satisfies UserMessage;
    const model = { provider: "openai", modelId: "gpt" };
    const compaction = { summary: "s", firstKeptEntryId: "", tokensBefore: 5 };
    const modelId = writer.add("model_change", NEW_YEAR_MS, model);
    const compactionId = writer.add("compaction", NEW_YEAR_MS, compaction);
    const customId = writer.add("custom", NEW_YEAR_MS, { customType: SESSION_RECORD });
    const messageId = writer.add("message", NEW_YEAR_MS, { message: user });
    const infoId = writer.add("session_info", NEW_YEAR_MS, { name: "Name" });
    const base = { timestamp: NEW_YEAR };
    const expected = [
      first,
      {
        type: "model_change",
        id: modelId,
        parentId: null,
        ...base,
        ...model,
      } satisfies ModelChangeEntry,
      {
        type: "compaction",
        id: compactionId,
        parentId: modelId,
        ...base,
        ...compaction,
        firstKeptEntryId: messageId,
      } satisfies CompactionEntry,
      {
        type: "custom",
        id: customId,
        parentId: compactionId,
        ...base,
        customType: SESSION_RECORD,
      } satisfies CustomEntry,
      {
        type: "message",
        id: messageId,
        parentId: customId,
        ...base,
        message: user,
      } satisfies SessionMessageEntry,
      {
        type: "session_info",
        id: infoId,
        parentId: messageId,
        ...base,
        name: "Name",
      } satisfies SessionInfoEntry,
    ];
    expect(lines.map((line): unknown => JSON.parse(line))).toStrictEqual(expected);
    expect(writer.messageCount).toBe(1);
    expect(writer.name).toBe("Name");
  });

  it("keeps the taken ids it was given as they were", () => {
    const taken = new Set(["abcdef01"]);
    const { writer } = opened(header("ses_set"), taken);
    writer.add("custom", NEW_YEAR_MS, {});
    expect([...taken]).toStrictEqual(["abcdef01"]);
  });

  it("names the session by the written line", () => {
    // Decision q1-name: a lone surrogate in a carried name becomes U+FFFD in the name
    // too, where the script keeps it and then fails to write summary.json.
    const { writer, lines } = opened(header("ses_name"));
    writer.close();
    writer.carry({
      type: "session_info",
      id: "name0001",
      parentId: "f00df00d",
      timestamp: NEW_YEAR,
      name: " Old\uD800 ",
    });
    expect(writer.name).toBe("Old\uFFFD");
    expect(lines[1]).toContain('"name":" Old\uFFFD "');
  });

  it("writes numbers the way JSON of Node does, not the repr of Python", () => {
    // Environment difference: JSON.stringify and the repr of Python write numbers
    // differently, so the file of the script and the file of this writer differ byte for
    // byte once an import is run again, and not only on the float 0.0 of an opencode
    // cost. The script writes 0.0 for 0.0, 5e-05 for 0.00005 and 1e+16 for 1e16.
    const { writer, lines } = opened(header("ses_float"));
    const data = { cost: 0.0, small: 0.00005, big: 1e16, total: 1.5 };
    writer.add("custom", NEW_YEAR_MS, { data });
    expect(lines[1]).toContain(
      '"data":{"cost":0,"small":0.00005,"big":10000000000000000,"total":1.5}',
    );
  });

  it("merges keys that differ only by a lone surrogate", () => {
    // The script replaces the surrogate after json.dumps and so writes both keys; the
    // import cleans opencode data when it reads it, so such keys never reach here.
    const { writer, lines } = opened(header("ses_keys"));
    writer.add("custom", NEW_YEAR_MS, { data: { "\uD800": 1, "\uFFFD": 2 } });
    expect(lines[1]).toContain('"data":{"\uFFFD":2}');
  });

  it("keeps the key order of the script in a message record", () => {
    // toStrictEqual ignores the key order, but the session file keeps the order of
    // writing.
    const data = { role: "user" };
    const columns = { time_created: NEW_YEAR_MS };
    const items = [{ partID: "prt_1", record: PART_RECORD }];
    const fields = { messageId: "msg_a", created: 1, data, columns };
    const message = new OpencodeMessage(fields);
    const result = messageRecord(message, items);
    expect(Object.keys(result)).toStrictEqual(["messageID", "message", "data", "parts"]);
    expect(result["message"]).toBe(columns);
    expect(result["data"]).toBe(data);
    expect(result["parts"]).toBe(items);
  });
});
