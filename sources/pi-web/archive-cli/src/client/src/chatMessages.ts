import { ASK_USER_ANSWERS_CUSTOM_TYPE } from "../../shared/apiTypes";
import { parseAskUserOutcome } from "./api/parsers";
import type { ChatLine, ChatPart, ChatUsage, ToolExecutionPart, ToolPreview } from "./components/shared";

export function normalizeMessages(messages: unknown[]): ChatLine[] {
  return coalesceToolExecutions(messages.flatMap(normalizeMessage)).filter((message) => message.parts.length > 0);
}

export function textMessage(role: ChatLine["role"], text: string): ChatLine {
  return { role, parts: [{ type: "text", text }] };
}

export function withMessageMeta(line: ChatLine, rawMessage: unknown): ChatLine {
  const meta = normalizeMeta(rawMessage);
  const streamId = getString(rawMessage, "streamId");
  if (meta === undefined && streamId === undefined) return line;
  return { ...line, ...(streamId === undefined ? {} : { streamId }), ...(meta === undefined ? {} : { meta }) };
}

export function appendText(messages: ChatLine[], role: ChatLine["role"], text: string, timestamp?: string): ChatLine[] {
  if (text === "") return messages;
  const last = messages.at(-1);
  const lastPart = last?.parts.at(-1);
  if (last?.role === role && lastPart?.type === "text") {
    return [
      ...messages.slice(0, -1),
      withStartTimestamp({ ...last, parts: [...last.parts.slice(0, -1), { ...lastPart, text: lastPart.text + text }] }, timestamp),
    ];
  }
  if (last?.role === role) return [...messages.slice(0, -1), withStartTimestamp({ ...last, parts: [...last.parts, { type: "text", text }] }, timestamp)];
  return [...messages, withStartTimestamp(textMessage(role, text), timestamp)];
}

export function appendThinking(messages: ChatLine[], text: string, timestamp?: string): ChatLine[] {
  if (text === "") return messages;
  const last = messages.at(-1);
  const lastPart = last?.parts.at(-1);
  if (last?.role === "assistant" && lastPart?.type === "thinking") {
    return [
      ...messages.slice(0, -1),
      withStartTimestamp({ ...last, parts: [...last.parts.slice(0, -1), { ...lastPart, text: lastPart.text + text }] }, timestamp),
    ];
  }
  if (last?.role === "assistant") return [...messages.slice(0, -1), withStartTimestamp({ ...last, parts: [...last.parts, { type: "thinking", text }] }, timestamp)];
  return [...messages, withStartTimestamp({ role: "assistant", parts: [{ type: "thinking", text }] }, timestamp)];
}

/** Give a streamed line its start time once, without touching metadata it already has. */
function withStartTimestamp(line: ChatLine, timestamp: string | undefined): ChatLine {
  if (timestamp === undefined || line.meta?.timestamp !== undefined) return line;
  return { ...line, meta: { ...line.meta, timestamp } };
}

export function normalizeMessage(message: unknown): ChatLine[] {
  const lines = normalizeMessageLines(message);
  if (getBoolean(message, "echo") !== true || isChatLine(message)) return lines;
  return lines.map((line) => line.role === "user" ? { ...line, promptEcho: true } : line);
}

function normalizeMessageLines(message: unknown): ChatLine[] {
  if (isChatLine(message)) return [message];
  if (getString(message, "role") === "notice") return normalizeNotice(message);
  if (getString(message, "role") === "bashExecution") return [withBashEndTime(withMessageMeta(normalizeBashExecution(message), message))];
  const rawRole = getString(message, "role");
  const role = normalizeRole(rawRole);
  const contentParts = normalizeContent(getProperty(message, "content"), message);
  const supersededRecord = rawRole === "toolResult"
    ? askUserRecordFromToolDetails(getString(message, "toolName") ?? "", getProperty(message, "details"))
    : undefined;
  const parts = supersededRecord === undefined ? contentParts : [...contentParts, supersededRecord];
  const skillLines = role === "user" ? normalizeSkillInvocation(parts) : undefined;
  if (skillLines !== undefined) return skillLines.map((line) => withMessageMeta(line, message));
  const source = normalizeSource(message);
  if (role === "tool") return [withMessageMeta({ role, parts, ...(source === undefined ? {} : { source }) }, message)];

  const visible = parts.filter((part) => part.type !== "empty");
  const displayRole = role === "assistant" && visible.length > 0 && visible.every((part) => part.type === "skillRead") ? "skill" : role;
  const lines = visible.length > 0 ? [withMessageMeta({ role: displayRole, parts: visible, ...(source === undefined ? {} : { source }) }, message)] : [];
  const errorLine = assistantErrorLine(message);
  if (errorLine === undefined) return lines;
  // The error line repeats its answer's metadata; sharing the object lets headers count its usage and turn once.
  const answerMeta = lines[0]?.meta;
  return [...lines, answerMeta === undefined ? withMessageMeta(errorLine, message) : { ...errorLine, meta: answerMeta }];
}

