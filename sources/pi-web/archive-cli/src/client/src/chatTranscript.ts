import type { SessionStreamSnapshot } from "./api";
import { appendText, appendThinking, askUserRecordFromToolDetails, normalizeMessage, normalizeMessages, previewFromDetails, summarizeArgs, textMessage } from "./chatMessages";
import { applyToolInputSplice } from "../../shared/toolInputStream";
import type { ChatLine, ChatUsage, ToolExecutionPart } from "./components/shared";
import { appendShellChunk, finalizeShellMessage, shellStartMessage } from "./shellMessages";
import type { SessionUiEvent } from "./sessionSocket";

type ToolResultImage = Extract<ChatLine["parts"][number], { type: "image" }>;
type ToolInputEvent = Extract<SessionUiEvent, { type: "tool.input" }>;

interface ToolResultPresentation {
  images: ToolResultImage[];
  meta?: ChatLine["meta"];
}

interface ToolResultUpdate {
  toolCallId?: string;
  toolName: string;
  text: string;
  isError: boolean;
  content: unknown;
  details: unknown;
  presentation: ToolResultPresentation;
  /** The result message written to the session, not the earlier end of the execution. */
  final: boolean;
  endedAt?: string;
  usage?: ChatUsage;
}

/**
 * Seed the in-flight partial assistant message on top of committed history at
 * join time. `partial` is the browser-projected `AssistantMessage` from the
 * stream snapshot (or `null`/`undefined` when the session is not mid
 * assistant-message stream). The partial is normalized the same way a streamed
 * message is (text/thinking parts plus any in-progress tool call parts kept on
 * the assistant line), so live `assistant.delta`/`assistant.thinking.delta`
 * events append onto it and `message.end` reconciles it into the finalized shape.
 * This returns a new in-memory message list only; it never writes to the raw
 * history cache.
 */
export function seedStreamingPartial(messages: ChatLine[], partial: unknown): ChatLine[] {
  if (partial === null || partial === undefined) return messages;
  // Normalize the same way committed history is (coalescing an in-progress tool
  // call into a `toolExecution` line) so the seeded partial renders identically
  // to its finalized form and live `tool.*` events can target it by call id.
  const lines = normalizeMessages([partial]);
  return lines.length === 0 ? messages : [...messages, ...lines];
}

/**
 * Replay the join-time progress of still-executing tools and of a running user
 * `!` shell command. Neither is in committed history or the partial, and the
 * live events that carried them are at or below the snapshot watermark, so
 * without this a running tool shows no output until its next update arrives.
 */
export function seedRunningWork(messages: ChatLine[], snapshot: Pick<SessionStreamSnapshot, "tools" | "shells">): ChatLine[] {
  const seeded = (snapshot.tools ?? []).reduce((next, tool) => {
    const updated = updateToolExecution(next, tool.toolCallId, (part) => {
      const merged = mergeToolExecutionUpdate(part, { type: "tool.update", ...tool });
      return tool.startedAt === undefined ? merged : { ...merged, startedAt: tool.startedAt };
    });
    if (updated === next || tool.end === undefined) return updated;
    return applyTranscriptEvent(updated, {
      type: "tool.end", ...tool, isError: tool.end.isError, ...(tool.end.at === undefined ? {} : { at: tool.end.at }),
    }) ?? updated;
  }, messages);
  return (snapshot.shells ?? []).reduce((next, shell) => {
    const started = [...next, shellStartMessage(shell.command, shell.excludeFromContext, shell.startedAt)];
    const output = shell.output === "" ? started : appendShellChunk(started, shell.output);
    return shell.end === undefined ? output : finalizeShellMessage(output, { type: "shell.end", ...shell.end, output: shell.output });
  }, seeded);
}

