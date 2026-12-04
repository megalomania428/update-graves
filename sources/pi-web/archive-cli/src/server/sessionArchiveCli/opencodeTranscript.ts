import type {
  AssistantMessage,
  CompactionPart,
  FilePart,
  ReasoningPart,
  TextPart,
  ToolPart,
  UserMessage,
} from "@opencode-ai/sdk/v2";
import { textOf } from "./common.js";
import { isObject, objectOf, whole, type JsonPath } from "./json.js";
import {
  assistantText,
  hasOpencodeUsage,
  OPENCODE_API,
  opencodeError,
  opencodeStopReason,
  opencodeUsage,
  type OpencodeMessage,
} from "./opencodeValues.js";
import {
  MESSAGE_RECORD,
  messageRecord,
  PART_RECORD,
  type PiSessionWriter,
} from "./sessionWriter.js";
import { attachmentBlock, type AttachmentBlock } from "./toolArgs.js";
import { Moved, storedPart, type OpencodePart, type ToolCall } from "./toolParts.js";
import { ToolPlan } from "./toolPlan.js";

type Data = Readonly<Record<string, unknown>>;
type ContentBlock =
  | NonNullable<ReturnType<typeof assistantText>>
  | ReturnType<ToolCall["block"]>;

const USER = "user" satisfies UserMessage["role"];
const ASSISTANT = "assistant" satisfies AssistantMessage["role"];
const TEXT = "text" satisfies TextPart["type"];
const REASONING = "reasoning" satisfies ReasoningPart["type"];
const FILE = "file" satisfies FilePart["type"];
const TOOL = "tool" satisfies ToolPart["type"];
const COMPACTION = "compaction" satisfies CompactionPart["type"];
// opencode never gives the model such a file; any contents it read are a synthetic text
// of the message. The script makes a note of it (q1-plain).
const INLINED_FILES: ReadonlySet<string> = new Set([
  "text/plain",
  "application/x-directory",
]);

// The content of a pi assistant message from the parts of an opencode message, with
// where each text went and the tool calls of each tool part.
interface AssistantContent {
  readonly blocks: readonly ContentBlock[];
  readonly texts: ReadonlyMap<string, JsonPath>;
  readonly plans: readonly ToolPlan[];
}

function assistantContent(
  parts: readonly OpencodePart[],
  version: string | undefined,
  finished: number,
): AssistantContent {
  const blocks: ContentBlock[] = [];
  const texts = new Map<string, JsonPath>();
  const plans: ToolPlan[] = [];
  for (const part of parts) {
    const block = assistantText(part.data);
    if (block !== undefined) {
      texts.set(part.partId, ["message", "content", blocks.length, block.type]);
      blocks.push(block);
    } else if (part.data["type"] === TOOL) {
      const plan = new ToolPlan(part, version, finished);
      for (const call of plan.calls) {
        call.blockIndex = blocks.length;
        blocks.push(call.block());
      }
      plans.push(plan);
    }
  }
  return { blocks, texts, plans };
}

function single(parts: readonly OpencodePart[]): OpencodePart | undefined {
  return parts.length === 1 ? parts[0] : undefined;
}

function joined(parts: readonly OpencodePart[]): string {
  return parts.map((part) => textOf(part.data["text"]) ?? "").join("\n\n");
}

// Turns opencode messages with their parts into the entries of one pi session: the
// standard entries, each followed by a custom entry with the rest of opencode data.
export class OpencodeTranscript {
  private readonly writer: PiSessionWriter;
  private readonly version: string | undefined;
  private provider: string | undefined;
  private modelId: string | undefined;
  // The first entry of each message by its id, where the tail of a compaction starts.
  private readonly entries = new Map<string, string>();
  private readonly order: string[] = [];
  // The summary comes with the next assistant message.
  private compaction: Data | undefined;

  constructor(writer: PiSessionWriter, version: string | undefined) {
    this.writer = writer;
    this.version = version;
  }

