import type { ChatLine, ChatPart } from "./components/shared";

/** Default per-chunk event cap for a group card; `0` disables splitting. */
export const DEFAULT_EVENTS_GROUP_LIMIT = 111;

export type ChatGroup =
  | { kind: "message"; message: ChatLine; index: number }
  | { kind: "tool-image"; message: ChatLine; index: number; toolName?: string }
  | { kind: "group"; messages: ChatLine[]; startIndex: number; endIndex: number; part?: number; partCount?: number };

interface EventChunk {
  messages: ChatLine[];
  startIndex: number;
}

export function groupChatMessages(messages: ChatLine[], indexOffset = 0, eventLimit = 0): ChatGroup[] {
  const groups: ChatGroup[] = [];
  let eventChunks: EventChunk[] = [];
  let eventMessages: ChatLine[] = [];
  let eventStartIndex = 0;

  const pushEvent = (message: ChatLine, index: number) => {
    if (eventLimit > 0 && eventMessages.length === eventLimit) {
      eventChunks.push({ messages: eventMessages, startIndex: eventStartIndex });
      eventMessages = [];
    }
    if (!eventMessages.length) eventStartIndex = index;
    eventMessages.push(message);
  };
  const flushEvents = () => {
    if (eventMessages.length) eventChunks.push({ messages: eventMessages, startIndex: eventStartIndex });
    eventMessages = [];
    if (!eventChunks.length) return;
    const partCount = eventChunks.length;
    eventChunks.forEach((chunk, chunkIndex) => {
      groups.push({
        kind: "group",
        messages: chunk.messages,
        startIndex: chunk.startIndex,
        endIndex: chunk.startIndex + chunk.messages.length - 1,
        ...(partCount > 1 ? { part: chunkIndex + 1, partCount } : {}),
      });
    });
    eventChunks = [];
  };

  messages.forEach((message, index) => {
    const readableParts = message.parts.filter((part) => isReadablePart(message, part));
    const technicalParts = message.parts.filter((part) => !isReadablePart(message, part));

    const absoluteIndex = indexOffset + index;
    const metadata = { ...(message.source === undefined ? {} : { source: message.source }), ...(message.meta === undefined ? {} : { meta: message.meta }) };
    if (technicalParts.length) pushEvent({ role: message.role, parts: technicalParts, ...metadata }, absoluteIndex);
    if (readableParts.length) {
      flushEvents();
      const role = readableParts.every((part) => part.type === "skillRead") ? "skill" : message.role;
      const readableMessage = { role, parts: readableParts, ...metadata };
      if (isToolImageMessage(readableMessage)) {
        const toolName = toolNameFromParts(technicalParts);
        groups.push({ kind: "tool-image", message: toolImageMessage(readableMessage, technicalParts), index: absoluteIndex, ...(toolName === undefined ? {} : { toolName }) });
      } else {
        groups.push({ kind: "message", message: readableMessage, index: absoluteIndex });
      }
    }
  });
  flushEvents();
  return groups;
}

export function summarizeChatGroup(messages: ChatLine[]): string {
  if (messages.every((message) => message.source === "compaction")) return `${String(messages.length)} history compaction ${messages.length === 1 ? "summary" : "summaries"}`;
  if (messages.every((message) => message.source === "branch_summary")) return `${String(messages.length)} branch ${messages.length === 1 ? "summary" : "summaries"}`;
  const counts = messages.reduce<Record<string, number>>((acc, message) => {
    acc[message.role] = (acc[message.role] ?? 0) + 1;
    return acc;
  }, {});
  const details = Object.entries(counts).map(([role, count]) => `${String(count)} ${role}`).join(" · ");
  return `${String(messages.length)} ${messages.length === 1 ? "event" : "events"}${details !== "" ? ` · ${details}` : ""}`;
}

/** The `part N/M` prefix for a group chunk whose series was split into more than one chunk. */
export function chatGroupPartLabel(part: number, partCount: number): string {
  return `part ${String(part)}/${String(partCount)}`;
}

/**
 * A live call line holds its result images under the answer's metadata, which
 * the call's card already shows; the images get the call's end time instead,
 * as a stored tool result has.
 */
function toolImageMessage(message: ChatLine, technicalParts: ChatPart[]): ChatLine {
  const calls = technicalParts.flatMap((part) => part.type === "toolExecution" ? [part] : []);
  if (calls.length === 0) return message;
  const endedAt = calls.at(-1)?.endedAt;
  return { role: message.role, parts: message.parts, ...(message.source === undefined ? {} : { source: message.source }), ...(endedAt === undefined ? {} : { meta: { timestamp: endedAt } }) };
}

function isToolImageMessage(message: ChatLine): boolean {
  return message.role === "tool" && message.parts.length > 0 && message.parts.every((part) => part.type === "image");
}

function toolNameFromParts(parts: ChatPart[]): string | undefined {
  for (const part of parts) {
    if ((part.type === "toolCall" || part.type === "toolExecution" || part.type === "toolResult") && part.toolName !== "") return part.toolName;
  }
  return undefined;
}

function isReadablePart(message: ChatLine, part: ChatPart): boolean {
  if (message.source === "compaction" || message.source === "branch_summary") return false;
  if (part.type === "skillInvocation" || part.type === "skillRead" || part.type === "image" || part.type === "askUserRecord" || part.type === "notice") return true;
  return part.type === "text" && (message.role === "user" || message.role === "assistant" || message.role === "system" || message.role === "bash");
}