export function applyTranscriptEvent(messages: ChatLine[], event: SessionUiEvent): ChatLine[] | undefined {
  if (event.type === "message.append") return appendNewMessage(messages, event.message);
  if (event.type === "assistant.delta") {
    return appendAssistantStream(messages, event.streamId, (lines) => appendText(lines, "assistant", event.text, event.timestamp));
  }
  if (event.type === "assistant.thinking.delta") {
    return appendAssistantStream(messages, event.streamId, (lines) => appendThinking(lines, event.text, event.timestamp));
  }
  if (event.type === "tool.input") return applyToolInputEvent(messages, event).messages;
  if (event.type === "tool.start") return appendToolExecutionStart(messages, event);
  if (event.type === "tool.update") return updateToolExecution(messages, event.toolCallId, (part) => mergeToolExecutionUpdate(part, event));
  if (event.type === "tool.end") {
    return finalizeToolExecution(messages, {
      toolCallId: event.toolCallId,
      toolName: event.toolName,
      text: event.text,
      isError: event.isError,
      content: event.content,
      details: event.details,
      presentation: toolResultPresentation({ role: "toolResult", content: event.content }),
      final: false,
      ...(event.at === undefined ? {} : { endedAt: event.at }),
    });
  }
  if (event.type === "shell.start") return [...messages, shellStartMessage(event.command, event.excludeFromContext, event.at)];
  if (event.type === "shell.chunk") return appendShellChunk(messages, event.chunk);
  if (event.type === "shell.end") return finalizeShellMessage(messages, event);
  if (event.type === "command.output") return [...messages, textMessage(event.level === "error" ? "system" : "tool", event.message)];
  if (event.type === "session.error") return [...messages, textMessage("system", event.message)];
  if (event.type === "message.end") return event.message === undefined ? undefined : applyFinalMessage(messages, event.message);
  return undefined;
}

function applyFinalMessage(messages: ChatLine[], rawMessage: unknown): ChatLine[] | undefined {
  const rawToolResult = toolResultFromRawMessage(rawMessage);
  if (rawToolResult !== undefined) return finalizeToolExecution(messages, rawToolResult);

  const streamId = getString(rawMessage, "streamId");
  if (streamId !== undefined && messages.some((line) => line.streamId === streamId)) {
    return replaceStreamLines(messages, rawMessage, streamId);
  }
  const ended = normalizeMessage(rawMessage);
  if (ended.length === 0) return undefined;
  const settled = withoutPendingCards(messages, skillReadCallIds(ended), { streamId });
  const displayEnded = ended
    .map((line) => line.role === "assistant" ? withoutToolCalls(line) : line)
    .filter((line) => line.parts.length > 0);
  // The answer's own lines first, then its call cards, then its error line – the history order.
  const answered = updateBeforeAnswerCards(settled, ended, (lines) => displayEnded.filter((line) => line.role !== "system").reduce((next, line) => applyFinalLine(next, line), lines));
  const withCards = withAnswerToolCards(answered, ended);
  return displayEnded.filter((line) => line.role === "system").reduce((next, line) => applyFinalLine(next, line), withCards);
}

/**
 * A finished identified answer replaces all lines it streamed – text, thinking
 * and live input cards, whatever came between them – with its history form at
 * the place of its first line, so nothing is duplicated and text after a call
 * stays below its card. A card that already started keeps its execution state
 * and takes the final call.
 */
function replaceStreamLines(messages: ChatLine[], rawMessage: unknown, streamId: string): ChatLine[] {
  const started = new Map<string, ToolExecutionPart>();
  for (const line of messages) {
    if (line.streamId !== streamId) continue;
    for (const part of line.parts) {
      if (part.type === "toolExecution" && part.toolCallId !== undefined && part.status !== "pending") {
        started.set(part.toolCallId, part);
      }
    }
  }
  const final = normalizeMessages([rawMessage]).map((line): ChatLine => ({
    ...line,
    streamId,
    parts: line.parts.map((part): ChatLine["parts"][number] => {
      if (part.type !== "toolExecution" || part.toolCallId === undefined) return part;
      const execution = started.get(part.toolCallId);
      if (execution === undefined) return part;
      return { ...execution, summary: part.summary, ...(part.args === undefined ? {} : { args: part.args }) };
    }),
  }));
  const first = messages.findIndex((line) => line.streamId === streamId);
  const next: ChatLine[] = [];
  messages.forEach((line, index) => {
    if (index === first) next.push(...final);
    if (line.streamId !== streamId) next.push(line);
  });
  return next;
}

/**
 * Drop the newest pending card of each given call that belongs to the answer
 * being settled, and lines left without parts. `message.end` owns cards without
 * a `streamId` or with its own; `tool.start` has no `streamId`, so it owns a
 * card only when no later line shows the same call. Other pending cards with
 * the same id belong to interrupted earlier answers and stay.
 */
