import { randomUUID } from "node:crypto";
import {
  accessSync,
  closeSync,
  constants,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import * as util from "node:util";
import { isNodeErrorWithCode } from "../workspaces/pathSafety.js";
import {
  DIR_SYNC_UNSUPPORTED_CODES,
  SESSION_FILE_TIME_PATTERN,
  UUID_V7_PATTERN,
} from "../sessions/sessionArchiveStore.js";
import { exists, isFile } from "./common.js";
import { ReadError, type Say } from "./converter.js";
import { isOsError, type FileContext, type Reader } from "./fileTimes.js";
import { isObject } from "./json.js";
import { parseIsoMs } from "./time.js";

const CHUNK_BYTES = 64 * 1024;
const LINE_FEED = 0x0a;
// PermissionError of Python.
const PERMISSION_CODES = ["EACCES", "EPERM"];

// getSystemErrorMessage is absent in Node 23.0.0, where a named import fails to load.
function systemMessage(): ((errno: number) => string) | undefined {
  const found: unknown = Reflect.get(util, "getSystemErrorMessage");
  if (typeof found !== "function") return undefined;
  return (errno) => String(Reflect.apply(found, util, [errno]));
}

export const SYSTEM_MESSAGE = systemMessage();

// The libuv text of a system error such as "i/o error", where Python prints "Input/output
// error". Without the function the reason is the code of the error, such as "EIO".
export function reasonOf(
  error: NodeJS.ErrnoException & { errno: number },
  source: ((errno: number) => string) | undefined,
): string {
  return source?.(error.errno) ?? error.code ?? `error ${String(error.errno)}`;
}

// A system error while a session file is read leaves the session as it is.
export function reading<T>(path: string, action: () => T): T {
  try {
    return action();
  } catch (error) {
    if (error instanceof ReadError || !isOsError(error)) throw error;
    throw new ReadError(error.path ?? path, reasonOf(error, SYSTEM_MESSAGE));
  }
}

// A file name as the archive matches it with a record: without its leading dots.
export function fileKey(name: string): string {
  return name.replace(/^\.+/u, "");
}

// The creation time of a session: from its UUIDv7 id, else from the time pi puts in the
// file name, which a date that does not exist does not give.
export function createdMs(sessionId: string, fileName: string): number | undefined {
  if (UUID_V7_PATTERN.test(sessionId)) {
    return Number.parseInt(sessionId.slice(0, 8) + sessionId.slice(9, 13), 16);
  }
  const match = SESSION_FILE_TIME_PATTERN.exec(fileKey(fileName));
  if (match === null) return undefined;
  // The name prefix 2025-10-09T08-53-20-123Z_ is the time 2025-10-09T08:53:20.123Z.
  const stamp = match[0].replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z_$/u, "T$1:$2:$3.$4Z");
  return parseIsoMs(stamp);
}

// json.loads() of bytes skips a UTF-8 BOM, as TextDecoder does. Its detection of UTF-16
// and UTF-32 is an environment difference: no producer writes them.
export function parseJsonLine(raw: Uint8Array): Record<string, unknown> | undefined {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
    const value: unknown = JSON.parse(text);
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

export function readHeader(context: FileContext, path: string): Record<string, unknown> {
  if (!isFile(path)) return {};
  context.times.note(path);
  const line = reading(path, () => firstLine(context.reader, path));
  return parseJsonLine(line) ?? {};
}

export function headerMs(context: FileContext, path: string): number | undefined {
  return parseIsoMs(readHeader(context, path)["timestamp"]);
}

// The bytes up to the first "\n" with it, as readline() of a binary file of Python:
// without a limit, the whole file when it has no line break.
function firstLine(reader: Reader, path: string): Uint8Array {
  const descriptor = reader.open(path);
  try {
    const chunks: Uint8Array[] = [];
    const buffer = new Uint8Array(CHUNK_BYTES);
    for (;;) {
      const count = reader.read(descriptor, buffer);
      const end = buffer.subarray(0, count).indexOf(LINE_FEED);
      if (end >= 0 || count === 0) {
        chunks.push(buffer.slice(0, end >= 0 ? end + 1 : count));
        return Buffer.concat(chunks);
      }
      chunks.push(buffer.slice(0, count));
    }
  } finally {
    reader.close(descriptor);
  }
}

// read_text() and json.loads() of Python: strict UTF-8, a BOM is kept and is a JSON
// error; errors go to the caller. Bad UTF-8 is a TypeError, bad JSON a SyntaxError
// (Python: both ValueError).
export function readJson(path: string): unknown {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const value: unknown = JSON.parse(decoder.decode(readFileSync(path)));
  return value;
}

// Creates path with its missing parents and returns the parents of the created ones,
// whose entries have changed.
export function makeDirs(path: string): string[] {
  const chain = [path];
  for (let parent = dirname(path); parent !== chain.at(-1); parent = dirname(parent)) {
    chain.push(parent);
  }
  const missing = chain.filter((directory) => !exists(directory));
  mkdirSync(path, { recursive: true });
  return missing.map((directory) => dirname(directory));
}

function serializable(_key: string, value: unknown): unknown {
  if (typeof value === "symbol" || typeof value === "function") {
    throw new TypeError(`Object of type ${typeof value} is not JSON serializable`);
  }
  return value ?? null;
}

// A complete file replaces the old one in one step. After a failure the hidden .tmp
// file stays, as in Python, for --repair to remove.
export function writeJson(say: Say, path: string, data: unknown, dryRun: boolean): void {
  if (dryRun) {
    say(`would write ${path}`);
    return;
  }
  const parent = dirname(path);
  const created = makeDirs(parent);
  const id = randomUUID().replaceAll("-", "");
  const temp = join(parent, `.${basename(path)}.${String(process.pid)}.${id}.tmp`);
  // json.dumps(indent=2) of Python apart from the agreed escape of a lone surrogate.
  // undefined is None, written as null; a symbol or function fails before any file.
  const json = JSON.stringify(data, serializable, 2);
  const text = `${json}\n`;
  const descriptor = openSync(temp, "w");
  try {
    writeFileSync(descriptor, text);
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
  renameSync(temp, path);
  for (const directory of [parent, ...created]) fsyncDir(directory);
}

export function fsyncFile(path: string): void {
  let descriptor: number;
  try {
    descriptor = openSync(path, "r+");
  } catch (error) {
    if (!isPermissionError(error)) throw error;
    // POSIX flushes a read-only file through a read-only descriptor as well.
    descriptor = openSync(path, "r");
  }
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

export function fsyncDir(path: string): void {
  let descriptor: number;
  try {
    descriptor = openSync(path, "r");
  } catch (error) {
    // Neither readable nor writable: this command has changed no entries there.
    if (isPermissionError(error) && !isWritable(path)) return;
    throw error;
  }
  try {
    fsyncSync(descriptor);
  } catch (error) {
    // A file system without directory fsync, as syncDir of PI WEB assumes too.
    const code = isOsError(error) ? error.code : undefined;
    if (code === undefined || !DIR_SYNC_UNSUPPORTED_CODES.has(code)) throw error;
  } finally {
    closeSync(descriptor);
  }
}

export function isPermissionError(error: unknown): boolean {
  return PERMISSION_CODES.some((code) => isNodeErrorWithCode(error, code));
}

export function isWritable(path: string): boolean {
  try {
    accessSync(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}
