import type { PiWebDisclosureConfig, PiWebDisclosureMode, PiWebGroupDisclosureMode } from "./api";
import type { ChatGroup } from "./chatGroups";
import type { ChatPart, ToolExecutionPart } from "./components/shared";
import { liveEditInputDiff } from "./editInputDiff";

export type PiWebPartDisclosureKind = Exclude<keyof PiWebDisclosureConfig, "eventsGroup">;

export const DEFAULT_CHAT_DISCLOSURE_MODES: Required<PiWebDisclosureConfig> = {
  thinking: "none",
  skillInvocation: "none",
  toolResult: "none",
  toolDetails: "none",
  toolDiff: "all",
  toolArgs: "none",
  toolContent: "all",
  eventsGroup: "live",
};

export function chatDisclosureMode(config: PiWebDisclosureConfig, kind: PiWebPartDisclosureKind): PiWebDisclosureMode {
  return config[kind] ?? DEFAULT_CHAT_DISCLOSURE_MODES[kind];
}

export function chatCardKey(messageIndex: number, partIndex: number): string {
  return `${String(messageIndex)}:${String(partIndex)}`;
}

/** Whether the tool execution can render an Arguments card. */
export function toolArgsCardVisible(part: ToolExecutionPart): boolean {
  if (["edit", "write", "bash", "read"].includes(part.toolName)) return false;
  if (part.args === undefined || part.args === null) return false;
  return !isEmptyObject(part.args);
}

/** Whether the tool execution can render a Written content card. */
export function toolContentCardVisible(part: ToolExecutionPart): boolean {
  return part.toolName === "write" && typeof getProperty(part.args, "content") === "string"
    && getProperty(part.args, "content") !== "";
}

/** Whether the tool execution can render a Details card with its file/command/input target. */
export function toolDetailsCardVisible(part: ToolExecutionPart): boolean {
  const path = getString(part.args, "path") ?? getString(part.args, "file_path");
  return [path, getString(part.args, "command"), part.summary].some((text) => text !== undefined && text !== "");
}

/** Whether the tool execution can render an Applied diff, Preview diff or live Edit input card. */
export function toolDiffCardVisible(part: ToolExecutionPart): boolean {
  return getString(part.details, "diff") !== undefined || part.preview?.diff !== undefined
    || liveEditInputDiff(part) !== undefined;
}

/** Whether the tool execution can render a Result card with its result or live preview error. */
export function toolResultCardVisible(part: ToolExecutionPart): boolean {
  const isLive = part.status === "pending" || part.status === "running";
  if (isLive && part.preview?.error !== undefined && part.preview.error !== "") return true;
  return part.resultText !== undefined && part.resultText !== "";
}

function isEmptyObject(value: unknown): boolean {
  return isRecord(value) && Object.keys(value).length === 0;
}

function getProperty(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined;
}

function getString(value: unknown, key: string): string | undefined {
  const property = getProperty(value, key);
  return typeof property === "string" ? property : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The disclosure kinds one transcript part can render a card for. */
export function partDisclosureKinds(part: ChatPart): PiWebPartDisclosureKind[] {
  if (part.type === "thinking") return ["thinking"];
  if (part.type === "skillInvocation") return ["skillInvocation"];
  if (part.type === "toolExecution") {
    const kinds: PiWebPartDisclosureKind[] = [];
    if (toolDetailsCardVisible(part)) kinds.push("toolDetails");
    if (toolDiffCardVisible(part)) kinds.push("toolDiff");
    if (toolResultCardVisible(part)) kinds.push("toolResult");
    if (toolArgsCardVisible(part)) kinds.push("toolArgs");
    if (toolContentCardVisible(part)) kinds.push("toolContent");
    return kinds;
  }
  if (part.type === "toolResult") return ["toolResult"];
  return [];
}

/** The last card of every kind in render order, which `last` and `live` target. */
export function lastDisclosureCards(groups: ChatGroup[]): Map<PiWebPartDisclosureKind, string> {
  const lastCards = new Map<PiWebPartDisclosureKind, string>();
  const visit = (parts: ChatPart[], messageIndex: number) => {
    parts.forEach((part, partIndex) => {
      for (const kind of partDisclosureKinds(part)) lastCards.set(kind, chatCardKey(messageIndex, partIndex));
    });
  };
  for (const group of groups) {
    if (group.kind !== "group") {
      visit(group.message.parts, group.index);
      continue;
    }
    group.messages.forEach((message, offset) => { visit(message.parts, group.startIndex + offset); });
  }
  return lastCards;
}

export interface ChatCardOpenOptions {
  config: PiWebDisclosureConfig;
  kind: PiWebPartDisclosureKind;
  isLastCard: boolean;
  isSessionLive: boolean;
  forceOpen?: boolean;
}

export function chatCardOpen(options: ChatCardOpenOptions): boolean {
  if (options.forceOpen === true) return true;
  const mode = chatDisclosureMode(options.config, options.kind);
  if (mode === "all") return true;
  if (mode === "last") return options.isLastCard;
  if (mode === "live") return options.isLastCard && options.isSessionLive;
  return false;
}

export function eventsGroupDisclosureMode(config: PiWebDisclosureConfig): PiWebGroupDisclosureMode {
  return config.eventsGroup ?? DEFAULT_CHAT_DISCLOSURE_MODES.eventsGroup;
}

/** Position of the last events group; -1 when the transcript has none. */
export function lastEventsGroupIndex(groups: ChatGroup[]): number {
  let lastIndex = -1;
  groups.forEach((group, index) => { if (group.kind === "group") lastIndex = index; });
  return lastIndex;
}

export interface GroupDisclosureOpenOptions {
  mode: PiWebGroupDisclosureMode;
  isLastGroup: boolean;
  isSessionLive: boolean;
}

export function groupDisclosureOpen(options: GroupDisclosureOpenOptions): boolean {
  if (options.mode === "all") return true;
  if (options.mode === "last") return options.isLastGroup;
  return options.isLastGroup && options.isSessionLive;
}
