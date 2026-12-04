import { isObject } from "./json.js";
import type { TranscriptSource } from "./opencodeTranscription.js";
import { OpencodeMessage } from "./opencodeValues.js";
import {
  MESSAGE_RECORD,
  PiSessionWriter,
  type LineSink,
  type WriterHeader,
} from "./sessionWriter.js";
import type { OpencodePart, StoredPart } from "./toolParts.js";

type Data = Readonly<Record<string, unknown>>;
// A message of a source in memory with its parts.
export type AddedMessage = readonly [OpencodeMessage, readonly OpencodePart[]];

// 2026-01-01T00:00:00.000Z
export const NEW_YEAR_MS = 1_767_225_600_000;
export const NEW_YEAR = "2026-01-01T00:00:00.000Z";
const DECODER = new TextDecoder("utf-8", { fatal: true });

// The rows of opencode sessions, messages and parts in memory, as the helpers of the
// Python tests T:99-383 build them.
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

// An opencode tool part, completed unless the state says otherwise; a null output
// leaves the key out, as tool() of T:219-245 does.
export function toolPart(
  name: string,
  given: Data,
  output: string | null = "done",
  state: Data = {},
): Data {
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
      ...state,
      ...(output === null ? {} : { output }),
    },
  };
}

// One part of every kind a tool step of opencode leaves: full_tools() of T:308-383.
export function fullTools(): Data[] {
  const filediff = { file: "a.py", before: "x\n", after: "y\n", additions: 1 };
  const changed = { filePath: "a.py", oldString: "x", newString: "y" };
  const diffs = { metadata: { filediff, diff: "Index: a.py", diagnostics: {} } };
  const edit = {
    ...toolPart("edit", changed, "done", diffs),
    metadata: { openai: { itemId: "i1" } },
  };
  const todos = [{ content: "a", status: "pending" }];
  return [
    { type: "step-start", snapshot: "abc" },
    { type: "reasoning", text: "think", metadata: { signature: "s" } },
    textPart("done"),
    edit,
    toolPart("bash", { command: "ls" }, "out", { metadata: { output: "out", exit: 0 } }),
    toolPart("todowrite", { todos }, "[]", { metadata: { todos } }),
    toolPart("read", { filePath: "a.py", offset: 3 }, "<file>\n00004| x"),
    toolPart("bash", { command: "false" }, null, { status: "error", error: "exit 1" }),
    toolPart("bash", { command: "sleep" }, null, { status: "running" }),
    stepPart(10, 5, 0.25),
    { type: "patch", hash: "h1", files: ["a.py"] },
    { type: "agent", name: "explore" },
  ];
}

export function userData(model = "m1"): Data {
  return { role: "user", model: { providerID: "p", modelID: model } };
}

export function assistantData(fields: Data = {}): Data {
  return { role: "assistant", providerID: "p", modelID: "m1", ...fields };
}

// A session row with the columns of OpencodeDb.session T:119-138.
export function sessionRow(sessionId: string, created: number, fields: Data = {}): Data {
  return {
    id: sessionId,
    project_id: "prj_a",
    parent_id: null,
    slug: "quick-falcon",
    directory: "/work",
    title: "A real title",
    version: "1.2.16",
    share_url: null,
    time_created: created,
    time_updated: created + 1,
    time_archived: null,
    ...fields,
  };
}

// A project row with the columns of the project table of opencode 1.15.13.
export function projectRow(projectId: string, fields: Data = {}): Data {
  return {
    id: projectId,
    worktree: "/work",
    vcs: "git",
    name: "demo",
    icon_url: null,
    icon_url_override: null,
    icon_color: null,
    time_created: NEW_YEAR_MS,
    time_updated: NEW_YEAR_MS,
    time_initialized: null,
    sandboxes: "[]",
    commands: null,
    ...fields,
  };
}

// A todo row with the columns of the todo table of opencode 1.15.13.
export function todoRow(sessionId: string, position: number, fields: Data = {}): Data {
  return {
    session_id: sessionId,
    content: "write tests",
    status: "pending",
    priority: "high",
    position,
    time_created: NEW_YEAR_MS,
    time_updated: NEW_YEAR_MS,
    ...fields,
  };
}

// A session_message row as event() of LosslessTest T:1477-1494 writes it.
export function eventRow(
  sessionId: string,
  eventId: string,
  moment: number,
  type: string,
  data: Data,
): Data {
  return {
    id: eventId,
    session_id: sessionId,
    type,
    time_created: moment,
    time_updated: moment,
    data: JSON.stringify({ ...data, time: { created: moment } }),
  };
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

// The rows of one session in memory, as the reader of step 071 gives them: any other
// session id gets no events and no messages.
export function memorySource(
  sessionId: string,
  record: Data,
  events: readonly Data[],
  added: readonly AddedMessage[],
): TranscriptSource {
  return {
    sessionRecord: () => record,
    events: (id) => (id === sessionId ? events : []),
    messages: (id) => (id === sessionId ? added.map(([row]) => row) : []),
    parts: (messageId) => added.find(([row]) => row.messageId === messageId)?.[1] ?? [],
  };
}

export function header(id: string): WriterHeader {
  return { type: "session", version: 3, id, timestamp: NEW_YEAR, cwd: "/work" };
}

// A writer with the sink of lineSink().
export function openedWriter(first: WriterHeader): {
  writer: PiSessionWriter;
  lines: string[];
} {
  const lines: string[] = [];
  return { writer: new PiSessionWriter(lineSink(lines), first, []), lines };
}

// A sink that keeps the text of each line it gets, with its line feed.
export function lineSink(lines: string[]): LineSink {
  return (bytes) => {
    lines.push(DECODER.decode(bytes));
  };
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
