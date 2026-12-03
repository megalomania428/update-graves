import { dropPath, type JsonPath } from "./json.js";
import type { AttachmentBlock } from "./toolArgs.js";

export const UNFINISHED_TOOL = "[no result: the tool call did not finish]";

type Link = readonly [source: JsonPath, target: JsonPath];

// Values of a tool part that the tool result of pi may hold unchanged.
export const RESULT_LINKS: readonly Link[] = [
  [["state", "output"], ["content", 0, "text"]],
  [["state", "error"], ["content", 0, "text"]],
  [["state", "title"], ["content", 0, "text"]],
  [["state", "metadata", "output"], ["content", 0, "text"]],
  [["state", "metadata", "diff"], ["details", "patch"]],
  [["state", "metadata", "filediff", "patch"], ["details", "patch"]],
  [["state", "metadata", "files", 0, "patch"], ["details", "patch"]],
];

// Values of a tool part that the arguments of the pi tool call may hold unchanged.
export const CALL_LINKS: readonly Link[] = [[["state", "metadata", "todos"], ["todos"]]];

interface MovedRecord {
  from: (string | number)[];
  entry: string;
  to: (string | number)[];
}

// A value of opencode kept only in an entry of pi: where it was and where it is now.
export class Moved {
  readonly source: JsonPath;
  readonly entry: string;
  readonly target: JsonPath;

  constructor(source: JsonPath, entry: string, target: JsonPath) {
    this.source = source;
    this.entry = entry;
    this.target = target;
  }

  record(): MovedRecord {
    return { from: [...this.source], entry: this.entry, to: [...this.target] };
  }
}

// A value of an opencode tool part that a pi tool call or its result holds unchanged.
export interface ToolLink {
  readonly source: JsonPath;
  readonly call: number;
  readonly inResult: boolean;
  readonly target: JsonPath;
}

// The types of pi have any in them, so the records of pi have their own types here.
interface ToolCallBlock {
  type: "toolCall";
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

interface ToolResult {
  role: "toolResult";
  toolCallId: string;
  toolName: string;
  content: AttachmentBlock[];
  details?: object;
  isError: boolean;
  timestamp: number;
}

interface ToolCallFields {
  readonly callId: string;
  readonly name: string;
  readonly arguments: Record<string, unknown>;
  readonly content: AttachmentBlock[];
  readonly isError: boolean;
  readonly details?: object | undefined;
}

export class ToolCall {
  readonly callId: string;
  readonly name: string;
  readonly arguments: Record<string, unknown>;
  readonly content: AttachmentBlock[];
  readonly isError: boolean;
  readonly details: object | undefined;
  // The place of the call among all blocks of the assistant message, text and thinking
  // included; the assistant content sets it when it adds the block.
  blockIndex = 0;

  constructor(fields: ToolCallFields) {
    this.callId = fields.callId;
    this.name = fields.name;
    this.arguments = fields.arguments;
    this.content = fields.content;
    this.isError = fields.isError;
    this.details = fields.details;
  }

  block(): ToolCallBlock {
    return {
      type: "toolCall",
      id: this.callId,
      name: this.name,
      arguments: this.arguments,
    };
  }

  result(momentMs: number): ToolResult {
    return {
      role: "toolResult",
      toolCallId: this.callId,
      toolName: this.name,
      content: this.content,
      ...(this.details === undefined ? {} : { details: this.details }),
      isError: this.isError,
      timestamp: momentMs,
    };
  }
}

export interface OpencodePart {
  readonly partId: string;
  readonly data: Readonly<Record<string, unknown>>;
  // The other columns of the part row: times and the like; none by default, as in Python.
  readonly columns?: Readonly<Record<string, unknown>>;
}

export interface StoredPart {
  partID: string;
  part: Readonly<Record<string, unknown>>;
  data: Record<string, unknown>;
  moved?: MovedRecord[];
}

// The part without the values an entry of pi holds, and where to find them there.
export function storedPart(part: OpencodePart, moved: readonly Moved[]): StoredPart {
  const data: Record<string, unknown> = structuredClone(part.data);
  for (const item of moved) dropPath(data, item.source);
  const stored = { partID: part.partId, part: part.columns ?? {}, data };
  if (moved.length === 0) return stored;
  return { ...stored, moved: moved.map((item) => item.record()) };
}