function assistantErrorLine(message: unknown): ChatLine | undefined {
  if (getString(message, "role") !== "assistant" || getString(message, "stopReason") !== "error") return undefined;
  const errorMessage = getString(message, "errorMessage")?.trim();
  const detail = errorMessage === undefined || errorMessage === "" ? "The model returned an error." : errorMessage;
  return textMessage("system", `Model response failed: ${detail}`);
}

/** A notice entry line as the server projects it; one without a non-empty text shows nothing. */
function normalizeNotice(message: unknown): ChatLine[] {
  const text = getString(message, "text");
  if (text === undefined || text === "") return [];
  const level = getString(message, "level");
  const details = getString(message, "details");
  const entryId = getString(message, "entryId");
  const hasDetails = details !== undefined && details !== "";
  const part: ChatPart = {
    type: "notice",
    customType: getString(message, "customType") ?? "",
    level: level === "warning" || level === "error" ? level : "info",
    text,
    ...(getBoolean(message, "textTruncated") === true ? { textTruncated: true } : {}),
    ...(hasDetails ? { details } : {}),
    ...(hasDetails && getBoolean(message, "detailsTruncated") === true ? { detailsTruncated: true } : {}),
    ...(entryId === undefined || entryId === "" ? {} : { entryId }),
  };
  return [withMessageMeta({ role: "notice", parts: [part] }, message)];
}

function isChatLine(message: unknown): message is ChatLine {
  const role = getString(message, "role");
  return (role === "user" || role === "assistant" || role === "tool" || role === "system" || role === "bash" || role === "skill" || role === "notice")
    && Array.isArray(getProperty(message, "parts"));
}

function normalizeSkillInvocation(parts: ChatPart[]): ChatLine[] | undefined {
  if (parts.length !== 1 || parts[0]?.type !== "text") return undefined;
  const skill = parseSkillBlock(parts[0].text);
  if (skill === undefined) return undefined;
  return [
    { role: "user", parts: [{ type: "skillInvocation", name: skill.name, location: skill.location, content: skill.content }] },
    ...(skill.userMessage === undefined ? [] : [{ role: "user" as const, parts: [{ type: "text" as const, text: skill.userMessage }] }]),
  ];
}

function parseSkillBlock(text: string): { name: string; location: string; content: string; userMessage?: string } | undefined {
  const match = /^<skill name="([^"]+)" location="([^"]+)">\n([\s\S]*?)\n<\/skill>(?:\n\n([\s\S]+))?$/.exec(text);
  if (match === null) return undefined;
  const userMessage = match[4]?.trim();
  return {
    name: match[1] ?? "skill",
    location: match[2] ?? "",
    content: match[3] ?? "",
    ...(userMessage === undefined || userMessage === "" ? {} : { userMessage }),
  };
}

function normalizeSource(message: unknown): ChatLine["source"] | undefined {
  const source = getString(message, "source");
  if (source === "compaction" || source === "branch_summary") return source;
  return undefined;
}

function normalizeMeta(message: unknown): ChatLine["meta"] | undefined {
  const timestamp = normalizeTimestamp(getProperty(message, "timestamp"));
  const completedAt = normalizeTimestamp(getProperty(message, "completedAt"));
  const stopReason = completedAt === undefined ? undefined : getString(message, "stopReason");
  // A streamed answer gets its counters only once it has finished.
  const usage = getString(message, "role") === "assistant" && completedAt === undefined ? undefined : normalizeUsage(message);
  const model = normalizeModel(message);
  const thinkingLevel = getString(message, "thinkingLevel");
  if (timestamp === undefined && completedAt === undefined && usage === undefined && model === undefined && (thinkingLevel === undefined || thinkingLevel === "")) return undefined;
  return {
    ...(timestamp === undefined ? {} : { timestamp }),
    ...(completedAt === undefined ? {} : { completedAt }),
    ...(usage === undefined ? {} : { usage }),
    ...(stopReason === undefined || stopReason === "" ? {} : { stopReason }),
    ...(model === undefined ? {} : { model }),
    ...(thinkingLevel === undefined || thinkingLevel === "" ? {} : { thinkingLevel }),
  };
}

/** Pi usage counters; `totalTokens` falls back to the sum of the four counts and `reasoning` stays absent when unreported. */
function normalizeUsage(message: unknown): ChatUsage | undefined {
  const usage = getProperty(message, "usage");
  const input = getNumber(usage, "input");
  const output = getNumber(usage, "output");
  if (input === undefined || output === undefined) return undefined;
  const cacheRead = getNumber(usage, "cacheRead") ?? 0;
  const cacheWrite = getNumber(usage, "cacheWrite") ?? 0;
  const reported = getNumber(usage, "totalTokens");
  const reasoning = getNumber(usage, "reasoning");
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    totalTokens: reported === undefined || reported <= 0 ? input + output + cacheRead + cacheWrite : reported,
    ...(reasoning === undefined ? {} : { reasoning }),
  };
}

