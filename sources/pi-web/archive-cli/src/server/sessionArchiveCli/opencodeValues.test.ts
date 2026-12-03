import type {
  StopReason,
  TextContent,
  ThinkingContent,
  Usage,
} from "@earendil-works/pi-ai";
import type {
  AssistantMessage,
  ReasoningPart,
  StepFinishPart,
  TextPart,
} from "@opencode-ai/sdk/v2";
import { describe, expect, it } from "vitest";
import { readFixtures } from "./fixtures.testSupport.js";
import { isObject } from "./json.js";
import {
  assistantText,
  hasOpencodeUsage,
  OPENCODE_API,
  OpencodeMessage,
  opencodeError,
  OpencodeSession,
  opencodeStopReason,
  opencodeUsage,
} from "./opencodeValues.js";

type Data = Readonly<Record<string, unknown>>;

// The adapters of tests/archive-golden/steps/s060_values.py give the fields and
// properties of the classes by the names of Python; None of Python is null here.
function sessionView(session: OpencodeSession): unknown {
  return {
    session_id: session.sessionId,
    parent_id: session.parentId ?? null,
    directory: session.directory,
    title: session.title,
    created: session.created,
    updated: session.updated,
    archived: session.archived ?? null,
    file_name: session.fileName,
    name: session.name ?? null,
    version: session.version ?? null,
  };
}

function messageView(message: OpencodeMessage): unknown {
  return {
    message_id: message.messageId,
    created: message.created,
    data: message.data,
    columns: message.columns,
    finished: message.finished,
  };
}

const FUNCTIONS: Record<string, (...args: never[]) => unknown> = {
  opencode_usage: (data: Data, parts: Data[]) => opencodeUsage(data, parts),
  has_opencode_usage: (data: Data, parts: Data[]) => hasOpencodeUsage(data, parts),
  opencode_stop_reason: (data: Data) => opencodeStopReason(data),
  opencode_error: (data: Data) => opencodeError(data) ?? null,
  assistant_text: (part: Data) => assistantText(part) ?? null,
  opencode_session: (row: Data) => sessionView(OpencodeSession.of(row)),
  opencode_message: (messageId: string, created: number, data: Data, columns: Data) =>
    messageView(new OpencodeMessage({ messageId, created, data, columns })),
};

const STEP: StepFinishPart = {
  id: "prt_1",
  sessionID: "ses_a",
  messageID: "msg_a",
  type: "step-finish",
  reason: "stop",
  cost: 0.25,
  tokens: { total: 90, input: 7, output: 3, reasoning: 2, cache: { read: 4, write: 6 } },
};

const REPLY: AssistantMessage = {
  id: "msg_a",
  sessionID: "ses_a",
  role: "assistant",
  time: { created: 1, completed: 5 },
  parentID: "msg_u",
  modelID: "model",
  providerID: "provider",
  mode: "build",
  agent: "build",
  path: { cwd: "/work", root: "/work" },
  cost: 0.25,
  tokens: { input: 7, output: 3, reasoning: 2, cache: { read: 4, write: 6 } },
  finish: "stop",
};

const TEXT: TextPart = {
  id: "prt_2",
  sessionID: "ses_a",
  messageID: "msg_a",
  type: "text",
  text: "hi",
};

const THOUGHT: ReasoningPart = {
  id: "prt_3",
  sessionID: "ses_a",
  messageID: "msg_a",
  type: "reasoning",
  text: "why",
  time: { start: 1 },
};

