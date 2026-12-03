import { textOf } from "./common.js";
import { pythonStrip } from "./options.js";

const PATCH_BEGIN = "*** Begin Patch";
const PATCH_END = "*** End Patch";
const PATCH_FILE_HEADERS = ["*** Add File:", "*** Delete File:", "*** Update File:"];
const PATCH_OUTPUT_HEAD = "Success. Updated the following files:\n";
// The dot of Python stops only at a line feed, the dot of JavaScript also at "\r",
// U+2028 and U+2029.
const PATCH_LSP_BLOCK = /\n\nLSP errors detected in ([^\n]+?), please fix:\n/gu;

// A file header as opencode reads it (q1-headers): at the line start, with a path.
// The script strips the line and needs a space, so it takes a context line for one.
function isHeader(line: string): boolean {
  return PATCH_FILE_HEADERS.some(
    (head) => line.startsWith(head) && line.slice(head.length).trim() !== "",
  );
}

// The files of an apply_patch text, each one as a patch of its own. The markers and the
// text before the first file follow the whitespace of Python, as in the script.
export function patchSections(text: string): string[] | undefined {
  const lines = text.split("\n");
  const bare = lines.map(pythonStrip);
  const begin = bare.indexOf(PATCH_BEGIN);
  if (begin === -1) return undefined;
  const end = bare.indexOf(PATCH_END, begin);
  if (end === -1) return undefined;
  const sections: string[][] = [];
  let current: string[] | undefined;
  for (const line of lines.slice(begin + 1, end)) {
    if (isHeader(line)) {
      current = [line];
      sections.push(current);
    } else if (current !== undefined) {
      current.push(line);
    } else if (pythonStrip(line) !== "") {
      return undefined;
    }
  }
  return sections.map((section) => [PATCH_BEGIN, ...section, PATCH_END, ""].join("\n"));
}

// The output of apply_patch for each file: its summary line and its LSP errors. A path
// with a line feed breaks the rows as in the script: the format cannot tell it apart.
export function patchOutputs(
  output: string,
  files: readonly Readonly<Record<string, unknown>>[],
): string[] | undefined {
  if (!output.startsWith(PATCH_OUTPUT_HEAD)) return undefined;
  const body = output.slice(PATCH_OUTPUT_HEAD.length);
  const blocks = [...body.matchAll(PATCH_LSP_BLOCK)];
  const rows = body.slice(0, blocks[0]?.index ?? body.length).split("\n");
  const relative = files.map((item) => textOf(item["relativePath"]) ?? "");
  if (rows.length !== files.length) return undefined;
  // The script cuts the two letters of a row by code points.
  const paths = rows.map((row) => Array.from(row).slice(2).join(""));
  if (paths.some((path, index) => path !== relative[index])) return undefined;
  const tails = new Map<number, string>();
  for (const [index, block] of blocks.entries()) {
    const path = block[1] ?? "";
    const at = relative.indexOf(path);
    if (at === -1 || relative.lastIndexOf(path) !== at) return undefined;
    const end = blocks[index + 1]?.index ?? body.length;
    tails.set(at, (tails.get(at) ?? "") + body.slice(block.index, end));
  }
  return rows.map((row, index) => PATCH_OUTPUT_HEAD + row + (tails.get(index) ?? ""));
}
