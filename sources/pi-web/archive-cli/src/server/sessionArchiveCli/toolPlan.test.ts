import { describe, expect, it } from "vitest";
import { readFixtures } from "./fixtures.testSupport.js";
import { getPath, isObject, objectOf } from "./json.js";
import { restored } from "./restored.testSupport.js";
import { ToolPlan } from "./toolPlan.js";

// The arguments of tool_plan in tests/archive-golden/steps/s054_tool_plan.py; None of
// Python is null here.
interface Input {
  readonly partId: string;
  readonly data: Record<string, unknown>;
  readonly version: string | undefined;
  readonly finished: number;
  readonly start: number;
}

function inputOf(args: readonly unknown[]): Input {
  const [partId, data, version, finished, start] = args;
  if (
    typeof partId !== "string" ||
    !isObject(data) ||
    (version !== null && typeof version !== "string") ||
    typeof finished !== "number" ||
    typeof start !== "number"
  ) {
    throw new Error(`bad input: ${JSON.stringify(args)}`);
  }
  return { partId, data, version: version ?? undefined, finished, start };
}

// The plan the way the assistant content of the script uses it: the call blocks go
// after start other blocks, and each result has an id of its own.
function planned(input: Input) {
  const columns = { time_created: 1 };
  const part = { partId: input.partId, data: input.data, columns };
  const plan = new ToolPlan(part, input.version, input.finished);
  for (const [index, call] of plan.calls.entries()) call.blockIndex = input.start + index;
  const resultIds = plan.calls.map((_, index) => `result-${String(index + 1)}`);
  return {
    moment: plan.moment,
    blocks: plan.calls.map((call) => call.block()),
    results: plan.calls.map((call) => call.result(plan.moment)),
    record: plan.record("message-1", "assistant-1", resultIds),
  };
}

// The pi entries of the plan as a session file gives them back.
function entriesOf(input: Input, view: ReturnType<typeof planned>): unknown[] {
  const before = Array.from({ length: input.start }, () => ({ type: "text", text: "x" }));
  const content = [...before, ...view.blocks];
  const assistant = { id: "assistant-1", message: { role: "assistant", content } };
  const results = view.results.map((message, index) => ({
    id: `result-${String(index + 1)}`,
    message,
  }));
  return [assistant, ...results].map((entry): unknown =>
    JSON.parse(JSON.stringify(entry)),
  );
}

const FIXTURES = [
  ...readFixtures("tool-plan.jsonl"),
  ...readFixtures("apply-patch.jsonl"),
];

// The answers q2 and q7 and A04 hold for any tool opencode stops, not only bash.
function interrupted(tool: string, metadata: Record<string, unknown>, error?: string) {
  const input = tool === "bash" ? { command: "make" } : { filePath: "a.py" };
  return {
    type: "tool",
    callID: "call-1",
    tool,
    state: {
      status: "error",
      input,
      ...(error === undefined ? {} : { error }),
      metadata,
      time: { start: 5, end: 6 },
    },
  };
}

describe("tool plans", () => {
  it.each(FIXTURES)("$fn matches Python, case %#", (fixture) => {
    expect(fixture.fn).toBe("tool_plan");
    expect(fixture.error).toBeUndefined();
    expect(planned(inputOf(fixture.args))).toStrictEqual(fixture.result);
  });

  it.each(FIXTURES)("brings the part back from the pi entries, case %#", (fixture) => {
    const input = inputOf(fixture.args);
    const view = planned(input);
    const back = restored(view.record, entriesOf(input, view));
    expect(back).toStrictEqual(input.data);
    const given = getPath(input.data, ["state", "input"]);
    if (isObject(given) && Object.hasOwn(given, "__proto__")) {
      const backInput = objectOf(getPath(back, ["state", "input"]));
      expect(Object.hasOwn(backInput, "__proto__")).toBe(true);
    }
  });

  it("keeps the key order of the script", () => {
    // The fixtures sort the keys, but the session file keeps the order of writing.
    const data = { type: "tool", callID: "c", tool: "bash", state: { output: "x" } };
    const plan = new ToolPlan({ partId: "p", data }, undefined, 1);
    const record = plan.record("m", "a", ["r"]);
    const keys = ["messageID", "callID", "partID", "part", "data"];
    expect(Object.keys(record)).toStrictEqual(keys);
    const done = { ...data, state: { status: "completed", output: "x" } };
    const moved = new ToolPlan({ partId: "p", data: done }, undefined, 1);
    expect(Object.keys(moved.record("m", "a", ["r"]))).toStrictEqual([...keys, "moved"]);
  });

  it("fails without a result id for a call whose result holds a value", () => {
    const state = { status: "completed", output: "x" };
    const data = { type: "tool", callID: "c", tool: "bash", state };
    const plan = new ToolPlan({ partId: "p", data }, undefined, 1);
    expect(() => plan.record("m", "a", [])).toThrow(RangeError);
  });

  // A difference from Python by the answers of the user (q2-interrupted,
  // q7-interrupted-flag): the script writes only the error, so the fixtures of the
  // script do not have these parts.
  const aborted = "Tool execution aborted";
  it.each([
    ["bash", "built a\n", aborted, `built a\n\n\n${aborted}`],
    ["bash", "x", undefined, "x\n\nerror"],
    ["bash", "x", "", "x\n\nerror"],
    ["bash", "", aborted, aborted],
    ["read", "1: x", aborted, `1: x\n\n${aborted}`],
  ])("puts the output of an interrupted %s first, %j", (tool, output, error, text) => {
    const data = interrupted(tool, { output, interrupted: true }, error);
    const plan = new ToolPlan({ partId: "p", data }, "1.15.13", 1);
    const [call] = plan.calls;
    if (call === undefined) throw new Error("no call");
    const result = call.result(plan.moment);
    expect(result).toStrictEqual({
      role: "toolResult",
      toolCallId: "call-1",
      toolName: tool,
      content: [{ type: "text", text }],
      isError: true,
      timestamp: 6,
    });
    // The error and the output stay in the custom entry unless the text is one of them.
    const record = plan.record("m", "assistant-1", ["result-1"]);
    const assistant = { id: "assistant-1", message: { content: [call.block()] } };
    const entries = [assistant, { id: "result-1", message: result }];
    expect(restored(record, entries)).toStrictEqual(data);
  });
});