  add(message: OpencodeMessage, parts: readonly OpencodePart[]): void {
    const role = message.data["role"];
    if (role === USER) {
      this.user(message, parts);
    } else if (role !== ASSISTANT) {
      this.record(message, parts, new Map(), new Set());
    } else if (!(message.data["summary"] === true && this.compact(message, parts))) {
      this.assistant(message, parts);
    }
    this.order.push(message.messageId);
  }

  // The tail starts at the first message from tail_start_id that left entries.
  private firstKept(tail: string | undefined): string {
    if (tail === undefined || tail === "") return "";
    const start = this.order.indexOf(tail);
    if (start < 0) return "";
    for (const messageId of this.order.slice(start)) {
      const entryId = this.entries.get(messageId);
      if (entryId !== undefined) return entryId;
    }
    return "";
  }

  private addEntry(
    messageId: string,
    kind: string,
    momentMs: number,
    fields: Data,
  ): string {
    const entryId = this.writer.add(kind, momentMs, fields);
    if (!this.entries.has(messageId)) this.entries.set(messageId, entryId);
    return entryId;
  }

  // Everything of the message that the standard entries do not hold; a tool part has a
  // custom entry of its own after its results.
  private record(
    message: OpencodeMessage,
    parts: readonly OpencodePart[],
    moved: ReadonlyMap<string, readonly Moved[]>,
    tools: ReadonlySet<string>,
  ): void {
    const items = parts.map((part) =>
      tools.has(part.partId)
        ? { partID: part.partId, record: PART_RECORD }
        : storedPart(part, moved.get(part.partId) ?? []),
    );
    this.writer.add("custom", message.created, {
      customType: MESSAGE_RECORD,
      data: messageRecord(message, items),
    });
  }

  private model(message: OpencodeMessage, provider: unknown, modelId: unknown): void {
    if (typeof provider !== "string" || typeof modelId !== "string") return;
    if (provider === "" || modelId === "") return;
    if (provider === this.provider && modelId === this.modelId) return;
    this.provider = provider;
    this.modelId = modelId;
    this.addEntry(message.messageId, "model_change", message.created, {
      provider,
      modelId,
    });
  }

  private user(message: OpencodeMessage, parts: readonly OpencodePart[]): void {
    const model = objectOf(message.data["model"]);
    this.model(message, model["providerID"], model["modelID"]);
    const content: AttachmentBlock[] = [];
    const texts = new Map<string, number>();
    for (const part of parts) {
      const kind = part.data["type"];
      const text = textOf(part.data["text"]);
      if (kind === TEXT) {
        // opencode shows an ignored text only to the user and keeps it from the model,
        // where the script makes a user text of it (q1-ignored).
        if (text === undefined || text === "" || part.data["ignored"] === true) continue;
        texts.set(part.partId, content.length);
        content.push({ type: "text", text });
      } else if (kind === FILE) {
        if (INLINED_FILES.has(textOf(part.data["mime"]) ?? "")) continue;
        content.push(attachmentBlock(part.data));
      } else if (kind === COMPACTION) {
        this.compaction = part.data;
      }
    }
    const moved = new Map<string, Moved[]>();
    if (content.length > 0) {
      const entryId = this.addEntry(message.messageId, "message", message.created, {
        message: { role: USER, content, timestamp: message.created },
      });
      for (const [partId, index] of texts) {
        const target = ["message", "content", index, "text"];
        moved.set(partId, [new Moved(["text"], entryId, target)]);
      }
    }
    this.record(message, parts, moved, new Set());
  }

