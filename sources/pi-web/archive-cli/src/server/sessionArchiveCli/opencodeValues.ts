import type {
  MessageAbortedError,
  ReasoningPart,
  StepFinishPart,
  TextPart,
} from "@opencode-ai/sdk/v2";
import { textOf } from "./common.js";
import { isObject, objectOf, whole } from "./json.js";
import { pythonStrip } from "./options.js";
import { isoMs } from "./time.js";

type Data = Readonly<Record<string, unknown>>;

// The api of the assistant messages the import writes.
export const OPENCODE_API = "opencode";

// The title opencode gives a new session is a time, not a name. \d of Python also takes
// the digits of other scripts, which toISOString() of opencode never writes.
const DEFAULT_TITLE =
  /^(?:New|Child) session - \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

const STEP_FINISH = "step-finish" satisfies StepFinishPart["type"];
const TEXT = "text" satisfies TextPart["type"];
const REASONING = "reasoning" satisfies ReasoningPart["type"];
const ABORTED = "MessageAbortedError" satisfies MessageAbortedError["name"];

// A provider filter cut the reply short. pi gives such a reply the stop reason error
// with a message and leaves it out of the context, where the script takes it for a
// normal stop.
const CONTENT_FILTER = "content-filter";
const FILTERED = `Provider finish_reason: ${CONTENT_FILTER}`;

type StopReason = "stop" | "length" | "toolUse" | "error" | "aborted";

// The stop reason of pi by the finish of opencode; a Map, as the key comes from data.
const STOP_REASONS: ReadonlyMap<string, StopReason> = new Map<string, StopReason>([
  ["tool-calls", "toolUse"],
  ["length", "length"],
  ["error", "error"],
  [CONTENT_FILTER, "error"],
]);

const COUNTS = ["input", "output", "cacheRead", "cacheWrite"] as const;
const USAGE_COUNTS = [...COUNTS, "totalTokens"] as const;

// The module keeps its own type of the usage it writes for pi; the test checks it
// against the type of pi with satisfies.
interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  cost: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
  reasoning?: number;
}

interface TextBlock {
  type: "text";
  text: string;
}

interface ThinkingBlock {
  type: "thinking";
  thinking: string;
}

function amount(value: unknown): number {
  return typeof value === "number" ? value : 0;
}

function filled(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

export function opencodeUsage(data: Data, parts: readonly Data[]): Usage {
  // The message keeps the tokens of its last step only, so its steps are summed.
  const finished = parts.filter((part) => part["type"] === STEP_FINISH);
  const steps = finished.length > 0 ? finished : [data];
  const sums = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let reasoning = 0;
  let totalTokens = 0;
  let cost = 0;
  for (const step of steps) {
    const tokens = objectOf(step["tokens"]);
    const cache = objectOf(tokens["cache"]);
    const thought = whole(tokens["reasoning"]);
    const counts = {
      input: whole(tokens["input"]),
      // pi counts reasoning as a part of the output.
      output: whole(tokens["output"]) + thought,
      cacheRead: whole(cache["read"]),
      cacheWrite: whole(cache["write"]),
    };
    for (const key of COUNTS) sums[key] += counts[key];
    reasoning += thought;
    const total = whole(tokens["total"]);
    const sum = counts.input + counts.output + counts.cacheRead + counts.cacheWrite;
    totalTokens += total === 0 ? sum : total;
    cost += amount(step["cost"]);
  }
  const usage: Usage = {
    ...sums,
    totalTokens,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
  };
  return reasoning === 0 ? usage : { ...usage, reasoning };
}

export function hasOpencodeUsage(data: Data, parts: readonly Data[]): boolean {
  if (parts.some((part) => part["type"] === STEP_FINISH)) return true;
  const usage = opencodeUsage(data, []);
  return usage.cost.total !== 0 || USAGE_COUNTS.some((key) => usage[key] !== 0);
}

export function opencodeStopReason(data: Data): StopReason {
  const error = data["error"];
  if (isObject(error)) return error["name"] === ABORTED ? "aborted" : "error";
  return STOP_REASONS.get(textOf(data["finish"]) ?? "") ?? "stop";
}

export function opencodeError(data: Data): string | undefined {
  const error = data["error"];
  if (!isObject(error)) return data["finish"] === CONTENT_FILTER ? FILTERED : undefined;
  const name = filled(error["name"]) ?? "error";
  const message = filled(objectOf(error["data"])["message"]);
  return message === undefined ? name : `${name}: ${message}`;
}

export function assistantText(part: Data): TextBlock | ThinkingBlock | undefined {
  const text = filled(part["text"]);
  if (text === undefined) return undefined;
  if (part["type"] === TEXT) return { type: "text", text };
  if (part["type"] === REASONING) return { type: "thinking", thinking: text };
  return undefined;
}

interface SessionFields {
  readonly sessionId: string;
  readonly parentId: string | undefined;
  readonly directory: string;
  readonly title: string;
  readonly created: number;
  readonly updated: number;
  readonly archived: number | undefined;
  readonly row?: Data;
}

export class OpencodeSession {
  readonly sessionId: string;
  readonly parentId: string | undefined;
  readonly directory: string;
  readonly title: string;
  readonly created: number;
  readonly updated: number;
  readonly archived: number | undefined;
  // The whole session row as opencode stored it.
  readonly row: Data;

  constructor(fields: SessionFields) {
    this.sessionId = fields.sessionId;
    this.parentId = fields.parentId;
    this.directory = fields.directory;
    this.title = fields.title;
    this.created = fields.created;
    this.updated = fields.updated;
    this.archived = fields.archived;
    this.row = fields.row ?? {};
  }

  static of(row: Data): OpencodeSession {
    const id = row["id"];
    const archived = row["time_archived"];
    return new OpencodeSession({
      // str() of Python gives "None" for a missing id, String() "undefined"; the id is
      // the primary key of the row, so opencode always has one.
      sessionId: typeof id === "string" ? id : String(id),
      parentId: textOf(row["parent_id"]),
      directory: textOf(row["directory"]) ?? "",
      title: textOf(row["title"]) ?? "",
      created: whole(row["time_created"]),
      updated: whole(row["time_updated"]),
      archived: Number.isInteger(archived) ? whole(archived) : undefined,
      row,
    });
  }

  get fileName(): string {
    const stamp = isoMs(this.created).replaceAll(":", "-").replaceAll(".", "-");
    return `${stamp}_${this.sessionId}.jsonl`;
  }

  get name(): string | undefined {
    const title = pythonStrip(this.title);
    return title === "" || DEFAULT_TITLE.test(title) ? undefined : title;
  }

  get version(): string | undefined {
    return textOf(this.row["version"]);
  }
}

interface MessageFields {
  readonly messageId: string;
  readonly created: number;
  readonly data: Data;
  readonly columns?: Data;
}

export class OpencodeMessage {
  readonly messageId: string;
  readonly created: number;
  readonly data: Data;
  // The other columns of the message row: times and the like.
  readonly columns: Data;

  constructor(fields: MessageFields) {
    this.messageId = fields.messageId;
    this.created = fields.created;
    this.data = fields.data;
    this.columns = fields.columns ?? {};
  }

  get finished(): number {
    const completed = whole(objectOf(this.data["time"])["completed"]);
    return completed === 0 ? this.created : completed;
  }
}
