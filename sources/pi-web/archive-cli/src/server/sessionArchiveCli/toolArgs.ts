import { MS_PER_SECOND, textOf } from "./common.js";
import { putPath, sameJson, type JsonPath } from "./json.js";

// opencode up to 1.1.59 counted read lines from 0 and wrote <file>, later ones count
// from 1, take 0 for 1 and write <path>; pi counts from 1. \d takes ASCII digits only,
// unlike in Python, and opencode writes no others.
const OPENCODE_VERSION = /^v?(\d+)\.(\d+)\.(\d+)/u;
const LAST_ZERO_BASED_READ: readonly number[] = [1, 1, 59];
const OLD_READ_OUTPUT = "<file>";
const NEW_READ_OUTPUT = "<path>";
const PI_IMAGE_TYPES: ReadonlySet<string> = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
]);
const DATA_SCHEME = "data:";
const BASE64_MARK = ";base64";
// %XX of a data URL is one byte, as unquote_to_bytes of Python reads it.
const ESCAPE = /%[\da-f]{2}/giu;

function unescapeByte(escape: string): string {
  return String.fromCharCode(Number.parseInt(escape.slice(1), 16));
}

interface PiTool {
  readonly name: string;
  readonly keys: ReadonlyMap<string, JsonPath>;
}

function piTool(name: string, keys: readonly (readonly [string, JsonPath])[]): PiTool {
  return { name, keys: new Map(keys) };
}

// The opencode tools with a pi counterpart: the pi name and where each opencode input
// key goes in the pi arguments. Maps keep the order of the table and see no keys of
// the prototype of objects, such as "constructor".
const PI_TOOLS: ReadonlyMap<string, PiTool> = new Map([
  [
    "edit",
    piTool("edit", [
      ["filePath", ["path"]],
      ["oldString", ["edits", 0, "oldText"]],
      ["newString", ["edits", 0, "newText"]],
    ]),
  ],
  [
    "write",
    piTool("write", [
      ["filePath", ["path"]],
      ["content", ["content"]],
    ]),
  ],
  [
    "read",
    piTool("read", [
      ["filePath", ["path"]],
      ["offset", ["offset"]],
      ["limit", ["limit"]],
    ]),
  ],
  [
    "bash",
    piTool("bash", [
      ["command", ["command"]],
      ["timeout", ["timeout"]],
    ]),
  ],
  [
    "grep",
    piTool("grep", [
      ["pattern", ["pattern"]],
      ["path", ["path"]],
      ["include", ["glob"]],
    ]),
  ],
  [
    "glob",
    piTool("find", [
      ["pattern", ["pattern"]],
      ["path", ["path"]],
    ]),
  ],
  ["list", piTool("ls", [["path", ["path"]]])],
]);
const NO_KEYS: ReadonlyMap<string, JsonPath> = new Map();

function zeroBasedReads(version: string | undefined): boolean {
  const match = OPENCODE_VERSION.exec(version ?? "");
  if (match === null) return false;
  const parts = match.slice(1, 4).map(Number);
  // Preview builds are 0.0.0-<channel>-<stamp> and name no release, so they count as
  // new like a version that does not parse; Python takes them for old (q1-preview).
  if (parts.every((part) => part === 0)) return false;
  for (const [index, part] of parts.entries()) {
    const last = LAST_ZERO_BASED_READ[index] ?? 0;
    if (part !== last) return part < last;
  }
  return true;
}

function piReadOffset(
  offset: unknown,
  output: unknown,
  version: string | undefined,
): unknown {
  // JSON.parse gives the integer 10 for 10.0, which Python keeps as a float as it is.
  if (typeof offset !== "number" || !Number.isInteger(offset)) return offset;
  const shown = textOf(output) ?? "";
  if (shown.startsWith(OLD_READ_OUTPUT)) return offset + 1;
  if (!shown.startsWith(NEW_READ_OUTPUT) && zeroBasedReads(version)) return offset + 1;
  return offset === 0 ? 1 : offset;
}

