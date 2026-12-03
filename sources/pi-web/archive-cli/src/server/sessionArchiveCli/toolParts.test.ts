import type { ToolCall as PiToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { readFixtures } from "./fixtures.testSupport.js";
import { getPath, isObject, MISSING, objectOf, putPath, type JsonPath } from "./json.js";
import type { AttachmentBlock } from "./toolArgs.js";
import {
  CALL_LINKS,
  Moved,
  RESULT_LINKS,
  storedPart,
  ToolCall,
  UNFINISHED_TOOL,
  type OpencodePart,
  type StoredPart,
  type ToolLink,
} from "./toolParts.js";

// The fields of ToolCall by the names of Python, as the adapter of
// tests/archive-golden/steps writes them; None of Python is null here.
interface CallFields {
  readonly call_id: string;
  readonly name: string;
  readonly arguments: Record<string, unknown>;
  readonly content: AttachmentBlock[];
  readonly is_error: boolean;
  readonly details?: object | null;
}

type Move = readonly [source: JsonPath, entry: string, target: JsonPath];

function toolCallOf(fields: CallFields): ToolCall {
  return new ToolCall({
    callId: fields.call_id,
    name: fields.name,
    arguments: fields.arguments,
    content: fields.content,
    isError: fields.is_error,
    details: fields.details ?? undefined,
  });
}

function stored(
  partId: string,
  data: Record<string, unknown>,
  columns: Record<string, unknown>,
  moves: readonly Move[],
): unknown {
  const moved = moves.map(([source, entry, target]) => new Moved(source, entry, target));
  return storedPart({ partId, data, columns }, moved);
}

const FUNCTIONS: Record<string, (...args: never[]) => unknown> = {
  links: () => ({ UNFINISHED_TOOL, RESULT_LINKS, CALL_LINKS }),
  moved_record: (source: JsonPath, entry: string, target: JsonPath) =>
    new Moved(source, entry, target).record(),
  tool_call_block: (fields: CallFields) => toolCallOf(fields).block(),
  tool_call_result: (fields: CallFields, momentMs: number) =>
    toolCallOf(fields).result(momentMs),
  stored_part: stored,
};

// ToolPlan._moved of the script, which step 054 brings: where a linked value of the
// part is in the entries of pi.
function movedOf(link: ToolLink, call: ToolCall): Moved {
  const { source, target: path } = link;
  if (link.inResult) return new Moved(source, "result-1", ["message", ...path]);
  const target = ["message", "content", call.blockIndex, "arguments", ...path];
  return new Moved(source, "assistant-1", target);
}

// Restored of the Python tests, T:422-425: each moved value comes back from the entry
// of pi that holds it. The script itself never reads moved values back.
function restored(
  part: StoredPart,
  entries: readonly unknown[],
): Record<string, unknown> {
  const data = structuredClone(part.data);
  for (const item of part.moved ?? []) {
    const entry = entries.find((each) => getPath(each, ["id"]) === item.entry);
    const value = getPath(entry, item.to);
    if (value === MISSING) throw new Error(`no value at ${item.to.join(".")}`);
    putPath(data, item.from, value);
  }
  return data;
}

describe("tool calls and stored parts", () => {
  it.each(readFixtures("tool-parts.jsonl"))("$fn matches Python, case %#", (fixture) => {
    const fn = FUNCTIONS[fixture.fn];
    if (fn === undefined) throw new Error(`no function for ${fixture.fn}`);
    expect(fixture.error).toBeUndefined();
    expect(Reflect.apply(fn, undefined, fixture.args)).toStrictEqual(fixture.result);
  });

  it("keeps the key order of the script", () => {
    // The fixtures sort the keys, but the session file keeps the order of writing.
    const fields = { callId: "c", name: "bash", arguments: {}, content: [] };
    const plain = new ToolCall({ ...fields, isError: false });
    expect(plain.blockIndex).toBe(0);
    expect(Object.keys(plain.block())).toStrictEqual(["type", "id", "name", "arguments"]);
    const head = ["role", "toolCallId", "toolName", "content"];
    const tail = ["isError", "timestamp"];
    expect(Object.keys(plain.result(1))).toStrictEqual([...head, ...tail]);
    const detailed = new ToolCall({ ...fields, isError: true, details: {} });
    expect(Object.keys(detailed.result(1))).toStrictEqual([...head, "details", ...tail]);
    const source = ["text"];
    const moved = new Moved(source, "e", ["message"]);
    const record = moved.record();
    expect(Object.keys(record)).toStrictEqual(["from", "entry", "to"]);
    expect(record.from).not.toBe(source);
    const part: OpencodePart = { partId: "p", data: { text: "x" } };
    const bare = storedPart(part, []);
    expect(Object.keys(bare)).toStrictEqual(["partID", "part", "data"]);
    expect(bare.part).toStrictEqual({});
    const keys = Object.keys(storedPart(part, [moved]));
    expect(keys).toStrictEqual(["partID", "part", "data", "moved"]);
  });

  const SNAPSHOT = "stores a snapshot of the data that shares nothing with the input, %s";
  const GONE = [new Moved(["gone"], "e", ["message"])];
  const SIDE = [new Moved(["other", "note"], "e", ["message"])];
  it.each([
    ["no moved value", [], { note: "n", side: { n: 1 } }],
    ["a moved value that data lacks", GONE, { note: "n", side: { n: 1 } }],
    ["a moved value in a branch of its own", SIDE, { side: { n: 1 } }],
  ])(SNAPSHOT, (_, moved, kept) => {
    const time = { start: 1 };
    const item = { id: "a" };
    const side = { n: 1 };
    const other = { note: "n", side };
    const data: Record<string, unknown> = { state: { time }, items: [item], other };
    const before = { state: { time: { start: 1 } }, items: [{ id: "a" }], other: kept };
    const stored = storedPart({ partId: "p", data }, moved);
    const items = stored.data["items"];
    if (!Array.isArray(items)) throw new Error("the list is gone");
    expect(stored.data).toStrictEqual(before);
    time.start = 2;
    item.id = "b";
    side.n = 2;
    expect(stored.data).toStrictEqual(before);
    objectOf(objectOf(stored.data["state"])["time"])["start"] = 3;
    objectOf(items[0])["id"] = "c";
    objectOf(objectOf(stored.data["other"])["side"])["n"] = 3;
    expect(time).toStrictEqual({ start: 2 });
    expect(item).toStrictEqual({ id: "b" });
    expect(side).toStrictEqual({ n: 2 });
    expect(data["items"]).toStrictEqual([{ id: "b" }]);
    expect(other).toStrictEqual({ note: "n", side: { n: 2 } });
  });

  it("gives the blocks and results pi reads", () => {
    // The step keeps its own types, as the types of pi have any in them; tsc checks
    // here that pi takes them.
    const call = new ToolCall({
      callId: "call-1",
      name: "read",
      arguments: { path: "a.png" },
      content: [{ type: "image", data: "QUJD", mimeType: "image/png" }],
      isError: false,
      details: { patch: "" },
    });
    const block = call.block() satisfies PiToolCall;
    const result = call.result(1) satisfies ToolResultMessage<unknown>;
    expect(result.toolCallId).toBe(block.id);
  });

  it("brings the moved values back from the pi entries", () => {
    // A key of the tool input may be named like the prototype of an object.
    const input = objectOf(JSON.parse('{"command": "ls", "__proto__": {"x": 1}}'));
    const todos = [{ content: "a", status: "pending" }];
    const data = {
      type: "tool",
      callID: "call-1",
      tool: "bash",
      state: {
        status: "completed",
        input,
        output: "a\nb",
        metadata: { todos, files: [{ patch: "p0" }, { patch: "p1" }] },
        time: { start: 1, end: 2 },
      },
    };
    const before = structuredClone(data);
    const call = new ToolCall({
      callId: "call-1",
      name: "bash",
      arguments: { ...input, todos },
      content: [{ type: "text", text: "a\nb" }],
      isError: false,
      details: { patch: "p1" },
    });
    // A text block goes before the call in the assistant message.
    call.blockIndex = 1;
    const content = [{ type: "text", text: "hi" }, call.block()];
    const assistant = { id: "assistant-1", message: { role: "assistant", content } };
    const result = { id: "result-1", message: call.result(2) };
    const [output] = RESULT_LINKS;
    const [todo] = CALL_LINKS;
    if (output === undefined || todo === undefined) throw new Error("no links");
    const links: ToolLink[] = [
      {
        source: ["state", "input", "command"],
        call: 0,
        inResult: false,
        target: ["command"],
      },
      {
        source: ["state", "input", "__proto__"],
        call: 0,
        inResult: false,
        target: ["__proto__"],
      },
      { source: output[0], call: 0, inResult: true, target: output[1] },
      { source: todo[0], call: 0, inResult: false, target: todo[1] },
      {
        source: ["state", "metadata", "files", 1, "patch"],
        call: 0,
        inResult: true,
        target: ["details", "patch"],
      },
    ];
    const part = storedPart(
      { partId: "prt_1", data, columns: { time_created: 1 } },
      links.map((link) => movedOf(link, call)),
    );
    expect(part.data).toStrictEqual({
      type: "tool",
      callID: "call-1",
      tool: "bash",
      state: {
        status: "completed",
        input: {},
        metadata: { files: [{ patch: "p0" }, {}] },
        time: { start: 1, end: 2 },
      },
    });
    expect(data).toStrictEqual(before);
    // The entries go through a session file as JSON.
    const entries = [assistant, result].map((entry): unknown =>
      JSON.parse(JSON.stringify(entry)),
    );
    const back = restored(part, entries);
    expect(back).toStrictEqual(data);
    const backInput = getPath(back, ["state", "input"]);
    expect(isObject(backInput) && Object.hasOwn(backInput, "__proto__")).toBe(true);
  });
});