function normalizeTimestamp(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value).toISOString();
  if (typeof value !== "string" || value === "") return undefined;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined;
}

function normalizeModel(message: unknown): NonNullable<ChatLine["meta"]>["model"] | undefined {
  if (getString(message, "role") !== "assistant") return undefined;
  const provider = getString(message, "provider");
  const id = getString(message, "model");
  const responseId = getString(message, "responseModel");
  if ((provider === undefined || provider === "") && (id === undefined || id === "") && (responseId === undefined || responseId === "")) return undefined;
  return {
    ...(provider === undefined || provider === "" ? {} : { provider }),
    ...(id === undefined || id === "" ? {} : { id }),
    ...(responseId === undefined || responseId === "" ? {} : { responseId }),
  };
}

function normalizeBashExecution(message: unknown): ChatLine {
  const command = getString(message, "command") ?? "";
  const lines = getBoolean(message, "excludeFromContext") === true ? ["excluded from context", "", `$ ${command}`] : [`$ ${command}`];
  const output = getProperty(message, "output");
  if (output != null) lines.push("", stringifyPrimitive(output));
  const exitCode = getProperty(message, "exitCode");
  if (exitCode != null) lines.push("", `exit ${stringifyPrimitive(exitCode)}`);
  if (getBoolean(message, "cancelled") === true) lines.push("", "cancelled");
  if (getBoolean(message, "truncated") === true) lines.push("", "output truncated");
  const fullOutputPath = getString(message, "fullOutputPath");
  if (fullOutputPath !== undefined && fullOutputPath !== "") lines.push("", `full output: ${fullOutputPath}`);
  return { role: "bash", parts: [{ type: "text", text: lines.join("\n") }] };
}

/** Pi stamps a `!` result when the command finishes, so its stored time is the end, not the start. */
function withBashEndTime(line: ChatLine): ChatLine {
  const end = line.meta?.timestamp;
  return end === undefined ? line : { ...line, meta: { completedAt: end } };
}

function normalizeRole(role: unknown): ChatLine["role"] {
  if (role === "assistant") return "assistant";
  if (role === "user") return "user";
  if (role === "toolResult") return "tool";
  return "system";
}

function normalizeContent(content: unknown, message: unknown): ChatPart[] {
  const askUserRecord = askUserRecordPart(message);
  if (askUserRecord !== undefined) return [askUserRecord];
  if (typeof content === "string") return content !== "" ? [{ type: "text", text: content }] : [];
  if (!Array.isArray(content)) return objectFallback(content);

  return content.flatMap((part): ChatPart[] => {
    const type = getString(part, "type");
    const text = getString(part, "text");
    if (type === "text") return text !== undefined && text !== "" ? [{ type: "text", text }] : [];
    if (type === "thinking") {
      const thinking = getString(part, "thinking") ?? text;
      return thinking !== undefined && thinking !== "" ? [{ type: "thinking", text: thinking }] : [];
    }
    if (type === "toolCall") {
      const toolName = getString(part, "name") ?? "tool";
      const args = getProperty(part, "arguments");
      const toolCallId = getString(part, "id");
      const inputRevision = getNumber(part, "inputRevision");
      const skillRead = toolName === "read" && inputRevision === undefined ? parseSkillReadPath(getString(args, "path")) : undefined;
      if (skillRead !== undefined) return [{ type: "skillRead", ...skillRead, ...(toolCallId === undefined ? {} : { toolCallId }) }];
      return [{
        type: "toolCall",
        ...(toolCallId === undefined ? {} : { toolCallId }),
        toolName,
        summary: summarizeArgs(args),
        ...(args === undefined ? {} : { args }),
        ...(inputRevision === undefined ? {} : { inputRevision }),
      }];
    }
    if (type === "image") {
      const data = getString(part, "data");
      const mimeType = getString(part, "mimeType");
      if (data !== undefined && data !== "" && mimeType !== undefined && mimeType !== "") return [{ type: "image", mimeType, data }];
      return [{ type: "text", text: "[image]" }];
    }
    return objectFallback(part);
  }).map((part) => part.type === "text" && getString(message, "role") === "toolResult"
    ? toolResultPartFromText(part.text, message)
    : part);
}