function withoutPendingCards(
  messages: ChatLine[],
  toolCallIds: ReadonlySet<string>,
  owner: "tool-start" | { streamId: string | undefined },
): ChatLine[] {
  const newest = new Map<string, { line: number; part: number }>();
  const isCall = (part: ChatLine["parts"][number], id: string) =>
    (part.type === "skillRead" || part.type === "toolExecution") && part.toolCallId === id;
  messages.forEach((line, lineIndex) => {
    if (owner !== "tool-start" && line.streamId !== undefined && line.streamId !== owner.streamId) return;
    line.parts.forEach((part, partIndex) => {
      if (part.type === "toolExecution" && part.status === "pending" && part.toolCallId !== undefined && toolCallIds.has(part.toolCallId)) {
        newest.set(part.toolCallId, { line: lineIndex, part: partIndex });
      }
    });
  });
  if (owner === "tool-start") {
    for (const [id, at] of newest) {
      const later = messages.some((line, lineIndex) => lineIndex > at.line && line.parts.some((part) => isCall(part, id)));
      if (later) newest.delete(id);
    }
  }
  if (newest.size === 0) return messages;
  const dropped = [...newest.values()];
  return messages.flatMap((line, lineIndex) => {
    const own = dropped.filter((at) => at.line === lineIndex);
    if (own.length === 0) return [line];
    const parts = line.parts.filter((_, partIndex) => !own.some((at) => at.part === partIndex));
    return parts.length === 0 ? [] : [{ ...line, parts }];
  });
}

function skillReadCallIds(lines: ChatLine[]): Set<string> {
  return new Set(lines.flatMap((line) => line.parts.flatMap((part) =>
    part.type === "skillRead" && part.toolCallId !== undefined ? [part.toolCallId] : [])));
}

function applyFinalLine(messages: ChatLine[], displayEnded: ChatLine): ChatLine[] {
  const skillReadIndexes = findMatchingSkillReadIndexes(messages, displayEnded);
  if (skillReadIndexes.length > 0) return replaceSkillReadLines(messages, skillReadIndexes, displayEnded);
  const askUserRecord = displayEnded.parts.find((part) => part.type === "askUserRecord");
  if (askUserRecord !== undefined) return reconcileFinalAskUserRecord(messages, displayEnded, askUserRecord);
  const echo = displayEnded.role === "user" ? userEchoBeforeNotices(messages, displayEnded) : -1;
  if (echo >= 0) return [...messages.slice(0, echo), ...messages.slice(echo + 1), displayEnded];
  const last = messages.at(-1);
  if (last?.role !== displayEnded.role) return [...messages, displayEnded];
  if (displayEnded.role === "assistant" || sameMessageText(last, displayEnded)) return [...messages.slice(0, -1), displayEnded];
  return [...messages, displayEnded];
}

function reconcileFinalAskUserRecord(
  messages: ChatLine[],
  displayEnded: ChatLine,
  record: Extract<ChatLine["parts"][number], { type: "askUserRecord" }>,
): ChatLine[] {
  for (let index = messages.length - 1; index >= 0; index--) {
    if (lineHasAskUserRecord(messages[index], record)) {
      return [...messages.slice(0, index), displayEnded, ...messages.slice(index + 1)];
    }
  }
  return [...messages, displayEnded];
}

function withoutToolCalls(message: ChatLine): ChatLine {
  return { ...message, parts: message.parts.filter((part) => part.type !== "toolCall") };
}

/**
 * Apply `update` to the lines in front of the trailing tool cards of the
 * answer's own calls and keep those cards behind the result: a repeated
 * `message.end`, the join-time partial or an early `tool.start` leave them right
 * after the answer's earlier text line, which has to be replaced, not followed.
 */
function updateBeforeAnswerCards(messages: ChatLine[], ended: ChatLine[], update: (lines: ChatLine[]) => ChatLine[]): ChatLine[] {
  const callIds = new Set(ended.flatMap((line) => line.parts.flatMap((part) => part.type === "toolCall" && part.toolCallId !== undefined ? [part.toolCallId] : [])));
  const isOwnCard = (line: ChatLine | undefined) => line?.role === "tool" && line.parts.length > 0 && line.parts.every((part) => part.type === "toolExecution" && part.toolCallId !== undefined && callIds.has(part.toolCallId));
  let start = messages.length;
  while (start > 0 && isOwnCard(messages[start - 1])) start -= 1;
  if (start === messages.length) return update(messages);
  const head = messages.slice(0, start);
  const updated = update(head);
  return updated === head ? messages : [...updated, ...messages.slice(start)];
}

/**
 * As history coalescing does (an aborted answer included), the calls of a
 * finished answer become pending tool cards carrying the answer's metadata
 * (time, tokens) – the same object as on the answer's text line, if any;
 * `tool.start` then fills them in. Cards that already exist – seeded from the
 * join-time partial or started before this `message.end` – get the final
 * metadata and the final call (its summary and arguments may have been cut
 * mid-stream); a repeated `message.end` moves them to its new metadata object, the one its text line now has. Skill reads are
 * `skillRead` parts, not calls.
 */
