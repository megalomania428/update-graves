import {
  generateDiffString,
  generateUnifiedPatch,
} from "@earendil-works/pi-coding-agent";
import { diffLines } from "diff";

// The context lines of pi around a change and the most added and removed lines the
// line diff may pair before the texts go as blocks.
const DIFF_CONTEXT = 4;
const DIFF_EDIT_LIMIT = 2000;
const NO_NEWLINE = "\\ No newline at end of file";

// The details pi keeps for an edit: firstChangedLine is there only when a line changed.
export interface TextDetails {
  diff: string;
  patch: string;
  firstChangedLine?: number;
}

// The lines of a text past the edit limit, each with its line break: the common head
// and tail and the removed and added middles between them.
interface Blocks {
  readonly head: readonly string[];
  readonly removed: readonly string[];
  readonly added: readonly string[];
  readonly tail: readonly string[];
}

// The text pi diffs: without a byte order mark and with LF line breaks only.
export function normalizedText(text: string): string {
  const bare = text.startsWith("\uFEFF") ? text.slice(1) : text;
  return bare.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
}

// The diff 9 of pi-web pairs lines as the diff 8.0.4 of pi does, so its edit limit
// tells when pi would go beyond the limit of the Python script.
export function textDetails(path: string, before: string, after: string): TextDetails {
  const old = normalizedText(before);
  const next = normalizedText(after);
  if (diffLines(old, next, { maxEditLength: DIFF_EDIT_LIMIT }) === undefined) {
    return blockDetails(path, old, next);
  }
  const { diff, firstChangedLine } = generateDiffString(old, next, DIFF_CONTEXT);
  const patch = generateUnifiedPatch(path, old, next, DIFF_CONTEXT);
  if (firstChangedLine === undefined) return { diff, patch };
  return { diff, patch, firstChangedLine };
}

// The lines of diffLines: each one with its line break, the last one may have none.
function lineTokens(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
}

function blocksOf(old: string, next: string): Blocks {
  const before = lineTokens(old);
  const after = lineTokens(next);
  const shortest = Math.min(before.length, after.length);
  let head = 0;
  while (head < shortest && before[head] === after[head]) head += 1;
  let tail = 0;
  while (
    tail < shortest - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  ) {
    tail += 1;
  }
  return {
    head: after.slice(0, head),
    removed: before.slice(head, before.length - tail),
    added: after.slice(head, after.length - tail),
    tail: after.slice(after.length - tail),
  };
}

// Own output in the format of pi generateDiffString and generateUnifiedPatch for blocks:
// one change, the head is context before it and the tail is context after it.
function blockDetails(path: string, old: string, next: string): TextDetails {
  const blocks = blocksOf(old, next);
  return {
    diff: blockView(blocks, old, next),
    patch: blockPatch(path, blocks),
    firstChangedLine: blocks.head.length + 1,
  };
}

function blockView(blocks: Blocks, old: string, next: string): string {
  const width = String(Math.max(old.split("\n").length, next.split("\n").length)).length;
  const row = (sign: string, line: number, token: string): string =>
    `${sign}${String(line).padStart(width, " ")} ${bare(token)}`;
  const skipped = ` ${" ".repeat(width)} ...`;
  const lines: string[] = [];
  const hidden = Math.max(0, blocks.head.length - DIFF_CONTEXT);
  if (hidden > 0) lines.push(skipped);
  blocks.head.slice(hidden).forEach((token, index) => {
    lines.push(row(" ", hidden + index + 1, token));
  });
  blocks.removed.forEach((token, index) => {
    lines.push(row("-", blocks.head.length + index + 1, token));
  });
  blocks.added.forEach((token, index) => {
    lines.push(row("+", blocks.head.length + index + 1, token));
  });
  const tailStart = blocks.head.length + blocks.removed.length + 1;
  blocks.tail.slice(0, DIFF_CONTEXT).forEach((token, index) => {
    lines.push(row(" ", tailStart + index, token));
  });
  if (blocks.tail.length > DIFF_CONTEXT) lines.push(skipped);
  return lines.join("\n");
}

// One hunk with the file names alone as headers. formatPatch of diff 9 would quote
// names with non-ASCII characters, which the diff 8.0.4 of pi leaves as they are.
function blockPatch(path: string, blocks: Blocks): string {
  const leading = blocks.head.slice(-DIFF_CONTEXT);
  const trailing = blocks.tail.slice(0, DIFF_CONTEXT);
  const start = blocks.head.length - leading.length + 1;
  const oldLines = leading.length + blocks.removed.length + trailing.length;
  const newLines = leading.length + blocks.added.length + trailing.length;
  // An empty side starts one line earlier, as in diff.
  const range = (count: number): string =>
    `${String(count === 0 ? start - 1 : start)},${String(count)}`;
  const hunk = `@@ -${range(oldLines)} +${range(newLines)} @@`;
  const lines = [`--- ${path}`, `+++ ${path}`, hunk];
  const body = [
    ...leading.map((token) => ` ${token}`),
    ...blocks.removed.map((token) => `-${token}`),
    ...blocks.added.map((token) => `+${token}`),
    ...trailing.map((token) => ` ${token}`),
  ];
  for (const line of body) {
    if (line.endsWith("\n")) lines.push(line.slice(0, -1));
    else lines.push(line, NO_NEWLINE);
  }
  return `${lines.join("\n")}\n`;
}

function bare(token: string): string {
  return token.endsWith("\n") ? token.slice(0, -1) : token;
}