function askUserRecordPart(message: unknown): Extract<ChatPart, { type: "askUserRecord" }> | undefined {
  if (getString(message, "role") !== "custom" || getString(message, "customType") !== ASK_USER_ANSWERS_CUSTOM_TYPE) return undefined;
  return parsedAskUserRecord(getProperty(message, "details"));
}

/** Project the superseded ask carried by an `ask_user` tool result, if any. */
export function askUserRecordFromToolDetails(toolName: string, details: unknown): Extract<ChatPart, { type: "askUserRecord" }> | undefined {
  if (toolName !== "ask_user") return undefined;
  return parsedAskUserRecord(getProperty(details, "superseded"));
}

function parsedAskUserRecord(value: unknown): Extract<ChatPart, { type: "askUserRecord" }> | undefined {
  try {
    return { type: "askUserRecord", outcome: parseAskUserOutcome(value) };
  } catch {
    // A malformed legacy/session entry must not make the whole transcript fail.
    // Fall back to its model-facing text through the ordinary normalizer.
    return undefined;
  }
}

function toolResultPartFromText(text: string, message: unknown): Extract<ChatPart, { type: "toolResult" }> {
  const toolCallId = getString(message, "toolCallId");
  const content = getProperty(message, "content");
  const details = getProperty(message, "details");
  return {
    type: "toolResult",
    ...(toolCallId === undefined ? {} : { toolCallId }),
    toolName: getString(message, "toolName") ?? "tool",
    text,
    ...(content === undefined ? {} : { content }),
    ...(details === undefined ? {} : { details }),
    isError: getBoolean(message, "isError") === true,
  };
}

function parseSkillReadPath(path: string | undefined): { name: string; path: string } | undefined {
  if (path === undefined || path === "") return undefined;
  const normalized = path.replace(/\\/g, "/");
  if (!normalized.endsWith("/SKILL.md") && normalized !== "SKILL.md") return undefined;
  const name = normalized.split("/").at(-2);
  if (name === undefined || name === "") return undefined;
  return { name, path };
}

function coalesceToolExecutions(lines: ChatLine[]): ChatLine[] {
  const result: ChatLine[] = [];
  const pendingTools = new Map<string, { lineIndex: number; partIndex: number }>();

  for (const line of lines) {
    let passthroughParts: ChatPart[] = [];
    let mergedResultId: string | undefined;
    const metadata = {
      ...(line.streamId === undefined ? {} : { streamId: line.streamId }),
      ...(line.source === undefined ? {} : { source: line.source }),
      ...(line.meta === undefined ? {} : { meta: line.meta }),
      ...(line.promptEcho === undefined ? {} : { promptEcho: line.promptEcho }),
    };
    // Pi starts a call after its answer ends; with several calls in one answer they share that start, so only a lone call gets it.
    const callCount = line.parts.filter((part) => part.type === "toolCall" || part.type === "skillRead").length;
    const loneCallStart = line.role === "assistant" && callCount === 1 ? line.meta?.completedAt : undefined;
    const flushPassthrough = () => {
      if (passthroughParts.length === 0) return;
      // The images left of a merged result stay tied to it, so a live repeat of the result finds its line.
      const owner = mergedResultId !== undefined && passthroughParts.every((part) => part.type === "image") ? { resultToolCallId: mergedResultId } : {};
      result.push({ role: line.role, parts: passthroughParts, ...metadata, ...owner });
      passthroughParts = [];
    };

    for (const part of line.parts) {
      if (part.type === "toolCall") {
        flushPassthrough();
        const execution = toolExecutionFromCall(part, loneCallStart);
        const lineIndex = result.length;
        result.push({ role: "tool", parts: [execution], ...metadata });
        if (execution.toolCallId !== undefined) pendingTools.set(execution.toolCallId, { lineIndex, partIndex: 0 });
        continue;
      }

      if (part.type === "toolResult") {
        const target = part.toolCallId === undefined ? undefined : pendingTools.get(part.toolCallId);
        if (target !== undefined && mergeToolResultInto(result, target, part, line.meta?.timestamp, line.meta?.usage)) {
          pendingTools.delete(part.toolCallId ?? "");
          mergedResultId = part.toolCallId;
          continue;
        }
      }

      passthroughParts.push(part);
    }

    flushPassthrough();
  }

  return result;
}

