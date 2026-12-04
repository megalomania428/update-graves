import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { NEW_YEAR_MS } from "./opencodeRows.testSupport.js";

type Data = Readonly<Record<string, unknown>>;
// The rows of a database by table, in the order they are written.
export type Tables = Readonly<Record<string, readonly Data[]>>;

// The tables of the golden cases, which step 070 copies next to the tests.
const SCHEMA = readFileSync(new URL("./fixtures/schema.sql", import.meta.url), "utf8");

function quoted(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function sqlValue(value: unknown): SQLInputValue {
  if (value === null || typeof value === "string" || typeof value === "number") {
    return value;
  }
  if (typeof value === "bigint" || value instanceof Uint8Array) return value;
  throw new TypeError(`no SQLite value for ${typeof value}`);
}

// A message row as OpencodeDb.message of the Python tests writes it.
export function messageRow(
  messageId: string,
  sessionId: string,
  created: number,
  data: Data,
): Data {
  return {
    id: messageId,
    session_id: sessionId,
    time_created: created,
    time_updated: created,
    data: JSON.stringify(data),
  };
}

// A part row as OpencodeDb.part of the Python tests writes it.
export function partRow(
  partId: string,
  messageId: string,
  sessionId: string,
  data: Data,
): Data {
  return {
    id: partId,
    message_id: messageId,
    session_id: sessionId,
    time_created: NEW_YEAR_MS,
    time_updated: NEW_YEAR_MS,
    data: JSON.stringify(data),
  };
}

// A column the schema lacks, as the newer ones of opencode, joins its table first.
function insert(database: DatabaseSync, table: string, row: Data): void {
  const info = database.prepare(`PRAGMA table_info(${quoted(table)})`).all();
  const known = new Set(info.map((column) => column["name"]));
  const names = Object.keys(row);
  for (const name of names.filter((column) => !known.has(column))) {
    database.exec(`ALTER TABLE ${quoted(table)} ADD COLUMN ${quoted(name)}`);
  }
  const columns = names.map((name) => quoted(name)).join(", ");
  const marks = names.map(() => "?").join(", ");
  const sql = `INSERT INTO ${quoted(table)} (${columns}) VALUES (${marks})`;
  database.prepare(sql).run(...Object.values(row).map((value) => sqlValue(value)));
}

// Writes a database of the golden schema with the rows, then runs the extra SQL, such
// as PRAGMA journal_mode=WAL or texts with bytes that no JavaScript string holds.
export function writeDatabase(path: string, tables: Tables, extra = ""): void {
  const database = new DatabaseSync(path);
  try {
    database.exec(SCHEMA);
    for (const [table, rows] of Object.entries(tables)) {
      for (const row of rows) insert(database, table, row);
    }
    database.exec(extra);
  } finally {
    database.close();
  }
}