function withAnswerToolCards(messages: ChatLine[], ended: ChatLine[]): ChatLine[] {
  const answer = ended.find((line) => line.role === "assistant");
  const meta = answer?.meta;
  if (answer === undefined || meta === undefined) return messages;
  const calls = new Map(answer.parts.flatMap((part) => part.type === "toolCall" && part.toolCallId !== undefined && part.toolCallId !== "" ? [[part.toolCallId, part] as const] : []));
  const callOf = (part: ChatLine["parts"][number]) => part.type === "toolExecution" && part.toolCallId !== undefined ? calls.get(part.toolCallId) : undefined;
  const isOwnCard = (line: ChatLine) => line.meta !== meta && line.parts.some((part) => callOf(part) !== undefined);
  const finalize = (line: ChatLine): ChatLine => ({
    ...line,
    meta,
    parts: line.parts.map((part) => {
      const call = callOf(part);
      if (part.type !== "toolExecution" || call === undefined) return part;
      return { ...part, summary: call.summary, ...(call.args === undefined ? {} : { args: call.args }) };
    }),
  });
  const seeded = messages.some(isOwnCard) ? messages.map((line) => isOwnCard(line) ? finalize(line) : line) : messages;
  const cards = answer.parts.flatMap((part): ChatLine[] => {
    if (part.type !== "toolCall" || part.toolCallId === undefined || part.toolCallId === "") return [];
    const callId = part.toolCallId;
    if (seeded.some((line) => line.parts.some((existing) => existing.type === "toolExecution" && existing.toolCallId === callId))) return [];
    const execution: ToolExecutionPart = {
      type: "toolExecution",
      toolCallId: part.toolCallId,
      toolName: part.toolName,
      summary: part.summary,
      ...(part.args === undefined ? {} : { args: part.args }),
      status: "pending",
    };
    return [{ role: "tool", parts: [execution], meta }];
  });
  return cards.length === 0 ? seeded : [...seeded, ...cards];
}

/**
 * `tool.start` for a call already shown as a pending card – by a tool-only
 * answer or by the join-time partial. The started call replaces the summary and
 * arguments, which a partial may have cut mid-stream.
 */
function startPendingToolExecution(messages: ChatLine[], event: Extract<SessionUiEvent, { type: "tool.start" }>): ChatLine[] {
  const pending = messages.some((line) => line.parts.some((part) => part.type === "toolExecution" && part.toolCallId === event.toolCallId && part.status === "pending"));
  if (!pending) return messages;
  return updateToolExecution(messages, event.toolCallId, (part) => ({
    ...part,
    status: "running",
    summary: event.summary || summarizeArgs(event.args),
    ...(event.args === undefined ? {} : { args: event.args }),
    ...(event.at === undefined ? {} : { startedAt: event.at }),
  }));
}

function parseSkillReadPath(path: string | undefined): { name: string; path: string } | undefined {
  if (path === undefined || path === "") return undefined;
  const normalized = path.replace(/\\/g, "/");
  if (!normalized.endsWith("/SKILL.md") && normalized !== "SKILL.md") return undefined;
  const name = normalized.split("/").at(-2);
  if (name === undefined || name === "") return undefined;
  return { name, path };
}

function appendToolExecutionStart(messages: ChatLine[], event: Extract<SessionUiEvent, { type: "tool.start" }>): ChatLine[] {
  const skillRead = event.toolName === "read" ? parseSkillReadPath(getString(event.args, "path")) : undefined;
  if (skillRead !== undefined) {
    const settled = withoutPendingCards(messages, new Set([event.toolCallId]), "tool-start");
    return appendLine(settled, { role: "skill", parts: [{ type: "skillRead", ...skillRead, ...(event.toolCallId === "" ? {} : { toolCallId: event.toolCallId }) }], ...(event.at === undefined ? {} : { meta: { timestamp: event.at } }) });
  }
  const started = startPendingToolExecution(messages, event);
  if (started !== messages) return started;

  const part: ToolExecutionPart = {
    type: "toolExecution",
    ...(event.toolCallId === "" ? {} : { toolCallId: event.toolCallId }),
    toolName: event.toolName,
    summary: event.summary || summarizeArgs(event.args),
    ...(event.args === undefined ? {} : { args: event.args }),
    status: "running",
    ...(event.at === undefined ? {} : { startedAt: event.at }),
  };
  return [...messages, { role: "tool", parts: [part] }];
}

function mergeToolExecutionUpdate(part: ToolExecutionPart, event: Extract<SessionUiEvent, { type: "tool.update" }>): ToolExecutionPart {
  const preview = previewFromDetails(event.details) ?? part.preview;
  return {
    ...part,
    status: part.status === "pending" ? "running" : part.status,
    ...(event.text === "" ? {} : { resultText: event.text }),
    ...(event.content === undefined ? {} : { content: event.content }),
    ...(event.details === undefined ? {} : { details: event.details }),
    ...(preview === undefined ? {} : { preview }),
  };
}

