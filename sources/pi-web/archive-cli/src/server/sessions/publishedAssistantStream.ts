import type { ToolInputOperation } from "../../shared/apiTypes.js";
import { applyToolInputSplice, diffToolInput } from "../../shared/toolInputStream.js";

interface ToolInputState {
  type: "toolCall";
  toolCallId: string;
  toolName: string;
  revision: number;
  args: unknown;
}

type PublishedBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string }
  | ToolInputState;

/** A `tool.input` event without its stream identity and time. */
export interface ToolInputUpdate {
  toolCallId: string;
  toolName: string;
  revision: number;
  operation: ToolInputOperation;
}

/**
 * One assistant answer as its live events showed it to clients: text and
 * thinking accumulated from published deltas, tool-call arguments from published
 * `tool.input` operations. The SDK message can already hold later chunks while an
 * event waits for extension hooks, and it carries provider-only fields, so the
 * join snapshot uses this copy instead.
 */
export class PublishedAssistantStream {
  private readonly blocks = new Map<number, PublishedBlock>();

  private constructor(private readonly head: Record<string, unknown>) {}

  /** Keep the `message_start` fields; its content is not published live, so it is dropped. */
  static start(message: unknown): PublishedAssistantStream {
    const entries = isRecord(message) ? Object.entries(message) : [];
    return new PublishedAssistantStream(Object.fromEntries(entries.flatMap(([key, value]) => {
      const copy = key === "content" ? undefined : jsonCopy(value);
      return copy === undefined ? [] : [[key, copy] as const];
    })));
  }

  appendText(contentIndex: number, text: string): void {
    const block = this.blocks.get(contentIndex);
    const previous = block?.type === "text" ? block.text : "";
    this.blocks.set(contentIndex, { type: "text", text: previous + text });
  }

  appendThinking(contentIndex: number, thinking: string): void {
    const block = this.blocks.get(contentIndex);
    const previous = block?.type === "thinking" ? block.thinking : "";
    this.blocks.set(contentIndex, { type: "thinking", thinking: previous + thinking });
  }

  /**
   * Record the parsed arguments of the call at `contentIndex` and return what to
   * publish. Call start and end always publish a `set`; a chunk publishes a
   * `splice` when one string changed, a `set` for any other change and nothing
   * when the parse is unchanged. Revisions of a block only grow.
   */
  updateToolInput(contentIndex: number, block: unknown, chunk: boolean): ToolInputUpdate | undefined {
    const toolCallId = getString(block, "id") ?? "";
    if (toolCallId === "") return undefined;
    const toolName = getString(block, "name") ?? "";
    const args = getProperty(block, "arguments") ?? {};
    const previous = this.blocks.get(contentIndex);
    const revision = (previous?.type === "toolCall" ? previous.revision : 0) + 1;
    const current = previous?.type === "toolCall" && previous.toolCallId === toolCallId
      && previous.toolName === toolName ? previous : undefined;
    if (chunk && current !== undefined) {
      const change = diffToolInput(current.args, args);
      if (change === undefined) return undefined;
      const spliced = change.op === "splice"
        ? applyToolInputSplice(current.args, change.path, change.offset, change.text)
        : undefined;
      if (change.op === "splice" && spliced !== undefined) {
        this.blocks.set(contentIndex, { type: "toolCall", toolCallId, toolName, revision, args: spliced.args });
        const { path, offset, text } = change;
        return {
          toolCallId, toolName, revision,
          operation: { op: "splice", path, offset, text, baseRevision: current.revision },
        };
      }
    }
    const copy = jsonCopy(args) ?? {};
    this.blocks.set(contentIndex, { type: "toolCall", toolCallId, toolName, revision, args: copy });
    return { toolCallId, toolName, revision, operation: { op: "set", args: copy } };
  }

  /** The published answer as an SDK-shaped assistant message with each call's input revision. */
  message(): Record<string, unknown> {
    const content = [...this.blocks.entries()]
      .sort(([left], [right]) => left - right)
      .map(([, block]) => block.type === "toolCall"
        ? {
          type: "toolCall", id: block.toolCallId, name: block.toolName,
          arguments: block.args, inputRevision: block.revision,
        }
        : block);
    return { ...this.head, content };
  }
}

function jsonCopy(value: unknown): unknown {
  const stringify: (input: unknown) => string | undefined = JSON.stringify;
  const json = stringify(value);
  if (json === undefined) return undefined;
  const parsed: unknown = JSON.parse(json);
  return parsed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function getProperty(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined;
}

function getString(value: unknown, key: string): string | undefined {
  const property = getProperty(value, key);
  return typeof property === "string" ? property : undefined;
}