  private assistant(message: OpencodeMessage, parts: readonly OpencodePart[]): void {
    const data = message.data;
    this.model(message, data["providerID"], data["modelID"]);
    const built = assistantContent(parts, this.version, message.finished);
    const error = opencodeError(data);
    const steps = parts.map((part) => part.data);
    // An empty message still keeps its usage: pi drops it from the model context.
    const empty = built.blocks.length === 0 && error === undefined;
    if (empty && !hasOpencodeUsage(data, steps)) {
      this.record(message, parts, new Map(), new Set());
      return;
    }
    const stop = opencodeStopReason(data);
    // pi drops a reply that stopped with an error or an abort before the provider, but
    // not the tool results after it, and the provider refuses results without their
    // calls. A reply with calls stays in the context as toolUse (q1-tools).
    const calls = built.plans.some((plan) => plan.calls.length > 0);
    const reply = {
      role: ASSISTANT,
      content: built.blocks,
      api: OPENCODE_API,
      provider: textOf(data["providerID"]) ?? "",
      model: textOf(data["modelID"]) ?? "",
      usage: opencodeUsage(data, steps),
      stopReason: calls && (stop === "error" || stop === "aborted") ? "toolUse" : stop,
      timestamp: message.created,
      ...(error === undefined ? {} : { errorMessage: error }),
    };
    const entryId = this.addEntry(message.messageId, "message", message.created, {
      message: reply,
    });
    const moved = new Map<string, Moved[]>();
    for (const [partId, target] of built.texts) {
      moved.set(partId, [new Moved(["text"], entryId, target)]);
    }
    const tools = new Set(built.plans.map((plan) => plan.part.partId));
    this.record(message, parts, moved, tools);
    for (const plan of built.plans) this.toolResults(message, plan, entryId);
  }

  private toolResults(message: OpencodeMessage, plan: ToolPlan, entryId: string): void {
    const results = plan.calls.map((call) =>
      this.addEntry(message.messageId, "message", plan.moment, {
        message: call.result(plan.moment),
      }),
    );
    this.writer.add("custom", plan.moment, {
      customType: PART_RECORD,
      data: plan.record(message.messageId, entryId, results),
    });
  }

  private compact(message: OpencodeMessage, parts: readonly OpencodePart[]): boolean {
    const texts = parts.filter((part) => assistantText(part.data) !== undefined);
    const summaries = texts.filter((part) => part.data["type"] === TEXT);
    const thoughts = texts.filter((part) => part.data["type"] === REASONING);
    const pending = objectOf(this.compaction);
    this.compaction = undefined;
    // A failed compaction stays an ordinary message with its error. opencode takes a
    // summary with an error for a failed one even with a text (q2-summary).
    if (summaries.length === 0 || isObject(message.data["error"])) return false;
    const data = message.data;
    this.model(message, data["providerID"], data["modelID"]);
    const fields = OpencodeTranscript.compaction(
      message,
      summaries,
      thoughts,
      parts,
      this.firstKept(textOf(pending["tail_start_id"])),
    );
    const { messageId, created } = message;
    const entryId = this.addEntry(messageId, "compaction", created, fields);
    const moved = new Map<string, Moved[]>();
    // A single text is kept only where the compaction holds it.
    const summary = single(summaries);
    if (summary !== undefined) {
      moved.set(summary.partId, [new Moved(["text"], entryId, ["summary"])]);
    }
    const thought = single(thoughts);
    if (thought !== undefined) {
      const target = ["details", "reasoning"];
      moved.set(thought.partId, [new Moved(["text"], entryId, target)]);
    }
    this.record(message, parts, moved, new Set());
    return true;
  }

  private static compaction(
    message: OpencodeMessage,
    summaries: readonly OpencodePart[],
    thoughts: readonly OpencodePart[],
    parts: readonly OpencodePart[],
    firstKept: string,
  ): Data {
    const usage = opencodeUsage(
      message.data,
      parts.map((part) => part.data),
    );
    const before = whole(usage.input) + whole(usage.cacheRead) + whole(usage.cacheWrite);
    // The rest of the summarizing message stays with the compaction.
    const reasoning = joined(thoughts);
    return {
      summary: joined(summaries),
      firstKeptEntryId: firstKept,
      tokensBefore: before,
      usage,
      ...(reasoning === "" ? {} : { details: { reasoning } }),
    };
  }
}
