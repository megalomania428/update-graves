import { realpathSync, statSync } from "node:fs";
import type * as Sqlite from "node:sqlite";
import { pathToFileURL } from "node:url";
import { exists, isFile } from "./common.js";
import { decodeText, loadObject, whole } from "./json.js";
import type { TranscriptSource } from "./opencodeTranscription.js";
import { OpencodeMessage, OpencodeSession } from "./opencodeValues.js";
import type { OpencodePart } from "./toolParts.js";

type Data = Readonly<Record<string, unknown>>;
type Row = Readonly<Record<string, Sqlite.SQLOutputValue>>;

const SHARE_URL = "share_url";
const SQLITE = "node:sqlite";
const EXPERIMENTAL = "ExperimentalWarning";

// The package needs Node 22.19+. Node 23.0-23.3 has no node:sqlite, and 23.4-23.9
// opens no URI, so no immutable database: a plain path would leave -wal and -shm.
function supported(version: string): boolean {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  if (major === 22) return minor >= 19;
  if (major === 23) return minor >= 10;
  return major > 23;
}

function unsupported(version: string): Error {
  return new Error(`--opencode needs Node 22.19+, 23.10+ or 24+, this is ${version}`);
}

function missing(version: string): Error {
  return new Error(`--opencode needs node:sqlite, which this Node ${version} lacks`);
}

// A string id picks the overload that may give undefined.
function builtin(id: string): object | undefined {
  return process.getBuiltinModule(id);
}

function isSqlite(loaded: object | undefined): loaded is typeof Sqlite {
  return loaded !== undefined && "DatabaseSync" in loaded;
}

function warningText(warning: unknown): string {
  return warning instanceof Error ? warning.message : String(warning);
}

// Node 22.19-24.14 warns on loading node:sqlite that it is experimental. The user
// would see it on every import, so only that warning is dropped while it loads.
function loadSqlite(version: string): typeof Sqlite {
  if (!supported(version)) throw unsupported(version);
  const emit: unknown = Reflect.get(process, "emitWarning");
  const filter = (warning: unknown, ...rest: unknown[]): void => {
    if (rest[0] === EXPERIMENTAL && warningText(warning).startsWith("SQLite ")) return;
    if (typeof emit === "function") Reflect.apply(emit, process, [warning, ...rest]);
  };
  Reflect.set(process, "emitWarning", filter);
  try {
    const loaded = builtin(SQLITE);
    if (!isSqlite(loaded)) throw missing(version);
    return loaded;
  } finally {
    Reflect.set(process, "emitWarning", emit);
  }
}

