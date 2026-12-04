import {
  CURRENT_SESSION_VERSION,
  type SessionHeader,
} from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { Counts, Progress } from "./converter.js";
import { TreeSlot } from "./entries.js";
import { readFixtures } from "./fixtures.testSupport.js";
import { Interrupted } from "./interrupt.js";
import { getPath, isObject } from "./json.js";
import {
  assistantData,
  compactionPart,
  entriesOf,
  eventRow,
  filePart,
  fullTools,
  lineSink,
  memorySource,
  message,
  messageRecords,
  NEW_YEAR,
  NEW_YEAR_MS,
  part,
  projectRow,
  reasoningPart,
  sessionRow,
  stepPart,
  textPart,
  todoRow,
  userData,
  type AddedMessage,
} from "./opencodeRows.testSupport.js";
import {
  OpencodePlace,
  PI_SESSION_VERSION,
  Transcription,
  type TranscriptSource,
} from "./opencodeTranscription.js";
import { OpencodeSession } from "./opencodeValues.js";
import { restoredRows } from "./restored.testSupport.js";
import type { SessionFile } from "./sessionFile.js";
import { SESSION_RECORD } from "./sessionWriter.js";

type Data = Readonly<Record<string, unknown>>;
type PartRow = readonly [string, Data, Data];
type MessageRow = readonly [string, number, Data, Data, readonly PartRow[]];

// The place of tests/archive-golden/steps/s064_transcription.py, by the names of Python.
interface PlaceArgs {
  readonly cwd: string;
  readonly root: string;
  readonly original: string;
  readonly parent_path: string | null;
}

// The rows the reader gives for one session.
interface RowsArgs {
  readonly record: Data;
  readonly events: Data[];
  readonly messages: readonly MessageRow[];
}

// The header and later names of an archived file an update takes.
interface StoredArgs {
  readonly header: Data;
  readonly carried: Data[];
}

const SESSION = "ses_f";
const CWD = "/work/proj-a";
const PARENT = "/agent/sessions/parent.jsonl";
// A context that never stops; its progress prints nothing within five seconds.
const QUIET = {
  progress: new Progress(new Counts(), () => undefined),
  checkInterrupt: () => undefined,
};

function at(second: number): number {
  return NEW_YEAR_MS + second * 1000;
}

function placeOf(row: Data, fields: PlaceArgs): OpencodePlace {
  const session = OpencodeSession.of(row);
  return new OpencodePlace({
    session,
    cwd: fields.cwd,
    slot: TreeSlot.at(fields.root, fields.cwd, session.created),
    original: fields.original,
    parentPath: fields.parent_path ?? undefined,
  });
}

type ArchivedFile = Pick<SessionFile, "header" | "carried">;

function archivedFile({ header, carried }: StoredArgs): ArchivedFile {
  return { header, carried: () => carried };
}

function placeFor(row: Data, parentPath: string | null = null): OpencodePlace {
  const original = `/agent/sessions/${SESSION}.jsonl`;
  return placeOf(row, { cwd: CWD, root: "/data", original, parent_path: parentPath });
}

// The adapter functions of s064_transcription.py.
function placed(
  row: Data,
  fields: PlaceArgs,
  messageCount: number,
  name: string | null,
): unknown {
  const where = placeOf(row, fields);
  return {
    header: where.header(),
    target: where.target,
    entry: where.entry(messageCount, name ?? undefined).toSummary(),
  };
}

function transcription(
  row: Data,
  fields: PlaceArgs,
  { record, events, messages }: RowsArgs,
  stored: StoredArgs | null,
): unknown {
  const added = messages.map(([id, created, data, columns, rows]): AddedMessage => [
    message(id, created, data, columns),
    rows.map(([partId, partData, partColumns]) => part(partId, partData, partColumns)),
  ]);
  const where = placeOf(row, fields);
  const source = memorySource(where.session.sessionId, record, events, added);
  const transcribed =
    stored === null
      ? new Transcription(source, where)
      : Transcription.updating(source, where, archivedFile(stored));
  return {
    lines: linesOf(transcribed).join("").split("\n"),
    header: transcribed.header,
    message_count: transcribed.messageCount,
    latest_stamp: transcribed.latestStamp ?? null,
    name: transcribed.name ?? null,
  };
}

const FUNCTIONS: Record<string, (...args: never[]) => unknown> = {
  placed,
  transcription,
};

