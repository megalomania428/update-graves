import { randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { isNodeErrorWithCode } from "../workspaces/pathSafety.js";
import { LINK_FALLBACK_CODES } from "../sessions/sessionArchiveStore.js";
import { exists, isFile, NS_PER_MS } from "./common.js";
import { fsyncDir, fsyncFile, reading } from "./files.js";
import { isOsError, setTimes, type FileContext, type Times } from "./fileTimes.js";
import { withoutSurrogates } from "./json.js";

// The chunks of filecmp, shutil.copyfileobj() and the stream comparisons of Python.
const COMPARE_BYTES = 8 * 1024;
const COPY_BYTES = 64 * 1024;
const STREAM_BYTES = 1 << 20;
const LINE_FEED = 0x0a;
const NEW_LINE = Uint8Array.of(LINE_FEED);
// S_IMODE() of Python, which copystat() sets: set-id and sticky bits included.
const MODE_BITS = 0o7777;
// The mode of a copy while its data is written: the mode of the source comes after.
const PRIVATE_MODE = 0o600;

// The hard links of a run, which tests replace to fail as a file system without them
// does.
export interface Linker {
  link(existing: string, path: string): void;
}

export interface MoveContext extends FileContext {
  readonly linker: Linker;
}

// read(count) of a binary file of Python: fewer bytes only at the end.
type Read = (count: number) => Uint8Array;
type Fill = (read: Read, put: (bytes: Uint8Array) => void) => void;

export function sameContents(
  context: FileContext,
  first: string,
  second: string,
): boolean {
  context.times.note(first);
  context.times.note(second);
  return reading(first, () => sameFiles(context, first, second));
}

// samefile() or filecmp.cmp(shallow=False) of Python without its cache, which a rewrite
// with the same size and mtime leaves stale. ino is a bigint: a number loses inodes
// above 2^53.
function sameFiles(context: FileContext, first: string, second: string): boolean {
  const one = statSync(first, { bigint: true });
  const two = statSync(second, { bigint: true });
  if (one.dev === two.dev && one.ino === two.ino) return true;
  if (!one.isFile() || !two.isFile() || one.size !== two.size) return false;
  return opened(context, first, (readFirst) =>
    opened(context, second, (readSecond) => {
      for (;;) {
        const chunk = readFirst(COMPARE_BYTES);
        if (!equal(chunk, readSecond(COMPARE_BYTES))) return false;
        if (chunk.length === 0) return true;
      }
    }),
  );
}

// Whether the file written from its start behind descriptor holds exactly the contents
// of path; its size is where the stream of Python stands.
export function sameStream(
  context: FileContext,
  descriptor: number,
  path: string,
): boolean {
  return reading(path, () => {
    if (!isFile(path) || fstatSync(descriptor).size !== statSync(path).size) return false;
    context.times.note(path);
    let position = 0;
    const readStream = fullRead((buffer) => {
      const count = readSync(descriptor, buffer, 0, buffer.length, position);
      position += count;
      return count;
    });
    return opened(context, path, (read) => {
      for (;;) {
        const chunk = readStream(STREAM_BYTES);
        if (!equal(chunk, read(chunk.length))) return false;
        if (chunk.length === 0) return true;
      }
    });
  });
}

export function isPrefix(context: FileContext, shorter: string, longer: string): boolean {
  return reading(shorter, () => {
    let size = statSync(shorter).size;
    if (size >= statSync(longer).size) return false;
    context.times.note(shorter);
    context.times.note(longer);
    return opened(context, shorter, (readShorter) =>
      opened(context, longer, (readLonger) => {
        while (size > 0) {
          const chunk = readShorter(Math.min(size, STREAM_BYTES));
          if (chunk.length === 0 || !equal(chunk, readLonger(chunk.length))) return false;
          size -= chunk.length;
        }
        return true;
      }),
    );
  });
}

// The first line goes, the header line takes its place, the rest stays. A lone
// surrogate becomes U+FFFD, as in Python: the line goes to the providers, whose requests
// it breaks.
export function replaceHeader(
  context: FileContext,
  path: string,
  header: Record<string, unknown>,
): void {
  const line = Buffer.from(`${JSON.stringify(withoutSurrogates(header))}\n`);
  replaceContents(context, path, (read, put) => {
    let chunk = read(COPY_BYTES);
    let end = chunk.indexOf(LINE_FEED);
    while (end < 0 && chunk.length > 0) {
      chunk = read(COPY_BYTES);
      end = chunk.indexOf(LINE_FEED);
    }
    put(line);
    put(chunk.subarray(end + 1));
    copyAll(read, put);
  });
}

// line comes without its "\n"; a last line without one gets it first.
export function appendLine(context: FileContext, path: string, line: Uint8Array): void {
  replaceContents(context, path, (read, put) => {
    let last: number | undefined;
    for (let chunk = read(COPY_BYTES); chunk.length > 0; chunk = read(COPY_BYTES)) {
      put(chunk);
      last = chunk.at(-1);
    }
    if (last !== undefined && last !== LINE_FEED) put(NEW_LINE);
    put(line);
    put(NEW_LINE);
  });
}

// A new file gets the target name only when complete; an existing one is replaced only
// when its contents differ. Returns whether the target changed. The mtime comes with the
// contents. temp stays for the caller.
export function settle(
  context: MoveContext,
  temp: string,
  target: string,
  { replaceTarget, momentMs }: { replaceTarget: boolean; momentMs?: number | undefined },
): boolean {
  if (!replaceTarget) {
    if (momentMs !== undefined) context.times.setMtime(temp, momentMs);
    // The times are set before the flush and the flush before the name appears.
    fsyncFile(temp);
    linkExclusive(context, temp, target);
    makeDurable(target);
    return true;
  }
  if (sameContents(context, temp, target)) return false;
  // The run has read the target: its access time is the one from before the first read.
  const [atimeNs, mtimeNs] = context.times.original(target);
  chmodSync(temp, statSync(target).mode & MODE_BITS);
  const mtime = momentMs === undefined ? mtimeNs : BigInt(momentMs) * NS_PER_MS;
  const times = setTimes(temp, [atimeNs, mtime]);
  // The mode and times are set before the flush, so a power loss keeps them.
  fsyncFile(temp);
  renameSync(temp, target);
  context.times.remember(target, times);
  fsyncDir(dirname(target));
  return true;
}

export function moveFile(context: MoveContext, source: string, target: string): void {
  if (exists(target)) throw new Error(`target already exists: ${target}`);
  mkdirSync(dirname(target), { recursive: true });
  let copied: Times | undefined;
  try {
    context.linker.link(source, target);
  } catch (error) {
    if (!isLinkFallback(error)) throw error;
    // copy_exclusive() of Python: the copy gets its name only when complete.
    copied = writeCopy(context, source, target, copyAll, (temp) => {
      linkExclusive(context, temp, target);
    });
  }
  context.times.move(source, target);
  // A copy has the times Node has set, within 1 µs of the noted ones.
  if (copied !== undefined) context.times.remember(target, copied);
  // Every directory on the path: a summary may have created some of them just before.
  makeDurable(target);
  removeFile(source);
}

// An interrupted operation may have left both copies unflushed: the kept one and every
// directory on its path must survive a power loss before the other one goes.
export function dropDuplicate(keep: string, drop: string): void {
  makeDurable(keep);
  removeFile(drop);
}

// The read-only handling of Windows is not ported: PI WEB runs on Linux and macOS.
export function removeFile(path: string, { missingOk = false } = {}): void {
  try {
    unlinkSync(path);
  } catch (error) {
    if (missingOk && isNodeErrorWithCode(error, "ENOENT")) return;
    throw error;
  }
}

// A complete hidden copy with the new contents replaces the file in one step and keeps
// its mode, access and modification times; a stop leaves a .copying file.
function replaceContents(context: FileContext, path: string, fill: Fill): void {
  const times = writeCopy(context, path, path, fill, (temp) => {
    renameSync(temp, path);
  });
  // Node sets times within 1 µs: the times read back are the ones to give back.
  context.times.remember(path, times);
  fsyncDir(dirname(path));
}

// Writes a hidden copy next to target with the mode of source and the times from before
// the first read, flushes it and lets publish name it. Only a copy this call has created
// is removed. Returns the times the copy got.
function writeCopy(
  context: FileContext,
  source: string,
  target: string,
  fill: Fill,
  publish: (temp: string) => void,
): Times {
  const times = context.times.original(source);
  const temp = join(dirname(target), `.${basename(target)}.${randomUUID()}.copying`);
  let created = false;
  try {
    const input = context.reader.open(source);
    let copied: Times;
    try {
      const output = openSync(temp, "wx", PRIVATE_MODE);
      created = true;
      try {
        fill(fullRead((buffer) => context.reader.read(input, buffer)), (bytes) => {
          // Ctrl+C between chunks: the finally below removes the copy.
          context.checkInterrupt();
          writeFileSync(output, bytes);
        });
        // ACLs, xattrs and chflags flags, which copystat() of Python carries, Node
        // does not: an environment difference.
        chmodSync(temp, statSync(source).mode & MODE_BITS);
        copied = setTimes(temp, times);
        // Flushed through the descriptor that wrote, so a deferred write error shows
        // here; the mode and times are set before, so a power loss keeps them.
        fsyncSync(output);
      } finally {
        closeSync(output);
      }
    } finally {
      context.reader.close(input);
    }
    // Ctrl+C up to here, also during the flush: the finally below removes the copy, and
    // the source and the target stay as they are.
    context.checkInterrupt();
    publish(temp);
    return copied;
  } finally {
    if (created) removeFile(temp, { missingOk: true });
  }
}

// A complete hidden file gets the target name, an existing target is never replaced.
function linkExclusive(context: MoveContext, temp: string, target: string): void {
  try {
    context.linker.link(temp, target);
  } catch (error) {
    if (!isLinkFallback(error)) throw error;
    // Without hard links nothing else creates the target while PI WEB is stopped.
    if (exists(target)) {
      throw new Error(`target already exists: ${target}`, { cause: error });
    }
    renameSync(temp, target);
  }
}

function isLinkFallback(error: unknown): boolean {
  return isOsError(error) && LINK_FALLBACK_CODES.has(error.code ?? "");
}

// The file and its new name must survive a power loss before an old name goes; a hard
// link shares the inode, so its contents are flushed too.
function makeDurable(target: string): void {
  fsyncFile(target);
  for (const directory of parentsOf(target)) fsyncDir(directory);
}

// Path.parents of Python: every directory up to the root, or up to "." for a relative
// path.
function parentsOf(path: string): string[] {
  const parents: string[] = [];
  for (let parent = dirname(path); parent !== parents.at(-1); parent = dirname(parent)) {
    parents.push(parent);
  }
  return parents;
}

function opened<T>(context: FileContext, path: string, action: (read: Read) => T): T {
  const { reader } = context;
  const descriptor = reader.open(path);
  try {
    return action(fullRead((buffer) => reader.read(descriptor, buffer)));
  } finally {
    reader.close(descriptor);
  }
}

function fullRead(readInto: (buffer: Uint8Array) => number): Read {
  return (count) => {
    const buffer = new Uint8Array(count);
    let filled = 0;
    while (filled < count) {
      const got = readInto(buffer.subarray(filled));
      if (got === 0) break;
      filled += got;
    }
    return buffer.subarray(0, filled);
  };
}

function copyAll(read: Read, put: (bytes: Uint8Array) => void): void {
  for (let chunk = read(COPY_BYTES); chunk.length > 0; chunk = read(COPY_BYTES)) {
    put(chunk);
  }
}

function equal(first: Uint8Array, second: Uint8Array): boolean {
  return Buffer.compare(first, second) === 0;
}