function quoted(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

// The columns of a row but the given ones, in their order.
function otherColumns(row: Data, ...keys: string[]): Data {
  return Object.fromEntries(Object.entries(row).filter(([key]) => !keys.includes(key)));
}

// The value of a column of a row of iterate(): a text comes as its UTF-8 bytes, as
// opencode databases are UTF-8.
function valueOf(row: Row, index: number): unknown {
  const value = row[`v${String(index)}`];
  const text = row[`t${String(index)}`] === "text" && value instanceof Uint8Array;
  return text ? decodeText(value) : value;
}

// Reads an opencode database as the script does without changing it: the file, its
// times and the files next to it stay as opencode left them.
export class OpencodeReader implements TranscriptSource {
  private readonly database: Sqlite.DatabaseSync;
  private readonly tables: ReadonlySet<string>;
  private readonly columns = new Map<string, readonly string[]>();
  // Node 23.10-23.11 finalizes a statement that only a running iterate() refers to, so
  // the statements of the running walks are held here until they end.
  private readonly walking = new Set<Sqlite.StatementSync>();
  private open = true;

  constructor(path: string, version = process.versions.node) {
    const sqlite = loadSqlite(version);
    if (!isFile(path)) throw new Error(`opencode database ${path} is not a file`);
    // The journal lies next to the file a symlink leads to, not next to the link.
    const real = realpathSync.native(path);
    const wal = `${real}-wal`;
    // An immutable database is read without its write-ahead log.
    if (exists(wal) && statSync(wal).size > 0) {
      throw new Error(`${wal} is not empty, quit opencode first`);
    }
    const uri = pathToFileURL(real);
    uri.search = "mode=ro&immutable=1";
    this.database = new sqlite.DatabaseSync(uri.href, { readOnly: true });
    let tables: ReadonlySet<string>;
    try {
      this.database.exec("PRAGMA query_only=ON");
      const sql = "SELECT name FROM sqlite_master WHERE type = 'table'";
      const names = this.database.prepare(sql).all().map((row) => String(row["name"]));
      tables = new Set(names);
    } catch (error) {
      this.database.close();
      throw error;
    }
    this.tables = tables;
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    this.database.close();
  }

  sessions(): OpencodeSession[] {
    const rows = this.rows("session", "ORDER BY time_created, id");
    return rows.map((row) => OpencodeSession.of(row));
  }

  hasMessages(sessionId: string): boolean {
    const sql = "SELECT 1 FROM message WHERE session_id = ? LIMIT 1";
    return this.database.prepare(sql).get(sessionId) !== undefined;
  }

  *messages(sessionId: string): Generator<OpencodeMessage> {
    const tail = "WHERE session_id = ? ORDER BY time_created, id";
    for (const row of this.iterate("message", tail, sessionId)) {
      yield new OpencodeMessage({
        messageId: String(row["id"]),
        created: whole(row["time_created"]),
        data: loadObject(row["data"]),
        columns: otherColumns(row, "id", "session_id", "data"),
      });
    }
  }

  parts(messageId: string): OpencodePart[] {
    const rows = this.rows("part", "WHERE message_id = ? ORDER BY id", messageId);
    return rows.map((row) => ({
      partId: String(row["id"]),
      data: loadObject(row["data"]),
      columns: otherColumns(row, "id", "message_id", "session_id", "data"),
    }));
  }

  events(sessionId: string): Data[] {
    if (!this.tables.has("session_message")) return [];
    const tail = "WHERE session_id = ? ORDER BY time_created, id";
    return this.rows("session_message", tail, sessionId);
  }

  sessionRecord(session: OpencodeSession): Data {
    return {
      sessionID: session.sessionId,
      session: otherColumns(session.row, SHARE_URL),
      project: this.project(session.row["project_id"]),
      todos: this.todos(session.sessionId),
    };
  }

  private project(projectId: unknown): Data | null {
    if (!this.tables.has("project") || typeof projectId !== "string") return null;
    return this.rows("project", "WHERE id = ?", projectId)[0] ?? null;
  }

  private todos(sessionId: string): Data[] {
    if (!this.tables.has("todo")) return [];
    return this.rows("todo", "WHERE session_id = ? ORDER BY position", sessionId);
  }

  private rows(table: string, tail: string, ...values: string[]): Data[] {
    return [...this.iterate(table, tail, ...values)];
  }

  // SELECT * of Node before 24.16 cuts a text at its first NUL, so every column comes
  // with its type and a text as its bytes, which the text_factory of the script decodes.
  private *iterate(table: string, tail: string, ...values: string[]): Generator<Data> {
    const names = this.columnsOf(table);
    const fields = names.flatMap((name, index) => {
      const column = quoted(name);
      const at = String(index);
      const value = `CASE typeof(${column}) WHEN 'text' THEN CAST(${column} AS BLOB)`;
      return [`typeof(${column}) AS t${at}`, `${value} ELSE ${column} END AS v${at}`];
    });
    const sql = `SELECT ${fields.join(", ")} FROM ${quoted(table)} ${tail}`;
    const statement = this.database.prepare(sql);
    this.walking.add(statement);
    try {
      for (const row of statement.iterate(...values)) {
        yield Object.fromEntries(names.map((name, index) => [name, valueOf(row, index)]));
      }
    } finally {
      this.walking.delete(statement);
    }
  }

  private columnsOf(table: string): readonly string[] {
    const known = this.columns.get(table);
    if (known !== undefined) return known;
    const info = this.database.prepare(`PRAGMA table_xinfo(${quoted(table)})`).all();
    // PRAGMA gives no columns for a missing table, where SELECT * of the script fails.
    if (info.length === 0) throw new Error(`no such table: ${table}`);
    // SELECT * gives generated columns, which table_info leaves out, but no hidden
    // columns of a virtual table, which table_xinfo marks with 1.
    const shown = info.filter((column) => column["hidden"] !== 1);
    const names = shown.map((column) => String(column["name"]));
    this.columns.set(table, names);
    return names;
  }
}