/**
 * Apply streamed tool-call input to the call's pending card, creating the card on
 * a `set`. A `splice` applies only on top of the card's revision; `gap` reports a
 * missing card or revision, which only a fresh snapshot repairs. Repeated or older
 * revisions and cards that already started are left alone. Only cards of the event's
 * own answer count, since a provider may repeat call ids between answers.
 */
export function applyToolInputEvent(messages: ChatLine[], event: ToolInputEvent): { messages: ChatLine[]; gap: boolean } {
  if (event.toolCallId === "") return { messages, gap: false };
  const { operation } = event;
  const lineIndex = findInputLineIndex(messages, event);
  const part = lineIndex < 0 ? undefined : messages[lineIndex]?.parts.find(
    (candidate): candidate is ToolExecutionPart => candidate.type === "toolExecution" && candidate.toolCallId === event.toolCallId);
  if (part === undefined) {
    return operation.op === "set"
      ? { messages: [...messages, inputCard(event, operation.args)], gap: false }
      : { messages, gap: true };
  }
  const current = part.inputRevision ?? 0;
  if (part.status !== "pending" || event.revision <= current) return { messages, gap: false };
  const next = operation.op === "set"
    ? { args: operation.args }
    : operation.baseRevision === current
      ? applyToolInputSplice(part.args, operation.path, operation.offset, operation.text)
      : undefined;
  if (next === undefined) return { messages, gap: true };
  const line = messages[lineIndex];
  if (line === undefined) return { messages, gap: false };
  const updatedLine = {
    ...line,
    parts: line.parts.map((candidate) => candidate === part ? {
      ...part,
      toolName: event.toolName,
      summary: summarizeArgs(next.args),
      args: next.args,
      inputRevision: event.revision,
    } : candidate),
  };
  return { messages: [...messages.slice(0, lineIndex), updatedLine, ...messages.slice(lineIndex + 1)], gap: false };
}

function findInputLineIndex(messages: ChatLine[], event: ToolInputEvent): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    const line = messages[index];
    if (line?.streamId === event.streamId && line.parts.some((part) =>
      part.type === "toolExecution" && part.toolCallId === event.toolCallId)) return index;
  }
  return -1;
}

function inputCard(event: ToolInputEvent, args: unknown): ChatLine {
  const execution: ToolExecutionPart = {
    type: "toolExecution",
    toolCallId: event.toolCallId,
    toolName: event.toolName,
    summary: summarizeArgs(args),
    args,
    status: "pending",
    inputRevision: event.revision,
  };
  return {
    role: "tool",
    parts: [execution],
    streamId: event.streamId,
    ...(event.timestamp === undefined ? {} : { meta: { timestamp: event.timestamp } }),
  };
}

/**
 * Live text and thinking of an identified answer extend its newest line when that
 * is its text, or start a line right after its newest card, so text that follows a
 * call stays below the call as in history. Without an identity the tail is extended.
 */
function appendAssistantStream(messages: ChatLine[], streamId: string | undefined, append: (lines: ChatLine[]) => ChatLine[]): ChatLine[] {
  if (streamId === undefined) return append(messages);
  let index = messages.length - 1;
  while (index >= 0 && messages[index]?.streamId !== streamId) index -= 1;
  const line = messages[index];
  const target = line?.role === "assistant" ? [line] : [];
  const appended = append(target);
  if (appended === target) return messages;
  const updated = appended.map((next) => ({ ...next, streamId }));
  if (line === undefined) return [...messages, ...updated];
  return [...messages.slice(0, index + 1 - target.length), ...updated, ...messages.slice(index + 1)];
}

