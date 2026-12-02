import type { ChatLine, ChatUsage } from "./components/shared";

/** One hoverable piece of a card header: its visible text and tooltip. */
interface MetaPiece {
  text: string;
  title: string;
}

/** Pieces shown together, separated by spaces; header segments are joined with ` · `. */
export type MetaSegment = readonly MetaPiece[];

/** Tooltips for a unit of work: its duration, its start and its end. */
export interface ChatSpanTitles {
  duration: string;
  start: string;
  end: string;
}

const GENERATION_TITLE = "Generation time of this message";
const TURN_TITLE = "Whole turn time: from the user message to the end of this answer";
/**
 * Pi stores a custom message delivered during a turn when it records it, right
 * after the calls it follows; one that comes this much later waited for a person
 * or a subsession, after a tool ended the turn.
 */
const CUSTOM_TURN_GAP_MS = 1000;

/** Plain text of header segments, for accessible labels and tests. */
export function metaSegmentsText(segments: readonly MetaSegment[]): string {
  return segments.map((segment) => segment.map((piece) => piece.text).join(" ")).join(" · ");
}

/** Parse an ISO timestamp into epoch milliseconds, or undefined when absent or invalid. */
function chatTimeMs(value: string | undefined): number | undefined {
  if (value === undefined || value === "") return undefined;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : undefined;
}

function pad(part: number): string {
  return String(part).padStart(2, "0");
}