describe("values of opencode sessions and messages", () => {
  it.each(readFixtures("opencode-values.jsonl"))(
    "$fn matches Python, case %#",
    (fixture) => {
      const fn = FUNCTIONS[fixture.fn];
      if (fn === undefined) throw new Error(`no function for ${fixture.fn}`);
      expect(fixture.error).toBeUndefined();
      expect(Reflect.apply(fn, undefined, fixture.args)).toStrictEqual(fixture.result);
    },
  );

  it("keeps the key order of the script", () => {
    // The fixtures sort the keys, but the session file keeps the order of writing.
    const head = ["input", "output", "cacheRead", "cacheWrite", "totalTokens", "cost"];
    const plain = opencodeUsage({}, []);
    expect(Object.keys(plain)).toStrictEqual(head);
    const cost = ["input", "output", "cacheRead", "cacheWrite", "total"];
    expect(Object.keys(plain.cost)).toStrictEqual(cost);
    const thought = opencodeUsage({}, [STEP]);
    expect(Object.keys(thought)).toStrictEqual([...head, "reasoning"]);
    expect(Object.keys(assistantText(TEXT) ?? {})).toStrictEqual(["type", "text"]);
    expect(Object.keys(assistantText(THOUGHT) ?? {})).toStrictEqual(["type", "thinking"]);
  });

  it("reads the messages and parts opencode writes and gives what pi reads", () => {
    // tsc checks the inputs of the test (REPLY, STEP, TEXT, THOUGHT) against the types
    // of the opencode SDK, and satisfies checks the results against the types of pi.
    // The keys the module reads from its Record<string, unknown> are not checked.
    const usage = opencodeUsage(REPLY, [TEXT, THOUGHT, STEP]) satisfies Usage;
    expect(usage.totalTokens).toBe(90);
    expect(usage.output).toBe(5);
    expect(usage.reasoning).toBe(2);
    expect(opencodeUsage(REPLY, []).totalTokens).toBe(22);
    expect(hasOpencodeUsage(REPLY, [TEXT])).toBe(true);
    const reason = opencodeStopReason(REPLY) satisfies StopReason;
    expect(reason).toBe("stop");
    const aborted = {
      ...REPLY,
      error: { name: "MessageAbortedError", data: { message: "aborted" } },
    } satisfies AssistantMessage;
    expect(opencodeStopReason(aborted)).toBe("aborted");
    expect(opencodeError(aborted)).toBe("MessageAbortedError: aborted");
    const text = assistantText(TEXT);
    if (text?.type !== "text") throw new Error("no text block");
    expect(text satisfies TextContent).toStrictEqual({ type: "text", text: "hi" });
    const thinking = assistantText(THOUGHT);
    if (thinking?.type !== "thinking") throw new Error("no thinking block");
    const block = { type: "thinking", thinking: "why" };
    expect(thinking satisfies ThinkingContent).toStrictEqual(block);
    const message = new OpencodeMessage({ messageId: REPLY.id, created: 1, data: REPLY });
    expect(message.finished).toBe(5);
    expect(message.columns).toStrictEqual({});
  });

  it("takes a reply a content filter stopped for an error, as pi does", () => {
    // A deviation from the script, which gives such a reply the stop reason stop and no
    // error message; the reason is in the item on content-filter of the README of the
    // recipe, sources/pi-web/README.md.
    const filtered = { ...REPLY, finish: "content-filter" } satisfies AssistantMessage;
    expect(opencodeStopReason(filtered)).toBe("error");
    expect(opencodeError(filtered)).toBe("Provider finish_reason: content-filter");
    expect(opencodeError({ finish: "content-filter", error: null })).toBe(
      "Provider finish_reason: content-filter",
    );
    const failed = { ...filtered, error: { name: "APIError", data: { message: "m" } } };
    expect(opencodeStopReason(failed)).toBe("error");
    expect(opencodeError(failed)).toBe("APIError: m");
    const cancelled = {
      ...filtered,
      error: { name: "MessageAbortedError", data: { message: "aborted" } },
    } satisfies AssistantMessage;
    expect(opencodeStopReason(cancelled)).toBe("aborted");
    expect(opencodeError(cancelled)).toBe("MessageAbortedError: aborted");
    expect(opencodeError({ finish: "stop" })).toBeUndefined();
  });

  it("looks the finish of the data up without the keys of objects", () => {
    for (const finish of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
      expect(opencodeStopReason({ finish })).toBe("stop");
    }
  });

  it("keeps the session row and the API constant", () => {
    expect(OPENCODE_API).toBe("opencode");
    const row = { id: "ses_a", title: "Named", time_created: 0 };
    const session = OpencodeSession.of(row);
    expect(session.row).toBe(row);
    const bare = new OpencodeSession({
      sessionId: "ses_b",
      parentId: undefined,
      directory: "/work",
      title: "",
      created: 0,
      updated: 0,
      archived: undefined,
    });
    expect(bare.row).toStrictEqual({});
    expect(bare.fileName).toBe("1970-01-01T00-00-00-000Z_ses_b.jsonl");
  });

  it("differs from Python only where the environment differs", () => {
    // \d of Python takes the digits of any script, so the script takes this title for
    // the default one and drops it; JavaScript keeps it as a name. opencode writes the
    // default title with toISOString(), in ASCII digits.
    const title = "New session - \u0662\u0660\u0662\u0666-12-03T00:00:00.000Z";
    expect(OpencodeSession.of({ id: "ses_a", title }).name).toBe(title);
    // str() of Python gives "None" for a missing id and for null; the id is the primary
    // key of the row in opencode.
    expect(OpencodeSession.of({}).sessionId).toBe("undefined");
    expect(OpencodeSession.of({ id: null }).sessionId).toBe("null");
    // iso_ms() of Python raises ValueError for a year past 9999, isoMs() RangeError.
    const late = OpencodeSession.of({ id: "ses_a", time_created: 253402300800000 });
    expect(() => late.fileName).toThrow(RangeError);
    // JSON.parse reads 2.0 as 2, so an integral float counts as an integer, where the
    // script gives 0, None and created; opencode writes time.completed into the JSON
    // data of the message and tokens into JSON with JSON.stringify, and time_archived
    // into an INTEGER column of the session row, so it never writes 2.0.
    const parsed: unknown = JSON.parse(
      '{"time_archived": 2.0, "tokens": {"input": 2.0}, "time": {"completed": 2.0}}',
    );
    if (!isObject(parsed)) throw new Error("no object");
    expect(opencodeUsage(parsed, []).input).toBe(2);
    expect(OpencodeSession.of(parsed).archived).toBe(2);
    const message = new OpencodeMessage({ messageId: "msg_a", created: 1, data: parsed });
    expect(message.finished).toBe(2);
    // isinstance() of Python takes True for an int and keeps it; SQLite has no booleans.
    const flagged = OpencodeSession.of({ id: "ses_a", time_archived: true });
    expect(flagged.archived).toBeUndefined();
  });
});