function finalizeToolExecution(messages: ChatLine[], result: ToolResultUpdate): ChatLine[] {
  const { toolCallId, toolName, text, isError, content, details, presentation, final, endedAt, usage } = result;
  const card = findToolCard(messages, toolCallId);
  const detached = card !== undefined && messages.slice(card.lineIndex + 1).some((line) => line.role === "notice");
  const cardPresentation = detached ? { ...presentation, images: [] } : presentation;
  const updated = updateToolExecution(messages, toolCallId, (part) => {
    const preview = previewFromDetails(details) ?? part.preview;
    return {
      ...part,
      status: isError ? "error" : "success",
      resultText: text,
      ...(content === undefined ? {} : { content }),
      ...(details === undefined ? {} : { details }),
      ...(preview === undefined ? {} : { preview }),
      ...(part.endedAt !== undefined || endedAt === undefined ? {} : { endedAt }),
      ...(usage === undefined ? {} : { usage }),
    };
  }, (line) => reconcileToolResultPresentation(line, cardPresentation));

  let finalized = card !== undefined && detached ? placeDetachedImages(updated, card.lineIndex, card.part.toolCallId ?? "", presentation, final) : updated;
  if (updated === messages) {
    const preview = previewFromDetails(details);
    const part: ToolExecutionPart = {
      type: "toolExecution",
      ...(toolCallId === undefined || toolCallId === "" ? {} : { toolCallId }),
      toolName,
      summary: summarizeArgs(content),
      status: isError ? "error" : "success",
      resultText: text,
      ...(content === undefined ? {} : { content }),
      ...(details === undefined ? {} : { details }),
      ...(preview === undefined ? {} : { preview }),
      ...(endedAt === undefined ? {} : { endedAt }),
      ...(usage === undefined ? {} : { usage }),
    };
    finalized = [...messages, reconcileToolResultPresentation({ role: "tool", parts: [part] }, presentation)];
  }
  return reconcileAskUserToolRecord(finalized, toolName, details, presentation.meta);
}

/** The newest line of a call's card and the card itself, as `updateToolExecution` finds it. */
function findToolCard(messages: ChatLine[], toolCallId: string | undefined): { lineIndex: number; part: ToolExecutionPart } | undefined {
  if (toolCallId === undefined || toolCallId === "") return undefined;
  for (let lineIndex = messages.length - 1; lineIndex >= 0; lineIndex--) {
    const part = messages[lineIndex]?.parts.find((candidate): candidate is ToolExecutionPart => candidate.type === "toolExecution" && candidate.toolCallId === toolCallId);
    if (part !== undefined) return { lineIndex, part };
  }
  return undefined;
}

/**
 * History puts the images of a result on a line of their own where Pi wrote the
 * result, behind a notice written while the tool ran. So when a notice follows the
 * card, the images go to a line of their own instead of the card, tied to the call
 * by `resultToolCallId`. The end of the execution shows them provisionally; the
 * result message moves them to the end, where the file holds the result. A provider
 * may repeat a call id between answers, so the line belongs to the card instance:
 * it is looked for only after that card and before the next card of the same id.
 */
function placeDetachedImages(messages: ChatLine[], cardIndex: number, toolCallId: string, presentation: ToolResultPresentation, final: boolean): ChatLine[] {
  const nextCard = messages.findIndex((line, index) => index > cardIndex && line.parts.some((part) => part.type === "toolExecution" && part.toolCallId === toolCallId));
  const limit = nextCard < 0 ? messages.length : nextCard;
  const found = messages.slice(cardIndex + 1, limit).findIndex((line) => line.resultToolCallId === toolCallId);
  const shown = found < 0 ? -1 : cardIndex + 1 + found;
  const next: ChatLine | undefined = presentation.images.length === 0
    ? undefined
    : { role: "tool", parts: presentation.images, resultToolCallId: toolCallId, ...(presentation.meta === undefined ? {} : { meta: presentation.meta }) };
  if (shown < 0) return next === undefined ? messages : [...messages, next];
  if (final || next === undefined) return [...messages.slice(0, shown), ...messages.slice(shown + 1), ...(next === undefined ? [] : [next])];
  return [...messages.slice(0, shown), next, ...messages.slice(shown + 1)];
}

function reconcileAskUserToolRecord(messages: ChatLine[], toolName: string, details: unknown, meta: ChatLine["meta"] | undefined): ChatLine[] {
  const record = askUserRecordFromToolDetails(toolName, details);
  if (record === undefined) return messages;
  for (let index = messages.length - 1; index >= 0; index--) {
    const line = messages[index];
    if (!lineHasAskUserRecord(line, record)) continue;
    if (meta === undefined || line === undefined) return messages;
    return [...messages.slice(0, index), { ...line, meta }, ...messages.slice(index + 1)];
  }
  return [...messages, { role: "tool", parts: [record], ...(meta === undefined ? {} : { meta }) }];
}

function lineHasAskUserRecord(
  line: ChatLine | undefined,
  record: Extract<ChatLine["parts"][number], { type: "askUserRecord" }>,
): boolean {
  return line?.parts.some((part) => part.type === "askUserRecord"
    && part.outcome.askId === record.outcome.askId
    && part.outcome.reason === record.outcome.reason) === true;
}