function toolExecutionFromCall(part: Extract<ChatPart, { type: "toolCall" }>, startedAt?: string): ToolExecutionPart {
  return {
    type: "toolExecution",
    ...(part.toolCallId === undefined ? {} : { toolCallId: part.toolCallId }),
    toolName: part.toolName,
    summary: part.summary,
    ...(part.args === undefined ? {} : { args: part.args }),
    ...(part.inputRevision === undefined ? {} : { inputRevision: part.inputRevision }),
    status: "pending",
    ...(startedAt === undefined ? {} : { startedAt }),
  };
}

function mergeToolResultInto(lines: ChatLine[], target: { lineIndex: number; partIndex: number }, result: Extract<ChatPart, { type: "toolResult" }>, endedAt?: string, usage?: ChatUsage): boolean {
  const line = lines[target.lineIndex];
  const current = line?.parts[target.partIndex];
  if (line === undefined || current?.type !== "toolExecution") return false;
  const preview = previewFromDetails(result.details) ?? current.preview;
  const next: ToolExecutionPart = {
    ...current,
    status: result.isError ? "error" : "success",
    resultText: result.text,
    ...(result.content === undefined ? {} : { content: result.content }),
    ...(result.details === undefined ? {} : { details: result.details }),
    ...(preview === undefined ? {} : { preview }),
    ...(endedAt === undefined ? {} : { endedAt }),
    ...(usage === undefined ? {} : { usage }),
  };
  lines[target.lineIndex] = { ...line, parts: [...line.parts.slice(0, target.partIndex), next, ...line.parts.slice(target.partIndex + 1)] };
  return true;
}

export function previewFromDetails(details: unknown): ToolPreview | undefined {
  const preview = getProperty(details, "preview");
  if (!isRecord(preview)) return undefined;
  const diff = getString(preview, "diff");
  const error = getString(preview, "error");
  const firstChangedLine = getNumber(preview, "firstChangedLine");
  if (diff === undefined && error === undefined && firstChangedLine === undefined) return undefined;
  return {
    ...(diff === undefined ? {} : { diff }),
    ...(error === undefined ? {} : { error }),
    ...(firstChangedLine === undefined ? {} : { firstChangedLine }),
  };
}

function objectFallback(value: unknown): ChatPart[] {
  if (value == null) return [];
  if (typeof value === "object") return [{ type: "text", text: summarizeArgs(value) }];
  return [{ type: "text", text: stringifyPrimitive(value) }];
}

export function summarizeArgs(args: unknown): string {
  if (!isRecord(args)) return stringifyPrimitive(args);
  const command = getString(args, "command");
  if (command !== undefined) return command;
  const path = getString(args, "path");
  if (path !== undefined) return path;
  if (typeof args["oldText"] === "string" && typeof args["newText"] === "string") return "edit text replacement";
  const edits = args["edits"];
  if (Array.isArray(edits)) return `${String(edits.length)} edit${edits.length === 1 ? "" : "s"}`;
  const entries = Object.entries(args).filter(([, value]) => value != null).slice(0, 3);
  return entries.map(([key, value]) => `${key}: ${shortValue(value)}`).join(" · ");
}

function shortValue(value: unknown): string {
  if (typeof value === "string") return value.length > 80 ? `${value.slice(0, 77)}…` : value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return `${String(value.length)} item${value.length === 1 ? "" : "s"}`;
  if (typeof value === "object" && value !== null) return "object";
  return "";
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

function getNumber(value: unknown, key: string): number | undefined {
  const property = getProperty(value, key);
  return typeof property === "number" && Number.isFinite(property) ? property : undefined;
}

function stringifyPrimitive(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
  return "";
}