// Objects as lists of their keys and values in order, so the order of keys counts.
function pairs(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item: unknown) => pairs(item));
  if (!isObject(value)) return value;
  return Object.entries(value).map(([key, item]) => [key, pairs(item)]);
}

// Python writes the float cost 1.0 where Node writes 1, so the lines compare by value.
function byValue(result: unknown): unknown {
  if (!isObject(result)) return result;
  const lines = result["lines"];
  if (!Array.isArray(lines)) return result;
  const entries = lines.map((line: unknown): unknown =>
    typeof line === "string" && line !== "" ? pairs(JSON.parse(line)) : line,
  );
  return { ...result, lines: entries };
}

// The written lines of a transcription in a context that never stops.
function linesOf(transcribed: Transcription): string[] {
  const lines: string[] = [];
  transcribed.write(lineSink(lines), QUIET);
  return lines;
}

// The APIError of LosslessTest T:1450-1458 with the given response headers.
function failure(responseHeaders: Data): Data {
  return { name: "APIError", data: { message: "bad gateway", responseHeaders } };
}

// A message at a second of the new year with the columns of OpencodeDb.message
// T:149-181 and the parts <id>-p1, <id>-p2 and so on.
function stored(id: string, second: number, data: Data, parts: Data[]): AddedMessage {
  const columns = { time_created: at(second), time_updated: at(second) + 2 };
  const partColumns = { time_created: at(second), time_updated: at(second) + 1 };
  return [
    message(id, at(second), data, columns),
    parts.map((item, index) => part(`${id}-p${String(index + 1)}`, item, partColumns)),
  ];
}

// The session of LosslessTest.full_session T:1374-1475 without its share data, which
// the reader of step 071 leaves out.
function losslessSession(): { source: TranscriptSource; added: AddedMessage[] } {
  const row = sessionRow(SESSION, at(0), { directory: CWD, version: "1.1.53" });
  const project = projectRow("prj_a", { worktree: CWD });
  const todos = [todoRow(SESSION, 0)];
  const record = { sessionID: SESSION, session: row, project, todos };
  const events = [
    eventRow(SESSION, "evt_1", at(5), "agent-switched", { agent: "build" }),
    eventRow(SESSION, "evt_2", at(15), "model-switched", { model: { id: "m2" } }),
  ];
  const diffs = [{ file: "a.py", before: "x\n", after: "y\n" }];
  const headers = { "Set-Cookie": "_cfuvid=1", "request-id": "req_1" };
  const image = filePart("data:image/png;base64,QUJD", "image/png");
  const added = [
    stored("m1", 10, { ...userData(), summary: { diffs } }, [textPart("please"), image]),
    stored("m2", 20, assistantData({ path: { cwd: CWD } }), fullTools()),
    stored("m3", 30, assistantData({ error: failure(headers) }), [stepPart(1, 1, 0)]),
    stored("m4", 40, userData(), [compactionPart()]),
    stored("m5", 41, assistantData({ summary: true }), [
      textPart("summary text"),
      reasoningPart("why"),
    ]),
  ];
  return { source: memorySource(SESSION, record, events, added), added };
}

