import { uniqueEntryId } from "../sessions/sessionArchiveStore.js";
import { textOf } from "./common.js";
import { appendLine } from "./fileMoves.js";
import { isWritable, parseJsonLine, reading } from "./files.js";
import type { FileContext, Reader } from "./fileTimes.js";
import { cleanText, isObject, objectOf } from "./json.js";
import { pythonStrip } from "./options.js";
import { laterStamp, nowIso } from "./time.js";

// Private copies until the lanes merge: OPENCODE_API belongs to step 060 and
// RECORD_PREFIX to step 061, whose modules replace them then.
const OPENCODE_API = "opencode";
const RECORD_PREFIX = "opencode-import.";
const IMPORTED_KINDS: ReadonlySet<string> = new Set([
  "session",
  "session_info",
  "model_change",
  "compaction",
]);
// user and toolResult are the roles the import writes, so they are its own. bashExecution
// and other pi roles are foreign: a deviation from Python, agreed at step 023.
// A user message with no answer is told apart at step 076.
const IMPORTED_ROLES: ReadonlySet<string> = new Set(["user", "toolResult"]);
const CHUNK_BYTES = 64 * 1024;
const LINE_FEED = 0x0a;

// os.access(W_OK) of Python said no before a name was added. name_entry of Python
// catches it, as PermissionError, together with EACCES and EPERM of the write.
export class ReadOnlyError extends Error {
  constructor(readonly path: string) {
    super(`${path} is read-only`);
  }
}

// What the converter needs of a session file, read once: its header, counts, names and
// the entries pi wrote after the import.
export class SessionFile {
  header: Record<string, unknown> = {};
  messageCount = 0;
  name: string | undefined;
  hasNameEntry = false;
  firstUserText = "";
  readonly entryIds = new Set<string>();
  lastId: string | undefined;
  latestTimestamp: string | undefined;
  readonly names: Record<string, unknown>[] = [];
  // A string type as is, a missing one and null as None like Python, the rest as JSON.
  readonly foreign = new Set<string>();

  constructor(private readonly context: FileContext, readonly path: string) {
    context.times.note(path);
    reading(path, () => {
      eachLine(context.reader, path, (raw) => {
        const entry = parseJsonLine(raw);
        if (entry !== undefined) this.take(entry);
      });
    });
  }

  // The names given after the import: the import names a session at its creation.
  // A name with the header's time is dropped too, as in Python: the namer names no
  // session without a user message, which comes after the header.
  carried(): Record<string, unknown>[] {
    const created = this.header["timestamp"] ?? null;
    return this.names.filter((entry) => (entry["timestamp"] ?? null) !== created);
  }

  appendName(name: string): void {
    if (!isWritable(this.path)) throw new ReadOnlyError(this.path);
    // A lone surrogate becomes a replacement character, as in the other session lines:
    // Python fails on it, and the text of a session goes to the providers.
    const text = cleanText(name);
    const id = uniqueEntryId(this.entryIds);
    // The name is as old as the latest entry, so the session keeps its place in the list.
    const line = JSON.stringify({
      type: "session_info",
      id,
      parentId: this.lastId ?? null,
      timestamp: this.latestTimestamp ?? nowIso(),
      name: text,
    });
    // The summary gets the name later and must not get ahead of the file.
    appendLine(this.context, this.path, Buffer.from(line, "utf8"));
    this.entryIds.add(id);
    this.lastId = id;
    this.name = text === "" ? undefined : text;
    this.hasNameEntry = true;
  }

  private take(entry: Record<string, unknown>): void {
    const kind = entry["type"];
    this.latestTimestamp = laterStamp(this.latestTimestamp, textOf(entry["timestamp"]));
    if (!importedEntry(entry)) this.foreign.add(kindText(kind));
    if (kind === "session") {
      if (Object.keys(this.header).length === 0) this.header = entry;
      return;
    }
    const id = entry["id"];
    if (typeof id === "string") {
      this.entryIds.add(id);
      this.lastId = id;
    }
    if (kind === "message") {
      this.messageCount += 1;
      if (this.firstUserText === "") this.firstUserText = userText(entry["message"]);
    } else if (kind === "session_info") {
      const value = entry["name"];
      const cleaned = typeof value === "string" ? pythonStrip(value) : "";
      this.name = cleaned === "" ? undefined : cleaned;
      this.hasNameEntry = true;
      this.names.push(entry);
    }
  }
}

function importedEntry(entry: Record<string, unknown>): boolean {
  const kind = entry["type"];
  if (kind === "message") {
    const message = objectOf(entry["message"]);
    const role = message["role"];
    if (role === "assistant") return message["api"] === OPENCODE_API;
    return typeof role === "string" && IMPORTED_ROLES.has(role);
  }
  if (kind === "custom") {
    return (textOf(entry["customType"]) ?? "").startsWith(RECORD_PREFIX);
  }
  return typeof kind === "string" && IMPORTED_KINDS.has(kind);
}

// str() of Python for a missing type is "None". Other types that are not strings no
// producer writes: they read as JSON, and a list, where Python fails, is foreign.
function kindText(kind: unknown): string {
  if (typeof kind === "string") return kind;
  return kind === undefined || kind === null ? "None" : JSON.stringify(kind);
}

function userText(message: unknown): string {
  if (!isObject(message) || message["role"] !== "user") return "";
  const content = message["content"];
  if (typeof content === "string") return pythonStrip(content);
  if (!Array.isArray(content)) return "";
  const texts = content.map((part) => partText(part)).filter((text) => text !== "");
  return pythonStrip(texts.join("\n"));
}

function partText(part: unknown): string {
  if (!isObject(part) || part["type"] !== "text") return "";
  return textOf(part["text"]) ?? "";
}

// The lines of a binary file of Python, each with its "\n", the last one without it when
// the file does not end in one. A line may span many chunks.
function eachLine(reader: Reader, path: string, take: (raw: Uint8Array) => void): void {
  const descriptor = reader.open(path);
  try {
    const buffer = new Uint8Array(CHUNK_BYTES);
    const pieces: Uint8Array[] = [];
    let count = reader.read(descriptor, buffer);
    while (count > 0) {
      const chunk = buffer.subarray(0, count);
      let start = 0;
      let end = chunk.indexOf(LINE_FEED);
      while (end >= 0) {
        pieces.push(chunk.slice(start, end + 1));
        take(Buffer.concat(pieces));
        pieces.length = 0;
        start = end + 1;
        end = chunk.indexOf(LINE_FEED, start);
      }
      if (start < count) pieces.push(chunk.slice(start));
      count = reader.read(descriptor, buffer);
    }
    if (pieces.length > 0) take(Buffer.concat(pieces));
  } finally {
    reader.close(descriptor);
  }
}