function updateToolExecution(
  messages: ChatLine[],
  toolCallId: string | undefined,
  update: (part: ToolExecutionPart) => ToolExecutionPart,
  reconcileLine: (line: ChatLine) => ChatLine = (line) => line,
): ChatLine[] {
  if (toolCallId === undefined || toolCallId === "") return messages;
  for (let lineIndex = messages.length - 1; lineIndex >= 0; lineIndex--) {
    const line = messages[lineIndex];
    if (line === undefined) continue;
    const partIndex = line.parts.findIndex((part) => part.type === "toolExecution" && part.toolCallId === toolCallId);
    if (partIndex < 0) continue;
    const part = line.parts[partIndex];
    if (part?.type !== "toolExecution") continue;
    const updatedLine = { ...line, parts: [...line.parts.slice(0, partIndex), update(part), ...line.parts.slice(partIndex + 1)] };
    const nextLine = reconcileLine(updatedLine);
    return [...messages.slice(0, lineIndex), nextLine, ...messages.slice(lineIndex + 1)];
  }
  return messages;
}

function reconcileToolResultPresentation(line: ChatLine, presentation: ToolResultPresentation): ChatLine {
  const next = { ...line, parts: [...line.parts.filter((part) => part.type !== "image"), ...presentation.images] };
  return presentation.meta === undefined || line.meta !== undefined ? next : { ...next, meta: presentation.meta };
}

function toolResultPresentation(message: unknown): ToolResultPresentation {
  const normalized = normalizeMessage(message);
  const images = normalized.flatMap((line) => line.parts.filter((part): part is ToolResultImage => part.type === "image"));
  const meta = normalized.find((line) => line.meta !== undefined)?.meta;
  return { images, ...(meta === undefined ? {} : { meta }) };
}

function toolResultFromRawMessage(message: unknown): ToolResultUpdate | undefined {
  if (getString(message, "role") !== "toolResult") return undefined;
  const toolCallId = getString(message, "toolCallId");
  const content = getProperty(message, "content");
  const presentation = toolResultPresentation(message);
  const endedAt = presentation.meta?.timestamp;
  const usage = presentation.meta?.usage;
  return {
    ...(toolCallId === undefined ? {} : { toolCallId }),
    toolName: getString(message, "toolName") ?? "tool",
    text: stringifyToolContent(content),
    isError: getBoolean(message, "isError") === true,
    content,
    details: getProperty(message, "details"),
    presentation,
    final: true,
    ...(endedAt === undefined ? {} : { endedAt }),
    ...(usage === undefined ? {} : { usage }),
  };
}

function stringifyToolContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(stringifyToolContent).filter((text) => text !== "").join("\n");
  if (typeof content === "object" && content !== null) {
    const text = getString(content, "text") ?? getString(content, "content") ?? getString(content, "output");
    if (text !== undefined) return text;
  }
  return "";
}

function findMatchingSkillReadIndexes(messages: ChatLine[], ended: ChatLine): number[] {
  const endedReads = skillReads(ended);
  if (endedReads.length === 0) return [];

  const matchedIndexes: number[] = [];
  let readEnd = endedReads.length;
  const lowerBound = lastUserBoundaryIndex(messages) + 1;

  for (let index = messages.length - 1; index >= lowerBound; index--) {
    const reads = skillReads(messages[index]);
    if (reads.length === 0) continue;
    const readStart = readEnd - reads.length;
    if (readStart < 0) continue;
    if (!sameSkillReads(reads, endedReads.slice(readStart, readEnd))) continue;
    matchedIndexes.unshift(index);
    readEnd = readStart;
    if (readEnd === 0) return matchedIndexes;
  }

  return [];
}

function replaceSkillReadLines(messages: ChatLine[], indexes: number[], replacement: ChatLine): ChatLine[] {
  const replacementIndexes = indexesWithAdjacentAssistantFragment(messages, indexes, replacement);
  const insertIndex = replacementIndexes[0];
  if (insertIndex === undefined) return messages;
  const replaced = new Set(replacementIndexes);
  const next: ChatLine[] = [];
  for (let index = 0; index < messages.length; index++) {
    if (index === insertIndex) next.push(replacement);
    const message = messages[index];
    if (message !== undefined && !replaced.has(index)) next.push(message);
  }
  return next;
}

function indexesWithAdjacentAssistantFragment(messages: ChatLine[], indexes: number[], replacement: ChatLine): number[] {
  const firstIndex = indexes[0];
  if (replacement.role !== "assistant" || firstIndex === undefined) return indexes;
  const previousIndex = firstIndex - 1;
  return isStreamedAssistantFragment(messages[previousIndex]) ? [previousIndex, ...indexes] : indexes;
}

function isStreamedAssistantFragment(message: ChatLine | undefined): boolean {
  return message?.role === "assistant" && message.parts.length > 0 && message.parts.every((part) => part.type === "text" || part.type === "thinking");
}

