import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  messageRow,
  partRow,
  writeDatabase,
  type Tables,
} from "./opencodeDb.testSupport.js";
import { OpencodeReader } from "./opencodeReader.js";
import {
  NEW_YEAR_MS,
  eventRow,
  projectRow,
  sessionRow,
  textPart,
  todoRow,
  userData,
} from "./opencodeRows.testSupport.js";

const SHARE = "https://opncd.ai/share/abc";
const EVENT = { type: "agent", agent: "build" };

let dir: string | undefined;

afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function tempDir(): string {
  dir = mkdtempSync(join(tmpdir(), "pi-web-archive-reader-"));
  return dir;
}

function withReader<T>(path: string, use: (reader: OpencodeReader) => T): T {
  const reader = new OpencodeReader(path);
  try {
    return use(reader);
  } finally {
    reader.close();
  }
}

// Rows written out of order, with the columns opencode has beyond the golden schema.
function rows(): Tables {
  return {
    project: [projectRow("prj_a")],
    session: [
      sessionRow("ses_b", NEW_YEAR_MS),
      sessionRow("ses_a", NEW_YEAR_MS, { share_url: SHARE }),
      sessionRow("ses_c", NEW_YEAR_MS - 1, { project_id: null }),
    ],
    message: [
      messageRow("msg_b", "ses_a", NEW_YEAR_MS + 10, userData()),
      messageRow("msg_a", "ses_a", NEW_YEAR_MS + 10, userData()),
      { ...messageRow("msg_c", "ses_a", NEW_YEAR_MS + 5, userData()), extra: "kept" },
    ],
    part: [
      partRow("prt_b", "msg_a", "ses_a", textPart("two")),
      partRow("prt_a", "msg_a", "ses_a", textPart("one")),
    ],
    todo: [todoRow("ses_a", 1), todoRow("ses_a", 0)],
    session_message: [
      eventRow("ses_a", "evt_b", NEW_YEAR_MS + 3, "agent", EVENT),
      eventRow("ses_a", "evt_a", NEW_YEAR_MS + 3, "agent", EVENT),
    ],
  };
}

function database(extra = "", tables = rows()): string {
  const path = join(dir ?? tempDir(), "opencode.db");
  writeDatabase(path, tables, extra);
  return path;
}

// Mode, exact mtime and bytes of every file of a directory.
function snapshot(root: string): Record<string, string> {
  const files = readdirSync(root).map((name): [string, string] => {
    const path = join(root, name);
    const stat = statSync(path, { bigint: true });
    const hash = createHash("sha256").update(readFileSync(path)).digest("hex");
    return [name, `${String(stat.mode)} ${String(stat.mtimeNs)} ${hash}`];
  });
  return Object.fromEntries(files);
}

// SymlinkedDatabaseTest T:977-1007: a link to real/real.db, the journal next to it.
function linked(journal: string | undefined, aliasJournal?: string): string {
  const root = dir ?? tempDir();
  mkdirSync(join(root, "real"));
  const real = join(root, "real", "real.db");
  writeDatabase(real, rows());
  if (journal !== undefined) writeFileSync(`${real}-wal`, journal);
  const alias = join(root, "alias.db");
  symlinkSync(real, alias);
  if (aliasJournal !== undefined) writeFileSync(`${alias}-wal`, aliasJournal);
  return alias;
}

// The names of the columns of a table in the order of the database.
function columnNames(path: string, table: string): string[] {
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    const info = database.prepare(`PRAGMA table_info("${table}")`).all();
    return info.map((column) => String(column["name"]));
  } finally {
    database.close();
  }
}

// The descriptors of this process that lead to the file.
function openedAs(path: string): number {
  const fds = readdirSync("/proc/self/fd");
  return fds.filter((fd) => {
    try {
      return readlinkSync(join("/proc/self/fd", fd)) === path;
    } catch {
      return false;
    }
  }).length;
}