describe("an opencode session as a whole pi session file", () => {
  it.each(readFixtures("opencode-transcription.jsonl"))(
    "$fn matches Python, case %#",
    (fixture) => {
      const fn = FUNCTIONS[fixture.fn];
      if (fn === undefined) throw new Error(`no function for ${fixture.fn}`);
      expect(fixture.error).toBeUndefined();
      const result: unknown = Reflect.apply(fn, undefined, fixture.args);
      expect(byValue(result)).toStrictEqual(byValue(fixture.result));
    },
  );

  it("writes the session version of the entries, which pi has too", () => {
    // satisfies checks the expected header against the type of pi.
    const expected = {
      type: "session",
      version: CURRENT_SESSION_VERSION,
      id: SESSION,
      timestamp: NEW_YEAR,
      cwd: CWD,
      parentSession: PARENT,
    } satisfies SessionHeader;
    expect(PI_SESSION_VERSION).toBe(CURRENT_SESSION_VERSION);
    expect(placeFor(sessionRow(SESSION, at(0)), PARENT).header()).toStrictEqual(expected);
  });

  it("rebuilds the rows of opencode from the session file", () => {
    // LosslessTest T:1504-1541: the custom entries give back every row, an API error
    // loses only its cookie, and the events lie between the messages by time.
    const { source, added } = losslessSession();
    const row = sessionRow(SESSION, at(0));
    const lines = linesOf(new Transcription(source, placeFor(row)));
    const entries = entriesOf(lines);
    const rebuilt = restoredRows(entries);
    expect(rebuilt.session).toStrictEqual(source.sessionRecord(OpencodeSession.of(row)));
    expect(rebuilt.events).toStrictEqual(source.events(SESSION));
    const cookieless = assistantData({ error: failure({ "request-id": "req_1" }) });
    const messages = added.map(([each]) => ({
      id: each.messageId,
      session_id: SESSION,
      ...each.columns,
      data: each.messageId === "m3" ? cookieless : each.data,
    }));
    expect(rebuilt.messages).toStrictEqual(messages);
    const parts = added.flatMap(([each, items]) =>
      items.map((item) => ({
        id: item.partId,
        message_id: each.messageId,
        session_id: SESSION,
        ...item.columns,
        data: item.data,
      })),
    );
    expect(rebuilt.parts).toStrictEqual(parts);
    const text = lines.join("");
    expect([text.includes("_cfuvid"), text.includes("Set-Cookie")]).toStrictEqual([
      false,
      false,
    ]);
    expect(text.includes("req_1")).toBe(true);
    const order = entries.flatMap((entry) => {
      const id = getPath(entry, ["data", "eventID"]);
      if (typeof id === "string") return [id];
      return messageRecords([entry]).map((each) => each["messageID"]);
    });
    expect(order).toStrictEqual(["evt_1", "m1", "evt_2", "m2", "m3", "m4", "m5"]);
    const second = entries[1];
    const first = [getPath(second, ["customType"]), getPath(second, ["parentId"])];
    expect(first).toStrictEqual([SESSION_RECORD, null]);
  });

  it("checks Ctrl+C before each message and shows the progress after it", () => {
    // Each call of the clock moves five seconds on, so every show() prints a line.
    let now = 0;
    const clock = (): number => {
      now += 5;
      return now;
    };
    const shown: string[] = [];
    const say = (line: string): void => {
      shown.push(line);
    };
    let checks = 0;
    const context = {
      progress: new Progress(new Counts(), say, clock),
      checkInterrupt: (): void => {
        checks += 1;
        if (checks === 3) throw new Interrupted();
      },
    };
    const added = ["m1", "m2", "m3"].map((id, index) =>
      stored(id, index + 1, userData(), [textPart(id)]),
    );
    const events = [eventRow(SESSION, "evt_3", at(3), "agent-switched", { agent: "b" })];
    const transcribed = new Transcription(
      memorySource(SESSION, {}, events, added),
      placeFor(sessionRow(SESSION, at(0))),
    );
    const lines: string[] = [];
    expect(() => {
      transcribed.write(lineSink(lines), context);
    }).toThrow(Interrupted);
    const ids = messageRecords(entriesOf(lines)).map((each) => each["messageID"]);
    expect(ids).toStrictEqual(["m1", "m2"]);
    // The event before the third message is not written after Ctrl+C.
    expect(JSON.stringify(entriesOf(lines))).not.toContain("evt_3");
    expect(shown).toHaveLength(2);
    // The metrics stay as they were before the write.
    const metrics = [transcribed.messageCount, transcribed.latestStamp, transcribed.name];
    expect(metrics).toStrictEqual([0, undefined, undefined]);
  });

  it("keeps the ids of the carried names out of the new entries", () => {
    const added = [stored("m1", 1, userData(), [textPart("hi")])];
    const source = memorySource(SESSION, {}, [], added);
    const row = sessionRow(SESSION, at(0));
    const fresh = entriesOf(linesOf(new Transcription(source, placeFor(row))));
    const name = {
      type: "session_info",
      id: getPath(fresh[1], ["id"]),
      parentId: "old",
      timestamp: "2026-02-01T00:00:00.000Z",
      name: "kept",
    };
    const update = Transcription.updating(source, placeFor(row), {
      header: {},
      carried: () => [name],
    });
    const entries = entriesOf(linesOf(update));
    const ids = entries.slice(1).map((entry) => getPath(entry, ["id"]));
    expect(new Set(ids).size).toBe(ids.length);
    const before = getPath(entries.at(-2), ["id"]);
    expect(entries.at(-1)).toStrictEqual({ ...name, parentId: before });
    expect([update.name, update.latestStamp, update.messageCount]).toStrictEqual([
      "kept",
      "2026-02-01T00:00:00.000Z",
      1,
    ]);
  });
});
