import type {
  AssistantMessage,
  CompactionPart,
  FilePart,
  TextPart,
  UserMessage,
} from "@opencode-ai/sdk/v2";
import { textOf } from "./common.js";
import { objectOf } from "./json.js";
import type { OpencodeMessage } from "./opencodeValues.js";
import {
  MESSAGE_RECORD,
  messageRecord,
  PART_RECORD,
  type PiSessionWriter,
} from "./sessionWriter.js";
import { attachmentBlock, type AttachmentBlock } from "./toolArgs.js";
import { Moved, storedPart, type OpencodePart } from "./toolParts.js";

type Data = Readonly<Record<string, unknown>>;

const USER = "user" satisfies UserMessage["role"];
const ASSISTANT = "assistant" satisfies AssistantMessage["role"];
const TEXT = "text" satisfies TextPart["type"];
const FILE = "file" satisfies FilePart["type"];
const COMPACTION = "compaction" satisfies CompactionPart["type"];
// opencode never gives the model such a file; any contents it read are a synthetic text
// of the message. The script makes a note of it (q1-plain).
const INLINED_FILES: ReadonlySet<string> = new Set([
  "text/plain",
  "application/x-directory",
]);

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
    // Step 063 ports the replies and compactions of the assistant (q1-stub).
    if (role === ASSISTANT) throw new Error("not implemented yet: opencode assistant");
    if (role === USER) {
      this.user(message, parts);
    } else {
      this.record(message, parts, new Map(), new Set());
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
}
