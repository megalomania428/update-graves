import { createHash } from "node:crypto";
import { textOf } from "./common.js";
import { isObject, objectOf, withoutCookies, withoutSurrogates } from "./json.js";
import type { OpencodeMessage } from "./opencodeValues.js";
import { pythonStrip } from "./options.js";
import { isoMs, laterStamp } from "./time.js";

type Data = Readonly<Record<string, unknown>>;
type Entry = Record<string, unknown>;

// The customType of the custom entries the opencode import writes. imported_entry of
// step 023 tells the imported entries by the prefix.
export const RECORD_PREFIX = "opencode-import.";
export const SESSION_RECORD = `${RECORD_PREFIX}session`;
export const MESSAGE_RECORD = `${RECORD_PREFIX}message`;
export const PART_RECORD = `${RECORD_PREFIX}part`;
export const EVENT_RECORD = `${RECORD_PREFIX}event`;
const ENTRY_ID_LENGTH = 8;
const ENCODER = new TextEncoder();

// Takes the bytes of one line of the session file with its line feed.
export type LineSink = (bytes: Uint8Array) => void;

// The first line of a pi session file. Its id seeds the ids of the entries.
export interface WriterHeader {
  readonly type: "session";
  readonly version: number;
  readonly id: string;
  readonly timestamp: string;
  readonly cwd: string;
  // A path from pi, pi-web and --repair; an update keeps any other value of the
  // archived file, as the script does.
  readonly parentSession?: unknown;
}

// bool() of Python for JSON values.
function truthy(value: unknown): boolean {
  if (typeof value === "string") return value !== "";
  if (typeof value === "number") return value !== 0;
  if (Array.isArray(value)) return value.length > 0;
  if (isObject(value)) return Object.keys(value).length > 0;
  return value === true;
}

// Writes a pi session file entry by entry, each entry continuing the previous one.
export class PiSessionWriter {
  private readonly sink: LineSink;
  private readonly seed: string;
  private readonly ids: Set<string>;
  private sequence = 0;
  private lastId: string | null = null;
  private latest: string | undefined;
  private current: string | undefined;
  private messages = 0;
  // A compaction that keeps no earlier entry waits for the entry after it, and the
  // custom entries after it wait with it.
  private held: { readonly id: string; readonly entry: Entry } | undefined;
  private heldAfter: Entry[] = [];

  constructor(sink: LineSink, header: WriterHeader, taken: Iterable<string>) {
    this.sink = sink;
    this.seed = header.id;
    this.ids = new Set(taken);
    this.write(header);
  }

  get messageCount(): number {
    return this.messages;
  }

  get latestStamp(): string | undefined {
    return this.latest;
  }

  get name(): string | undefined {
    return this.current;
  }

  add(kind: string, momentMs: number, fields: Data): string {
    const entryId = this.nextId();
    const head: [string, unknown][] = [
      ["type", kind],
      ["id", entryId],
      ["parentId", this.lastId],
      ["timestamp", isoMs(momentMs)],
    ];
    // The fields come last and keep the place of a key they repeat, as {**a, **b}.
    const entry = Object.fromEntries([...head, ...Object.entries(fields)]);
    this.lastId = entryId;
    if (kind === "message") this.messages += 1;
    if (kind === "custom" && this.held !== undefined) {
      this.heldAfter.push(entry);
      return entryId;
    }
    this.release(entryId);
    if (kind === "compaction" && !truthy(entry["firstKeptEntryId"])) {
      this.held = { id: entryId, entry };
    } else {
      this.write(entry);
    }
    return entryId;
  }

  carry(entry: Data): void {
    // An entry of an earlier file keeps its id and time at the end of the new one.
    const tail: [string, unknown] = ["parentId", this.lastId];
    const carried = Object.fromEntries([...Object.entries(entry), tail]);
    this.lastId = textOf(entry["id"]) ?? null;
    this.write(carried);
  }

  close(): void {
    if (this.held === undefined) return;
    // A compaction at the end keeps nothing before it: it points to itself, by the id it
    // is written with, which the fields may have replaced. The script writes a non-string
    // id of the fields with str(); the import gives no such fields.
    this.release(textOf(this.held.entry["id"]) ?? this.held.id);
  }

  private write(data: object): void {
    // JSON.stringify would escape a lone surrogate, so it becomes U+FFFD before, in keys
    // and values. Two keys equal after that merge, where the script writes both; the
    // import gives no such keys.
    const clean = objectOf(withoutSurrogates(data));
    this.sink(ENCODER.encode(`${JSON.stringify(clean)}\n`));
    this.latest = laterStamp(this.latest, textOf(clean["timestamp"]));
    if (clean["type"] === "session_info") {
      // The name is the one of the written line, so a summary gets the replacement
      // character of the file where the script keeps the surrogate and fails later.
      const name = pythonStrip(textOf(clean["name"]) ?? "");
      this.current = name === "" ? undefined : name;
    }
  }

  private nextId(): string {
    for (;;) {
      this.sequence += 1;
      const candidate = chainId(this.seed, this.sequence);
      if (!this.ids.has(candidate)) {
        this.ids.add(candidate);
        return candidate;
      }
    }
  }

  private release(firstKept: string): void {
    const held = this.held;
    if (held === undefined) return;
    held.entry["firstKeptEntryId"] = firstKept;
    this.write(held.entry);
    for (const entry of this.heldAfter) this.write(entry);
    this.held = undefined;
    this.heldAfter = [];
  }
}

// The id of the entry the import numbers sequence in a session. The ids depend only on
// the session and the order of its entries, so the same session is written byte for
// byte the same way again.
export function chainId(seed: string, sequence: number): string {
  // A lone surrogate of the id is hashed as U+FFFD where the script fails; opencode ids
  // are ASCII.
  return createHash("sha256")
    .update(`${seed}\n${String(sequence)}`)
    .digest("hex")
    .slice(0, ENTRY_ID_LENGTH);
}

// The custom record of an opencode message: its row without the cookies of an API
// error and its parts.
export function messageRecord(message: OpencodeMessage, items: readonly unknown[]): Data {
  return {
    messageID: message.messageId,
    message: message.columns,
    data: withoutCookies(message.data),
    parts: items,
  };
}
