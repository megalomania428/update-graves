import type { ToolExecutionPart } from "./components/shared";

/** The `Edit input` body of a live edit card, shown until a preview, preview error or applied diff replaces it. */
export function liveEditInputDiff(part: ToolExecutionPart): string | undefined {
  if (part.toolName !== "edit" || (part.status !== "pending" && part.status !== "running")) return undefined;
  if (typeof getProperty(part.details, "diff") === "string" || part.preview?.diff !== undefined) return undefined;
  if (part.preview?.error !== undefined && part.preview.error !== "") return undefined;
  return editInputDiff(part.args);
}

/** Edit arguments as `@@ edit N @@` headers with `-` oldText and `+` newText lines, without file line numbers or context. */
export function editInputDiff(args: unknown): string | undefined {
  const edits = getProperty(args, "edits");
  const items: readonly unknown[] = Array.isArray(edits) ? edits : singleEditItems(args);
  const lines: string[] = [];
  for (const [index, item] of items.entries()) {
    if (!isPlainRecord(item)) continue;
    lines.push(`@@ edit ${String(index + 1)} @@`);
    appendPrefixedLines(lines, getProperty(item, "oldText"), "-");
    appendPrefixedLines(lines, getProperty(item, "newText"), "+");
  }
  return lines.length === 0 ? undefined : lines.join("\n");
}

/** Classifies by the first character only, so edited text that starts with `--` or `++` is not taken for a file header. */
export function editInputLineClass(line: string): string {
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("-")) return "removed";
  if (line.startsWith("+")) return "added";
  return "context";
}

function singleEditItems(args: unknown): unknown[] {
  const hasText = typeof getProperty(args, "oldText") === "string" || typeof getProperty(args, "newText") === "string";
  return hasText ? [args] : [];
}

/** Pushes line by line, because spreading a text of hundreds of thousands of lines into one call overflows the stack. */
function appendPrefixedLines(lines: string[], value: unknown, prefix: "-" | "+"): void {
  if (typeof value !== "string" || value === "") return;
  const text = value.endsWith("\n") ? value.slice(0, -1) : value;
  for (const line of text.split("\n")) lines.push(`${prefix}${line}`);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getProperty(value: unknown, key: string): unknown {
  return isPlainRecord(value) ? value[key] : undefined;
}