/** Local `YYYY-MM-DD HH:mm:ss`, independent of the browser locale. */
export function formatChatTimestamp(value: string | undefined): string | undefined {
  const time = chatTimeMs(value);
  if (time === undefined) return undefined;
  const date = new Date(time);
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** The browser's IANA zone, resolved once: `Intl` resolution is slow and the zone does not change under a page. */
let chatTimeZoneName: string | undefined;

/** `GMT+03:00 (Europe/Moscow)`: the browser zone offset at that instant and its IANA name. */
function formatChatTimeZone(time: number): string {
  const offset = -new Date(time).getTimezoneOffset();
  const sign = offset < 0 ? "-" : "+";
  chatTimeZoneName ??= Intl.DateTimeFormat().resolvedOptions().timeZone;
  const zone = chatTimeZoneName;
  return `GMT${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}${zone === "" ? "" : ` (${zone})`}`;
}

/** The local date, with the zone repeated in its tooltip. */
function chatDatePiece(value: string | undefined, title: string): MetaPiece | undefined {
  const time = chatTimeMs(value);
  const text = formatChatTimestamp(value);
  if (time === undefined || text === undefined) return undefined;
  return { text, title: `${title}: ${text} ${formatChatTimeZone(time)}` };
}

/** `45s`, `1m5s` or `1h2m3s`; undefined for a negative or non-finite span. */
export function formatChatDuration(ms: number): string | undefined {
  if (!Number.isFinite(ms) || ms < 0) return undefined;
  const total = Math.round(ms / 1000);
  const seconds = total % 60;
  const minutes = Math.floor(total / 60) % 60;
  const hours = Math.floor(total / 3600);
  if (hours > 0) return `${String(hours)}h${String(minutes)}m${String(seconds)}s`;
  if (minutes > 0) return `${String(minutes)}m${String(seconds)}s`;
  return `${String(seconds)}s`;
}

/** Milliseconds between two ISO timestamps, when both are known and ordered. */
function chatDurationMs(start: string | undefined, end: string | undefined): number | undefined {
  const startMs = chatTimeMs(start);
  const endMs = chatTimeMs(end);
  return startMs === undefined || endMs === undefined || endMs < startMs ? undefined : endMs - startMs;
}

function durationPiece(ms: number | undefined, title: string, prefix = ""): MetaPiece | undefined {
  const text = ms === undefined ? undefined : formatChatDuration(ms);
  return text === undefined ? undefined : { text: `${prefix}${text}`, title };
}

/** A segment of the known pieces, or nothing when none is known. */
function segmentOf(...pieces: (MetaPiece | undefined)[]): MetaSegment[] {
  const known = pieces.filter((piece): piece is MetaPiece => piece !== undefined);
  return known.length === 0 ? [] : [known];
}

/**
 * `<duration> · <date>` for a unit of work: the date is the start when known,
 * otherwise the end; the duration needs both. Pass no end while work runs.
 */
export function chatSpanSegments(start: string | undefined, end: string | undefined, titles: ChatSpanTitles): MetaSegment[] {
  const date = chatDatePiece(start, titles.start) ?? chatDatePiece(end, titles.end);
  return [...segmentOf(durationPiece(chatDurationMs(start, end), titles.duration)), ...segmentOf(date)];
}

/** `126`, `1.23k`, `63.49k`, `48k`, `1.2M`: up to two decimals without trailing zeros. */
export function formatChatTokens(count: number): string {
  if (!Number.isFinite(count)) return "0";
  if (count < 1000) return String(Math.round(count));
  const thousands = Number((count / 1000).toFixed(2));
  if (thousands < 1000) return `${String(thousands)}k`;
  return `${String(Number((count / 1_000_000).toFixed(2)))}M`;
}

/** The six token counters; `∴∅` when the provider reported no reasoning breakdown. `scope` ends every tooltip. */
export function chatTokenSegment(usage: ChatUsage, scope = ""): MetaSegment {
  return [
    { text: `↑${formatChatTokens(usage.input)}`, title: `Input tokens${scope}` },
    { text: `↓${formatChatTokens(usage.output)}`, title: `Output tokens, reasoning included${scope}` },
    { text: `⤴${formatChatTokens(usage.cacheWrite)}`, title: `Cache write tokens${scope}` },
    { text: `⤵${formatChatTokens(usage.cacheRead)}`, title: `Cache read tokens${scope}` },
    usage.reasoning === undefined
      ? { text: "∴∅", title: `Reasoning tokens: not reported by the provider${scope}` }
      : { text: `∴${formatChatTokens(usage.reasoning)}`, title: `Reasoning tokens, part of the output${scope}` },
    { text: `Σ${formatChatTokens(usage.totalTokens)}`, title: `Total tokens${scope}` },
  ];
}

/**
 * Usage summed over every distinct usage object in `messages`: lines split from
 * one answer, its error line and a tool card with its merged result share the
 * same object, so each is counted once. Reasoning sums only reported values and
 * stays undefined when none was reported.
 */
export function sumChatUsage(messages: readonly ChatLine[]): ChatUsage | undefined {
  const usages = new Set<ChatUsage>();
  for (const line of messages) {
    if (line.meta?.usage !== undefined) usages.add(line.meta.usage);
    for (const part of line.parts) {
      if (part.type === "toolExecution" && part.usage !== undefined) usages.add(part.usage);
    }
  }
  if (usages.size === 0) return undefined;
  const all = [...usages];
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  const reasoning = all.flatMap((usage) => (usage.reasoning === undefined ? [] : [usage.reasoning]));
  return {
    input: sum(all.map((usage) => usage.input)),
    output: sum(all.map((usage) => usage.output)),
    cacheRead: sum(all.map((usage) => usage.cacheRead)),
    cacheWrite: sum(all.map((usage) => usage.cacheWrite)),
    totalTokens: sum(all.map((usage) => usage.totalTokens)),
    ...(reasoning.length === 0 ? {} : { reasoning: sum(reasoning) }),
  };
}

/** Only the model name: everything up to the last `/`, the provider included, is dropped. */
function chatModelName(message: ChatLine): string | undefined {
  const model = message.meta?.model;
  const id = model?.responseId ?? model?.id;
  if (id === undefined || id === "") return undefined;
  const name = id.slice(id.lastIndexOf("/") + 1);
  return name === "" ? undefined : name;
}

/**
 * Header of a chat line: `<tokens> · <generation>[ Σ <turn>] · <date> · <model>[:<level>]`,
 * every part optional. Answers and error lines time their generation, other lines their run.
 */
export function chatMessageMetaSegments(message: ChatLine, turnDurationMs?: number): MetaSegment[] {
  const meta = message.meta;
  // Only a shell line has a run time; a start and an end elsewhere are an answer's, shared by its tool and skill lines.
  const answer = message.role !== "bash";
  const bash = message.role === "bash";
  const date = chatDatePiece(meta?.timestamp, bash ? "Started at" : "Message time") ?? chatDatePiece(meta?.completedAt, bash ? "Finished at" : "Message time");
  const modelLevel = [chatModelName(message), meta?.thinkingLevel].filter((part): part is string => part !== undefined && part !== "").join(":");
  return [
    ...(meta?.usage === undefined ? [] : [chatTokenSegment(meta.usage)]),
    ...segmentOf(
      durationPiece(chatDurationMs(meta?.timestamp, meta?.completedAt), answer ? GENERATION_TITLE : "Run time"),
      durationPiece(turnDurationMs, TURN_TITLE, "Σ "),
    ),
    ...segmentOf(date),
    ...segmentOf(modelLevel === "" ? undefined : { text: modelLevel, title: "Model and reasoning level" }),
  ];
}

/**
 * Whole-turn durations keyed by absolute message index (`indexOffset + i`). A
 * turn starts at a user line, no earlier than the previous turn's end, so a
 * queued follow-up does not count its wait; a user line right after a tool or
 * skill line of a running turn is a steer and keeps the start, unless it comes
 * after the last known instant of that work (the turn was stopped or ended by a
 * tool); a user line with no valid time (an optimistic `!` line) is ignored. A
 * custom message line (ask_user answers, a subsession notice) starts a turn as
 * well, but only when no turn runs: none yet, the last one has its final answer,
 * or it was ended by a tool and the line comes over a second after its work (pi
 * stores one delivered during the work right after it). A final answer
 * has `completedAt` and a stop reason other than `toolUse`; an `error` answer
 * that pi retries (more work follows) becomes work of the turn. Lines split from
 * the pending answer (they share its meta object) do not close it. Turns with no
 * other assistant, tool or skill line before the final answer are skipped, and
 * a closed turn gets no second total until the next turn starts.
 */
export function chatTurnDurations(messages: readonly ChatLine[], indexOffset = 0): Map<number, number> {
  const durations = new Map<number, number>();
  let turnStart: number | undefined;
  let lastEnd: number | undefined;
  let workLines = 0;
  let lastWorkRole: ChatLine["role"] | undefined;
  let pending: { index: number; end: number; stopReason: string; meta: ChatLine["meta"] } | undefined;
  // The latest known instant of the running turn's work: pi stamps a steer when it is queued, while that work runs.
  let lastWorkTime: number | undefined;
  const noteWork = (line: ChatLine) => {
    const values = [line.meta?.timestamp, line.meta?.completedAt, ...line.parts.flatMap((part) => part.type === "toolExecution" ? [part.startedAt, part.endedAt] : [])];
    let known = false;
    for (const value of values) {
      const time = chatTimeMs(value);
      if (time === undefined) continue;
      known = true;
      if (lastWorkTime === undefined || time > lastWorkTime) lastWorkTime = time;
    }
    // A call of unknown time may have run until any later instant, so the end of the work is unknown. A card
    // with its answer's times but no end is a call that never ended: those times stay its lower bound.
    if (!known && (line.role === "tool" || line.role === "skill")) lastWorkTime = undefined;
  };
  const startTurn = (start: number) => {
    turnStart = lastEnd === undefined ? start : Math.max(start, lastEnd);
    workLines = 0;
    lastWorkRole = undefined;
    lastWorkTime = undefined;
  };
  const close = () => {
    if (pending === undefined) return;
    if (turnStart !== undefined && workLines > 0 && pending.end >= turnStart) durations.set(pending.index, pending.end - turnStart);
    lastEnd = pending.end;
    pending = undefined;
    turnStart = undefined;
    workLines = 0;
    lastWorkRole = undefined;
    lastWorkTime = undefined;
  };
  messages.forEach((line, index) => {
    if (line.role === "user") {
      const start = chatTimeMs(line.meta?.timestamp);
      if (start === undefined) return;
      close();
      // A line after the work of a turn that ended without an answer (stopped, or ended by a tool) starts a new turn.
      if (turnStart !== undefined && (lastWorkRole === "tool" || lastWorkRole === "skill") && (lastWorkTime === undefined || start <= lastWorkTime)) return;
      startTurn(start);
      return;
    }
    // An error answer without text shows only as a system error line carrying the answer's metadata.
    const errorLine = line.role === "system" && line.meta?.stopReason === "error";
    if (line.source !== undefined) {
      // Pi records a message delivered during a turn after the compaction it ran between the turn's steps.
      if (lastWorkTime !== undefined) noteWork(line);
      return;
    }
    if (line.role === "system" && !errorLine) {
      // Pi delivers ask_user answers and subsession notices as custom messages that trigger a run of their own.
      const start = chatTimeMs(line.meta?.timestamp);
      if (start === undefined) return;
      const endedByTool = (lastWorkRole === "tool" || lastWorkRole === "skill") && lastWorkTime !== undefined && start - lastWorkTime > CUSTOM_TURN_GAP_MS;
      if (pending === undefined && turnStart !== undefined && !endedByTool) return;
      close();
      startTurn(start);
      return;
    }
    if (line.role !== "assistant" && line.role !== "tool" && line.role !== "skill" && !errorLine) return;
    noteWork(line);
    if (pending !== undefined && line.meta !== undefined && line.meta === pending.meta) {
      // A tool call or the error line of the pending answer itself.
      if (errorLine) return;
      workLines += 1;
      lastWorkRole = line.role;
      return;
    }
    const stopReason = line.meta?.stopReason;
    const end = chatTimeMs(line.meta?.completedAt);
    // The error line after an answer with text repeats that answer.
    if (errorLine && (end === undefined || (pending?.stopReason === "error" && pending.end === end))) return;
    if (pending !== undefined) {
      if (pending.stopReason === "error") {
        pending = undefined;
        workLines += 1;
      } else {
        close();
      }
    }
    if ((line.role === "assistant" || errorLine) && stopReason !== undefined && stopReason !== "toolUse" && end !== undefined) {
      pending = { index: indexOffset + index, end, stopReason, meta: line.meta };
      return;
    }
    workLines += 1;
    lastWorkRole = line.role;
  });
  close();
  return durations;
}

/**
 * `<tokens> · <span> · <date>` for an events group: tokens of the usage inside,
 * the span from the earliest to the latest known instant and the first date; a
 * live group, or one with a call still running, shows no span. An answer split
 * around its text has lines in two groups: its metadata (tokens, generation
 * times) counts only in the group of its first line (`firstIndexes`, absolute
 * indexes; `startIndex` is the group's); other groups keep only its end, when
 * its calls start, and calls always add their own times.
 */
export function chatGroupMetaSegments(messages: readonly ChatLine[], live: boolean, startIndex = 0, firstIndexes?: ReadonlyMap<NonNullable<ChatLine["meta"]>, number>): MetaSegment[] {
  const owned = messages.map((line, offset): ChatLine => {
    const firstIndex = line.meta === undefined ? undefined : firstIndexes?.get(line.meta);
    if (firstIndex === undefined || firstIndex === startIndex + offset) return line;
    const completedAt = line.meta?.completedAt;
    return { role: line.role, parts: line.parts, ...(completedAt === undefined ? {} : { meta: { completedAt } }) };
  });
  const usage = sumChatUsage(owned);
  const tokens = usage === undefined ? [] : [chatTokenSegment(usage, " (sum in this group)")];
  let first = Number.POSITIVE_INFINITY;
  let last = Number.NEGATIVE_INFINITY;
  let running = false;
  const add = (value: string | undefined) => {
    const time = chatTimeMs(value);
    if (time === undefined) return;
    first = Math.min(first, time);
    last = Math.max(last, time);
  };
  for (const line of owned) {
    add(line.meta?.timestamp);
    add(line.meta?.completedAt);
    for (const part of line.parts) {
      if (part.type !== "toolExecution") continue;
      if (part.status === "running") running = true;
      add(part.startedAt);
      add(part.endedAt);
    }
  }
  if (first > last) return tokens;
  const span = live || running || last === first ? undefined : durationPiece(last - first, "Time from the first to the last event of this group");
  return [...tokens, ...segmentOf(span), ...segmentOf(chatDatePiece(new Date(first).toISOString(), "Time of the first event"))];
}

/** Absolute index of the first line carrying each metadata object, for `chatGroupMetaSegments`. */
export function chatMetaFirstIndexes(messages: readonly ChatLine[], start: number): Map<NonNullable<ChatLine["meta"]>, number> {
  const indexes = new Map<NonNullable<ChatLine["meta"]>, number>();
  for (const [offset, line] of messages.entries()) {
    if (line.meta !== undefined && !indexes.has(line.meta)) indexes.set(line.meta, start + offset);
  }
  return indexes;
}

/**
 * Absolute indexes of the tool cards that carry the header of an answer made
 * only of tool calls: the first card of each such answer. An answer with text
 * keeps its header on the text line, which shares the metadata object; so does
 * a streaming answer whose text or thinking arrived after its calls.
 */
export function chatToolAnswerHeaderIndexes(messages: readonly ChatLine[], start: number): Set<number> {
  const firstCards = new Map<NonNullable<ChatLine["meta"]>, number>();
  const shown = new Set<NonNullable<ChatLine["meta"]>>();
  const lastAnswerLine = messages.reduce((last, line, offset) => line.role === "assistant" ? offset : last, -1);
  for (const [offset, line] of messages.entries()) {
    const meta = line.meta;
    // An answer's metadata, streaming or finished, has a model or `completedAt`; a tool result's has neither.
    if (meta === undefined || (meta.model === undefined && meta.completedAt === undefined)) continue;
    // A live call line also holds the images its result returned; the call still renders as a card.
    const toolOnly = line.role === "tool" && line.parts.some((part) => part.type === "toolExecution");
    if (!toolOnly) shown.add(meta);
    else if (!firstCards.has(meta)) firstCards.set(meta, start + offset);
  }
  // A streaming answer is the tail: an assistant line after its first card is its own and shows the header.
  return new Set([...firstCards].flatMap(([meta, index]) => shown.has(meta) || (meta.completedAt === undefined && index - start < lastAnswerLine) ? [] : [index]));
}
