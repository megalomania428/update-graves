import { join } from "node:path";
import { textOf, type Context } from "./common.js";
import { ArchiveEntry, type TreeSlot } from "./entries.js";
import { whole } from "./json.js";
import { OpencodeTranscript } from "./opencodeTranscript.js";
import type { OpencodeMessage, OpencodeSession } from "./opencodeValues.js";
import type { SessionFile } from "./sessionFile.js";
import {
  EVENT_RECORD,
  PiSessionWriter,
  SESSION_RECORD,
  type LineSink,
  type WriterHeader,
} from "./sessionWriter.js";
import { isoMs } from "./time.js";
import type { OpencodePart } from "./toolParts.js";

type Data = Readonly<Record<string, unknown>>;

// The version of the session files the import writes: the format of its entries. A
// newer pi migrates older files, so the header keeps this one, and a test holds it
// to CURRENT_SESSION_VERSION of pi.
export const PI_SESSION_VERSION = 3;

// The rows of an opencode database a transcription reads, in the order of the script:
// the reader of step 071 takes them from SQLite, a test from memory.
export interface TranscriptSource {
  // The session row without share_url, the row of its project and its todos.
  sessionRecord(session: OpencodeSession): Data;
  // The session_message rows of the session by time_created and id, as they are.
  events(sessionId: string): readonly Data[];
  // The messages by time_created and id; the parts of one are read before the next.
  messages(sessionId: string): Iterable<OpencodeMessage>;
  parts(messageId: string): readonly OpencodePart[];
}

// The fields of a place, which Python passes by position.
interface PlaceFields {
  readonly session: OpencodeSession;
  readonly cwd: string;
  readonly slot: TreeSlot;
  readonly original: string;
  readonly parentPath: string | undefined;
}

// Where an opencode session goes: its cwd, its slot of the tree, the file it has in the
// session dir of pi and the file of its parent there.
export class OpencodePlace {
  readonly session: OpencodeSession;
  readonly cwd: string;
  readonly slot: TreeSlot;
  readonly original: string;
  readonly parentPath: string | undefined;

  constructor(fields: PlaceFields) {
    this.session = fields.session;
    this.cwd = fields.cwd;
    this.slot = fields.slot;
    this.original = fields.original;
    this.parentPath = fields.parentPath;
  }

  get target(): string {
    return join(this.slot.dayDir, this.session.fileName);
  }

  header(): WriterHeader {
    const header: WriterHeader = {
      type: "session",
      version: PI_SESSION_VERSION,
      id: this.session.sessionId,
      timestamp: isoMs(this.session.created),
      cwd: this.cwd,
    };
    if (this.parentPath === undefined) return header;
    return { ...header, parentSession: this.parentPath };
  }

  entry(messageCount: number, name: string | undefined): ArchiveEntry {
    // An archive time of 0 is a time, as None is the only missing one in Python.
    const { archived, updated } = this.session;
    return new ArchiveEntry({
      sessionId: this.session.sessionId,
      cwd: this.cwd,
      archivedAt: isoMs(archived ?? updated),
      originalPath: this.original,
      messageCount,
      name,
      parentSessionPath: this.parentPath,
    });
  }
}

// An update keeps the cwd and the parent of the archived file, as --repair set them.
// Like the script, it keeps any parent but null, also one that is not a string, and
// drops the new parent when the archived file has none.
function keptHeader(header: WriterHeader, stored: Data): WriterHeader {
  const cwd = stored["cwd"];
  const kept: WriterHeader = {
    type: header.type,
    version: header.version,
    id: header.id,
    timestamp: header.timestamp,
    cwd: typeof cwd === "string" ? cwd : header.cwd,
  };
  const parent = stored["parentSession"];
  if (parent === undefined || parent === null) return kept;
  return { ...kept, parentSession: parent };
}

// Writes the session_message rows up to a moment, one at the moment included, and
// returns the later ones; all of them without a moment. The script calls them switch
// events, but rows of every type go, as they are.
function writeEvents(
  writer: PiSessionWriter,
  events: readonly Data[],
  until: number | undefined,
): readonly Data[] {
  for (const [index, event] of events.entries()) {
    const moment = whole(event["time_created"]);
    if (until !== undefined && moment > until) return events.slice(index);
    writer.add("custom", moment, {
      customType: EVENT_RECORD,
      data: { eventID: event["id"] ?? null, row: event },
    });
  }
  return [];
}

// One opencode session as a pi session file: the session data, then the messages with
// the session_message rows between them by time, then the names of an earlier file.
export class Transcription {
  header: WriterHeader;
  messageCount = 0;
  latestStamp: string | undefined;
  name: string | undefined;
  private carried: readonly Data[] = [];

  constructor(
    private readonly source: TranscriptSource,
    private readonly place: OpencodePlace,
  ) {
    this.header = place.header();
  }

  // An update keeps the header values and the later names of the archived file.
  static updating(
    source: TranscriptSource,
    place: OpencodePlace,
    stored: Pick<SessionFile, "header" | "carried">,
  ): Transcription {
    const transcription = new Transcription(source, place);
    transcription.header = keptHeader(transcription.header, stored.header);
    transcription.carried = stored.carried();
    return transcription;
  }

  // Ctrl+C stops the writing before a message and leaves the metrics as they were; the
  // caller removes the unfinished file.
  write(sink: LineSink, context: Pick<Context, "progress" | "checkInterrupt">): void {
    const session = this.place.session;
    const used = this.carried.map((entry) => textOf(entry["id"]) ?? "");
    const writer = new PiSessionWriter(sink, this.header, used);
    writer.add("custom", session.created, {
      customType: SESSION_RECORD,
      data: this.source.sessionRecord(session),
    });
    const name = session.name;
    if (name !== undefined) writer.add("session_info", session.created, { name });
    const transcript = new OpencodeTranscript(writer, session.version);
    let events = this.source.events(session.sessionId);
    for (const message of this.source.messages(session.sessionId)) {
      context.checkInterrupt();
      events = writeEvents(writer, events, message.created);
      transcript.add(message, this.source.parts(message.messageId));
      // A long session keeps the progress going.
      context.progress.show();
    }
    writeEvents(writer, events, undefined);
    writer.close();
    for (const entry of this.carried) writer.carry(entry);
    this.messageCount = writer.messageCount;
    this.latestStamp = writer.latestStamp;
    this.name = writer.name;
  }
}
