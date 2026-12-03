import { textOf } from "./common.js";
import { textDetails, type TextDetails } from "./diffText.js";

// A count left out of a hunk header means one line. \d takes ASCII digits only, unlike
// in Python, and diff writes no others.
const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u;

interface ShownHunk {
  readonly oldLine: number;
  readonly newLine: number;
  oldLeft: number;
  newLeft: number;
  readonly rows: string[];
}

// Builds the display diff of pi from the hunks of a unified diff without the file texts:
// line numbers come from the hunk headers, an ellipsis line parts the hunks.
class HunkView {
  readonly text: string;
  firstChanged: number | undefined = undefined;
  private readonly hunks: ShownHunk[] = [];
  private last = 1;
  private readonly width: number;

  constructor(patch: string) {
    const raws = patch.split("\n");
    // The empty piece after the final line break is no line. Python reads it as one
    // more empty context line of a hunk short of its lines; the user chose otherwise.
    if (patch.endsWith("\n")) raws.pop();
    for (const raw of raws) this.take(raw.endsWith("\r") ? raw.slice(0, -1) : raw);
    this.width = String(this.last).length;
    const lines: string[] = [];
    this.hunks.forEach((hunk, index) => {
      if (index > 0) lines.push(` ${" ".repeat(this.width)} ...`);
      this.render(hunk, lines);
    });
    this.text = lines.join("\n");
  }

  // A file name with a line break before a line like a hunk header shows as a hunk, as
  // in Python: without the exact path a name cannot be told from a hunk (q1-lf-name).
  private take(line: string): void {
    const match = HUNK_HEADER.exec(line);
    if (match !== null) {
      const oldCount = match[2] === undefined ? 1 : Number(match[2]);
      const newCount = match[4] === undefined ? 1 : Number(match[4]);
      // An empty side starts one line before its first line, as unified diffs write it.
      const oldLine = Number(match[1]) + (oldCount === 0 ? 1 : 0);
      const newLine = Number(match[3]) + (newCount === 0 ? 1 : 0);
      this.last = Math.max(this.last, oldLine + oldCount - 1, newLine + newCount - 1);
      this.hunks.push({
        oldLine,
        newLine,
        oldLeft: oldCount,
        newLeft: newCount,
        rows: [],
      });
      return;
    }
    const hunk = this.hunks.at(-1);
    if (hunk === undefined || (hunk.oldLeft <= 0 && hunk.newLeft <= 0)) return;
    const sign = line === "" ? " " : line.charAt(0);
    if (sign === "\\") return;
    if (sign !== " " && sign !== "-" && sign !== "+") {
      // Not a line of a hunk: the hunk ends here.
      hunk.oldLeft = 0;
      hunk.newLeft = 0;
      return;
    }
    if (sign !== "+") hunk.oldLeft -= 1;
    if (sign !== "-") hunk.newLeft -= 1;
    hunk.rows.push(sign + line.slice(1));
  }

  private render(hunk: ShownHunk, lines: string[]): void {
    let oldLine = hunk.oldLine;
    let newLine = hunk.newLine;
    for (const row of hunk.rows) {
      const sign = row.charAt(0);
      if (sign !== " ") this.firstChanged ??= newLine;
      const number = sign === "+" ? newLine : oldLine;
      lines.push(`${sign}${String(number).padStart(this.width, " ")} ${row.slice(1)}`);
      if (sign !== "+") oldLine += 1;
      if (sign !== "-") newLine += 1;
    }
  }
}

export function patchDetails(patch: string): TextDetails {
  const view = new HunkView(patch);
  if (view.firstChanged === undefined) return { diff: view.text, patch };
  return { diff: view.text, patch, firstChangedLine: view.firstChanged };
}

// From both texts of the file when opencode kept them, else from its unified diff:
// an empty patch gives way to the diff.
export function fileDetails(
  path: string,
  change: Readonly<Record<string, unknown>>,
): TextDetails | undefined {
  const before = textOf(change["before"]);
  const after = textOf(change["after"]);
  if (before !== undefined && after !== undefined) {
    return textDetails(path, before, after);
  }
  for (const key of ["patch", "diff"]) {
    const patch = textOf(change[key]);
    if (patch !== undefined && patch !== "") return patchDetails(patch);
  }
  return undefined;
}