function skillReads(message: ChatLine | undefined): SkillRead[] {
  if (message === undefined) return [];
  return message.parts.filter((part): part is SkillRead => part.type === "skillRead");
}

type SkillRead = Extract<ChatLine["parts"][number], { type: "skillRead" }>;

function sameSkillReads(left: SkillRead[], right: SkillRead[]): boolean {
  return left.length === right.length && left.every((read, index) => sameSkillRead(read, right[index]));
}

function sameSkillRead(left: SkillRead, right: SkillRead | undefined): boolean {
  if (right === undefined) return false;
  if (left.toolCallId !== undefined && right.toolCallId !== undefined) return left.toolCallId === right.toolCallId;
  return normalizeSkillPath(left.path) === normalizeSkillPath(right.path) || left.name === right.name;
}

function normalizeSkillPath(path: string): string {
  return path.replace(/\\/g, "/");
}

/**
 * Pi writes a prompt on its end, after the notices an extension appended while
 * the prompt echo was shown, so the final prompt replaces that echo after them.
 * Only a line the server marked as an echo is one: a prompt sent without an echo
 * stays after an earlier prompt of the same text.
 */
function userEchoBeforeNotices(messages: ChatLine[], ended: ChatLine): number {
  let index = messages.length - 1;
  while (index >= 0 && messages[index]?.role === "notice") index -= 1;
  const line = messages[index];
  return index < messages.length - 1 && line?.role === "user" && line.promptEcho === true && sameMessageText(line, ended) ? index : -1;
}

function sameMessageText(left: ChatLine, right: ChatLine): boolean {
  return messageText(left) === messageText(right);
}

function messageText(message: ChatLine): string {
  return message.parts
    .filter((part): part is Extract<ChatLine["parts"][number], { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("\n\n");
}

function appendNewMessage(messages: ChatLine[], rawMessage: unknown): ChatLine[] {
  const lines = normalizeMessage(rawMessage);
  if (lines.length === 0) return messages;
  if (lines.every((line) => line.role === "notice")) return insertNoticeLines(messages, lines, getString(rawMessage, "beforeStreamId"));
  return [...messages, ...lines];
}

/**
 * Pi writes a notice appended during an answer before that answer, so the live
 * card goes in front of the answer's first streamed line, where history shows it
 * after a reload. Pi writes a `!` command when it finishes, so a notice written
 * while it runs goes in front of its line, which stays one card. A notice of an
 * entry already shown is not added again.
 */
function insertNoticeLines(messages: ChatLine[], lines: ChatLine[], beforeStreamId: string | undefined): ChatLine[] {
  const shown = new Set(messages.flatMap((line) => line.parts.flatMap((part) => part.type === "notice" && part.entryId !== undefined ? [part.entryId] : [])));
  const added = lines.filter((line) => !line.parts.some((part) => part.type === "notice" && part.entryId !== undefined && shown.has(part.entryId)));
  if (added.length === 0) return messages;
  const first = beforeStreamId === undefined ? -1 : messages.findIndex((line) => line.streamId === beforeStreamId);
  if (first >= 0) return [...messages.slice(0, first), ...added, ...messages.slice(first)];
  const last = messages.at(-1);
  if (last?.role === "bash" && last.meta?.completedAt === undefined) return [...messages.slice(0, -1), ...added, last];
  return [...messages, ...added];
}

function appendLine(messages: ChatLine[], line: ChatLine): ChatLine[] {
  const last = messages.at(-1);
  if (isDuplicateSkillLine(messages, line)) return messages;
  if (last?.role === line.role && line.role !== "skill") return [...messages.slice(0, -1), { ...last, parts: [...last.parts, ...line.parts] }];
  return [...messages, line];
}

function isDuplicateSkillLine(messages: ChatLine[], line: ChatLine): boolean {
  const reads = skillReads(line);
  if (line.role !== "skill" || reads.length === 0) return false;
  const lowerBound = lastUserBoundaryIndex(messages) + 1;
  return reads.every((read) => hasMatchingSkillRead(messages, read, lowerBound));
}

function hasMatchingSkillRead(messages: ChatLine[], read: SkillRead, lowerBound: number): boolean {
  for (let index = messages.length - 1; index >= lowerBound; index--) {
    if (skillReads(messages[index]).some((candidate) => sameSkillRead(candidate, read))) return true;
  }
  return false;
}

function lastUserBoundaryIndex(messages: ChatLine[]): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]?.role === "user") return index;
  }
  return -1;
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

function getBoolean(value: unknown, key: string): boolean | undefined {
  const property = getProperty(value, key);
  return typeof property === "boolean" ? property : undefined;
}