// opencode takes milliseconds, pi seconds. Division gives the same number as // and /
// of Python on integers and floats.
function piTimeout(value: unknown): unknown {
  return typeof value === "number" ? value / MS_PER_SECOND : value;
}

function piArgument(
  tool: string,
  key: string,
  value: unknown,
  output: unknown,
  version: string | undefined,
): unknown {
  if (tool === "read" && key === "offset") return piReadOffset(value, output, version);
  if (tool === "bash" && key === "timeout") return piTimeout(value);
  return value;
}

// The pi tool name and arguments of an opencode tool call, with the input keys whose
// values went into the arguments unchanged and where they went.
export class PiArguments {
  readonly name: string;
  readonly values: Record<string, unknown> = {};
  readonly kept: (readonly [string, JsonPath])[] = [];

  constructor(
    tool: string,
    given: Readonly<Record<string, unknown>>,
    output: unknown,
    version: string | undefined,
  ) {
    const known = PI_TOOLS.get(tool);
    this.name = known?.name ?? tool;
    const keys = known?.keys ?? NO_KEYS;
    for (const [key, path] of keys) {
      if (!Object.hasOwn(given, key)) continue;
      const value = given[key];
      const converted = piArgument(tool, key, value, output, version);
      putPath(this.values, path, converted);
      if (sameJson(converted, value)) this.kept.push([key, path]);
    }
    // Keys without a pi counterpart keep their names unless pi uses the name. An
    // object lists keys that are integers first, a dict of Python in the order given.
    for (const [key, value] of Object.entries(given)) {
      if (keys.has(key) || Object.hasOwn(this.values, key)) continue;
      // A plain assignment of "__proto__" would set the prototype instead of a key.
      Object.defineProperty(this.values, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
      this.kept.push([key, [key]]);
    }
  }
}

export type AttachmentBlock =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly data: string; readonly mimeType: string };

// Images stay images; any other file becomes a note with its type and size.
export function attachmentBlock(
  part: Readonly<Record<string, unknown>>,
): AttachmentBlock {
  const given = textOf(part["mime"]);
  const fileMime =
    given === undefined || given === "" ? "application/octet-stream" : given;
  const url = textOf(part["url"]) ?? "";
  const comma = url.indexOf(",");
  const header = comma < 0 ? "" : url.slice(0, comma);
  const lower = header.toLowerCase();
  // The scheme and the base64 mark go in any case, as in RFC 2397; Python takes them
  // in lower case only (q3-case).
  if (comma < 0 || !lower.startsWith(DATA_SCHEME)) {
    return { type: "text", text: `[attachment ${fileMime}, linked file omitted]` };
  }
  const payload = url.slice(comma + 1);
  const params = header.slice(DATA_SCHEME.length);
  const end = params.indexOf(";");
  const named = end < 0 ? params : params.slice(0, end);
  const mime = named === "" ? fileMime : named;
  let size: number;
  if (lower.endsWith(BASE64_MARK)) {
    // trim() drops U+FEFF and keeps U+001C-U+001F and U+0085, strip() of Python does
    // the opposite; opencode writes none of them in a type.
    const type = mime.trim().toLowerCase();
    // Providers compare the type as is, so it goes in lower case.
    if (PI_IMAGE_TYPES.has(type)) return { type: "image", data: payload, mimeType: type };
    // The decoded size, with %XX taken off first as browsers do: Python counts the
    // characters, so a blob of MCP or ACP with line breaks came out bigger
    // (q2-b64-size).
    size = Buffer.from(payload.replace(ESCAPE, unescapeByte), "base64").length;
  } else {
    size = Buffer.byteLength(payload.replace(ESCAPE, "%"), "utf8");
  }
  return { type: "text", text: `[attachment ${mime}, ${String(size)} bytes omitted]` };
}