describe("OpencodeReader", () => {
  it("gives the rows in the order of the script", () => {
    withReader(database(), (reader) => {
      expect(reader.sessions().map((session) => session.sessionId)).toEqual([
        "ses_c",
        "ses_a",
        "ses_b",
      ]);
      // The parts of a message are read while the messages are being read.
      const read = [...reader.messages("ses_a")].map((message) => [
        message.messageId,
        reader.parts(message.messageId).map((part) => part.partId),
      ]);
      expect(read).toEqual([
        ["msg_c", []],
        ["msg_a", ["prt_a", "prt_b"]],
        ["msg_b", []],
      ]);
      const events = reader.events("ses_a").map((event) => event["id"]);
      expect(events).toEqual(["evt_a", "evt_b"]);
      expect(reader.hasMessages("ses_a")).toBe(true);
      expect(reader.hasMessages("ses_b")).toBe(false);
      expect(reader.events("ses_b")).toEqual([]);
    });
  });

  it("keeps every column of a row but the moved ones and share_url", () => {
    withReader(database(), (reader) => {
      const first = [...reader.messages("ses_a")][0];
      expect(first?.created).toBe(NEW_YEAR_MS + 5);
      expect(first?.data).toEqual(userData());
      expect(first?.columns).toEqual({
        time_created: NEW_YEAR_MS + 5,
        time_updated: NEW_YEAR_MS + 5,
        extra: "kept",
      });
      const [part] = reader.parts("msg_a");
      expect(part?.data).toEqual(textPart("one"));
      const times = { time_created: NEW_YEAR_MS, time_updated: NEW_YEAR_MS };
      expect(part?.columns).toEqual(times);
      const session = reader.sessions().find((found) => found.sessionId === "ses_a");
      if (session === undefined) throw new Error("no session ses_a");
      const row = Object.entries(sessionRow("ses_a", NEW_YEAR_MS));
      const kept = Object.fromEntries(row.filter(([key]) => key !== "share_url"));
      expect(reader.sessionRecord(session)).toEqual({
        sessionID: "ses_a",
        session: kept,
        project: projectRow("prj_a"),
        todos: [todoRow("ses_a", 0), todoRow("ses_a", 1)],
      });
      // The data of an event stays the JSON text opencode wrote.
      expect(reader.events("ses_a")[0]).toEqual(
        eventRow("ses_a", "evt_a", NEW_YEAR_MS + 3, "agent", EVENT),
      );
    });
  });

  it("gives no project for an id that is not a text or not in the table", () => {
    const tables = { ...rows(), project: [] };
    withReader(database("", tables), (reader) => {
      const projects = reader.sessions().map((session) => reader.sessionRecord(session));
      expect(projects.map((record) => record["project"])).toEqual([null, null, null]);
    });
  });

  it("reads a database without the optional tables", () => {
    const extra = "DROP TABLE project; DROP TABLE todo; DROP TABLE session_message;";
    withReader(database(extra), (reader) => {
      const [session] = reader.sessions();
      if (session === undefined) throw new Error("no session");
      expect(reader.sessionRecord(session)).toMatchObject({ project: null, todos: [] });
      expect(reader.events("ses_a")).toEqual([]);
    });
  });

  it("fails on a missing table it needs only when it reads it", () => {
    withReader(database("DROP TABLE part;"), (reader) => {
      expect(reader.sessions()).toHaveLength(3);
      expect(() => reader.parts("msg_a")).toThrow("no such table: part");
    });
  });

  it("decodes texts as the script does", () => {
    const extra = [
      // Invalid UTF-8, a NUL that SELECT * of Node before 24.16 would cut, a BOM.
      "UPDATE session SET title = CAST(X'61FF62' AS TEXT),",
      "slug = CAST(X'610062' AS TEXT), directory = CAST(X'EFBBBF2F77' AS TEXT)",
      "WHERE id = 'ses_a';",
      // {"t":"a<FF>"} as the JSON of a message.
      "UPDATE message SET data = CAST(X'7B2274223A2261FF227D' AS TEXT)",
      "WHERE id = 'msg_a';",
    ].join(" ");
    const tables = rows();
    const lone = messageRow("msg_d", "ses_a", NEW_YEAR_MS + 20, { t: "a\uD800" });
    const message = [...(tables["message"] ?? []), lone];
    const path = database(extra, { ...tables, message });
    withReader(path, (reader) => {
      const session = reader.sessions().find((found) => found.sessionId === "ses_a");
      expect(session?.title).toBe("a\uFFFDb");
      expect(session?.row["slug"]).toBe("a\u0000b");
      expect(session?.directory).toBe("\uFEFF/w");
      const data = [...reader.messages("ses_a")].map((message) => message.data);
      // A lone surrogate escaped in the JSON becomes U+FFFD, as load_object does.
      expect(data.slice(1)).toEqual([{ t: "a\uFFFD" }, userData(), { t: "a\uFFFD" }]);
    });
  });

  it("gives the other SQLite values as Node does", () => {
    const extra = [
      "ALTER TABLE session ADD COLUMN cost REAL;",
      "ALTER TABLE session ADD COLUMN shown TEXT AS (id || '!');",
      "UPDATE session SET cost = 2.0, time_archived = X'0102' WHERE id = 'ses_a';",
    ].join(" ");
    withReader(database(extra), (reader) => {
      const session = reader.sessions().find((found) => found.sessionId === "ses_a");
      // Python gives 2.0 and bytes; opencode writes no BLOB, and JSON has no 2.0 in Node.
      expect(session?.row["cost"]).toBe(2);
      expect(session?.row["time_archived"]).toEqual(new Uint8Array([1, 2]));
      // A generated column comes as SELECT * of the script gives it.
      expect(session?.row["shown"]).toBe("ses_a!");
    });
  });

  it("stops on an integer past 2^53, which Python reads", () => {
    // opencode keeps milliseconds there; Node gives no exact number for it.
    const extra = "UPDATE session SET time_updated = 9007199254740993";
    withReader(database(extra), (reader) => {
      expect(() => reader.sessions()).toThrow(/too large/);
    });
  });

  it("leaves the database, its times and the files next to it as they are", () => {
    // A database in WAL mode, which a reader without immutable=1 gives -wal and -shm.
    const path = database("PRAGMA journal_mode=WAL;");
    const root = dir ?? "";
    const before = snapshot(root);
    expect(Object.keys(before)).toEqual(["opencode.db"]);
    withReader(path, (reader) => {
      for (const session of reader.sessions()) {
        reader.sessionRecord(session);
        reader.events(session.sessionId);
        reader.hasMessages(session.sessionId);
        for (const message of reader.messages(session.sessionId)) {
          reader.parts(message.messageId);
        }
      }
    });
    expect(snapshot(root)).toEqual(before);
  });

  it("refuses a link whose database has a journal with data", () => {
    const alias = linked("x");
    const wal = `${realpathSync(alias)}-wal`;
    const refused = `${wal} is not empty, quit opencode first`;
    expect(() => new OpencodeReader(alias)).toThrow(refused);
  });

  it.each([
    ["no journal", undefined, undefined],
    ["an empty journal", "", undefined],
    ["a journal next to the link only", undefined, "x"],
  ])("reads a link to a database with %s", (_name, journal, aliasJournal) => {
    withReader(linked(journal, aliasJournal), (reader) => {
      expect(reader.sessions()).toHaveLength(3);
      expect(reader.hasMessages("ses_a")).toBe(true);
    });
  });

  it("refuses what is not a database file", () => {
    const root = tempDir();
    const missing = join(root, "missing.db");
    expect(() => new OpencodeReader(missing)).toThrow(
      `opencode database ${missing} is not a file`,
    );
    const notFile = `opencode database ${root} is not a file`;
    expect(() => new OpencodeReader(root)).toThrow(notFile);
    const text = join(root, "notes.txt");
    writeFileSync(text, "not a database");
    expect(() => new OpencodeReader(text)).toThrow("file is not a database");
  });

  it("refuses Node before 22.19 and 23 before 23.10", () => {
    const path = database();
    const refused = ["20.18.0", "22.13.0", "22.18.0", "23.0.0", "23.4.0", "23.9.1"];
    for (const version of refused) {
      expect(() => new OpencodeReader(path, version)).toThrow(
        `--opencode needs Node 22.19+, 23.10+ or 24+, this is ${version}`,
      );
    }
    for (const version of ["22.19.0", "23.10.0", "24.0.0"]) {
      const reader = new OpencodeReader(path, version);
      reader.close();
    }
  });

  it("puts process.emitWarning back", () => {
    const emit: unknown = Reflect.get(process, "emitWarning");
    const path = database();
    new OpencodeReader(path).close();
    expect(() => new OpencodeReader(join(dir ?? "", "missing.db"))).toThrow();
    expect(Reflect.get(process, "emitWarning")).toBe(emit);
  });

  // The test support has loaded node:sqlite already, so the load warns here on purpose.
  it("drops only the SQLite warning while it loads node:sqlite", () => {
    const path = database();
    const emit: unknown = Reflect.get(process, "emitWarning");
    const load: unknown = Reflect.get(process, "getBuiltinModule");
    const seen: unknown[][] = [];
    Reflect.set(process, "emitWarning", (...args: unknown[]) => {
      seen.push(args);
    });
    Reflect.set(process, "getBuiltinModule", (id: string): unknown => {
      process.emitWarning("SQLite is an experimental feature", "ExperimentalWarning");
      process.emitWarning("other", "OtherWarning");
      process.emitWarning("Fetch is an experimental feature", "ExperimentalWarning");
      const result: unknown =
        typeof load === "function" ? Reflect.apply(load, process, [id]) : undefined;
      return result;
    });
    try {
      new OpencodeReader(path).close();
    } finally {
      Reflect.set(process, "emitWarning", emit);
      Reflect.set(process, "getBuiltinModule", load);
    }
    expect(seen).toEqual([
      ["other", "OtherWarning"],
      ["Fetch is an experimental feature", "ExperimentalWarning"],
    ]);
  });

  it("reads a long history with the parts inside the walk of the messages", () => {
    const count = 30000;
    const numbers = `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n
      WHERE i < ${String(count)})`;
    const extra = [
      `${numbers} INSERT INTO message (id, session_id, time_created, time_updated,
        data) SELECT printf('msg_%06d', i), 'ses_long', i, i, '{}' FROM n;`,
      `${numbers} INSERT INTO part (id, message_id, session_id, time_created,
        time_updated, data) SELECT printf('prt_%06d_%d', i, k), printf('msg_%06d', i),
        'ses_long', i, i, '{}' FROM n, (SELECT 1 AS k UNION SELECT 2 UNION SELECT 3);`,
      // The golden schema has no index, which opencode has, and 30000 scans are slow.
      "CREATE INDEX part_message ON part (message_id);",
    ].join(" ");
    withReader(database(extra, {}), (reader) => {
      let messages = 0;
      let parts = 0;
      for (const message of reader.messages("ses_long")) {
        messages += 1;
        parts += reader.parts(message.messageId).length;
      }
      expect([messages, parts]).toEqual([count, count * 3]);
    });
  }, 30000);

  it("reads the messages one by one", () => {
    const reader = new OpencodeReader(database());
    const walk = reader.messages("ses_a");
    expect(walk.next().value).toMatchObject({ messageId: "msg_c" });
    reader.close();
    expect(() => walk.next()).toThrow();
  });

  it("closes the database of a constructor that fails after it opened it", () => {
    const text = join(tempDir(), "notes.txt");
    writeFileSync(text, "not a database");
    if (!existsSync("/proc/self/fd")) return;
    const before = openedAs(text);
    expect(() => new OpencodeReader(text)).toThrow("file is not a database");
    expect(openedAs(text)).toBe(before);
  });

  it("gives the columns in the order of the table", () => {
    const path = database();
    withReader(path, (reader) => {
      const session = reader.sessions().find((found) => found.sessionId === "ses_a");
      const names = columnNames(path, "session");
      expect(Object.keys(session?.row ?? {})).toEqual(names);
      const [message] = [...reader.messages("ses_a")];
      expect(Object.keys(message?.columns ?? {})).toEqual([
        "time_created",
        "time_updated",
        "extra",
      ]);
      const [part] = reader.parts("msg_a");
      const moved = ["id", "message_id", "session_id", "data"];
      const kept = columnNames(path, "part").filter((name) => !moved.includes(name));
      expect(Object.keys(part?.columns ?? {})).toEqual(kept);
    });
  });

  it("reads the database a link leads to through .. after another link", () => {
    const root = realpathSync(tempDir());
    const day = join(root, "snap", "day");
    mkdirSync(join(day, "sub"), { recursive: true });
    writeDatabase(join(day, "opencode.db"), rows());
    const other = { session: [sessionRow("ses_other", NEW_YEAR_MS)] };
    writeDatabase(join(root, "opencode.db"), other);
    symlinkSync(join("snap", "day", "sub"), join(root, "current"));
    const alias = join(root, "alias.db");
    // join() would cut the .. lexically, as the old realpathSync did.
    symlinkSync("current/../opencode.db", alias);
    withReader(alias, (reader) => {
      expect(reader.sessions()).toHaveLength(3);
      expect(reader.hasMessages("ses_a")).toBe(true);
    });
    const wal = join(day, "opencode.db-wal");
    writeFileSync(wal, "x");
    expect(() => new OpencodeReader(alias)).toThrow(
      `${wal} is not empty, quit opencode first`,
    );
  });

  it("names the missing node:sqlite on a Node that should have it", () => {
    const path = database();
    const emit: unknown = Reflect.get(process, "emitWarning");
    const load: unknown = Reflect.get(process, "getBuiltinModule");
    Reflect.set(process, "getBuiltinModule", (): undefined => undefined);
    try {
      expect(() => new OpencodeReader(path, "22.19.0")).toThrow(
        "--opencode needs node:sqlite, which this Node 22.19.0 lacks",
      );
    } finally {
      Reflect.set(process, "getBuiltinModule", load);
    }
    expect(Reflect.get(process, "emitWarning")).toBe(emit);
  });

  it("closes twice without an error", () => {
    const reader = new OpencodeReader(database());
    reader.close();
    expect(() => {
      reader.close();
    }).not.toThrow();
  });

  it("reads nothing once closed", () => {
    const reader = new OpencodeReader(database());
    reader.close();
    expect(() => reader.sessions()).toThrow();
  });
});