// An apply_patch completed on two files as opencode 1.15.13 stores it.
function twoFiles(patchText: string): Record<string, unknown> {
  const file = (path: string, type: string) => ({
    filePath: `/w/${path}`,
    relativePath: path,
    type,
    patch: `--- ${path}\n+++ ${path}\n@@ -1 +1 @@\n-x\n+y\n`,
  });
  const output = "Success. Updated the following files:\nM a.py\nA b.md";
  const files = [file("a.py", "update"), file("b.md", "add")];
  const metadata = { files };
  const state = { status: "completed", input: { patchText }, output, metadata };
  return { type: "tool", callID: "call-1", tool: "apply_patch", state };
}

function patchTexts(data: Record<string, unknown>): unknown[] {
  const plan = new ToolPlan({ partId: "p", data }, "1.15.13", 1);
  return plan.calls.map((call) => call.arguments["patchText"]);
}

describe("apply_patch on several files", () => {
  // The answer q1-headers: a file starts at a header opencode reads. With a space after
  // the colon the script sees three sections and keeps one call; without it, it splits
  // at the context line. No fixtures.
  const update = "*** Update File: a.py\n@@\n *** Add File: x\n-x\n+y\n";
  it.each(["*** Add File: b.md\n+new\n", "*** Add File:b.md\n+new\n"])(
    "splits by the headers opencode reads, %j",
    (add) => {
      const data = twoFiles(`*** Begin Patch\n${update}${add}*** End Patch\n`);
      expect(patchTexts(data)).toStrictEqual([
        `*** Begin Patch\n${update}*** End Patch\n`,
        `*** Begin Patch\n${add}*** End Patch\n`,
      ]);
    },
  );

  // q1-headers: the path is checked by trim(), which keeps U+0085, so the line is a
  // header and the call stays one; strip() of Python takes it for text and splits.
  it("takes a header whose path is only U+0085 as a file", () => {
    const body = "*** Update File: a.py\n@@\n-x\n+y\n*** Add File:\u0085\n";
    const text = `*** Begin Patch\n${body}*** Add File: b.md\n+new\n*** End Patch\n`;
    expect(patchTexts(twoFiles(text))).toHaveLength(1);
  });

  // The markers are found as strip() of Python does: it keeps a byte order mark and drops
  // a next line character, which trim() would treat the other way round.
  it.each([
    ["\uFEFF", "", 1],
    ["", "\u0085", 2],
    ["\u0085", "", 2],
  ])("finds the markers as Python does, %j %j", (head, tail, calls) => {
    const body = "*** Update File: a.py\n@@\n-x\n+y\n*** Add File: b.md\n+new\n";
    const data = twoFiles(`${head}*** Begin Patch\n${body}*** End Patch${tail}\n`);
    expect(patchTexts(data)).toHaveLength(calls);
  });

  // An object lists keys that are integers first, where the script keeps the order of
  // the input after the path.
  it("puts the integer keys of the input on one file first", () => {
    const metadata = { files: [{ filePath: "/w/a.py" }] };
    const input = { patchText: "x", 1: "y" };
    const state = { status: "completed", input, output: "", metadata };
    const data = { type: "tool", callID: "c", tool: "apply_patch", state };
    const [call] = new ToolPlan({ partId: "p", data }, "1.15.13", 1).calls;
    if (call === undefined) throw new Error("no call");
    expect(Object.keys(call.arguments)).toStrictEqual(["1", "path", "patchText"]);
  });
});
