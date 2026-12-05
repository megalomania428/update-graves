import { join } from "node:path";
import { exists, FLAT_DIR_NAME, INDEX_NAME, textOf } from "./common.js";
import { readHeader } from "./files.js";
import { isOsError, type FileContext } from "./fileTimes.js";
import type { OpencodePlace } from "./opencodeTranscription.js";
import type { OpencodeSession } from "./opencodeValues.js";
import { readIndex, recordFileName, type Summaries } from "./summaries.js";

type Sessions = ReadonlyMap<string, OpencodeSession>;

// What the detection reads of a run. files is the index of the archive tree by session
// id that the scan of step 040 fills; its ArchiveIndex fits here once the lanes merge.
export interface DetectContext extends FileContext {
  readonly summaries: Summaries;
  readonly archive: { readonly files: ReadonlyMap<string, readonly string[]> };
}

// What the archive holds of an opencode session before its import. absent: nothing, a
// new file is written; conflict: reported and left as is; tree: its file in the tree;
// restored: its file in the session dir of pi; flat: its file in archived-sessions/.
// The origin is the file the children of the session refer to.
export type Detection =
  | { readonly kind: "absent" }
  | { readonly kind: "conflict" }
  | { readonly kind: "tree"; readonly path: string }
  | { readonly kind: "restored"; readonly origin: string }
  | { readonly kind: "flat"; readonly path: string; readonly origin: string };

function parentOf(session: OpencodeSession, byId: Sessions): OpencodeSession | undefined {
  return byId.get(session.parentId ?? "");
}

// A child session goes into the project of its root session to lie under it. In a cycle
// of parents the root is the last session before one met again, as in Python.
export function opencodeRoot(session: OpencodeSession, byId: Sessions): OpencodeSession {
  let root = session;
  const seen = new Set([root.sessionId]);
  let parent = parentOf(root, byId);
  while (parent !== undefined && !seen.has(parent.sessionId)) {
    root = parent;
    seen.add(root.sessionId);
    parent = parentOf(root, byId);
  }
  return root;
}

// A child refers to the file of its parent, so the parent is handled first.
export function ancestorsFirst(
  sessions: readonly OpencodeSession[],
  byId: Sessions,
): OpencodeSession[] {
  const ordered: OpencodeSession[] = [];
  const done = new Set<string>();
  for (const session of sessions) {
    const chain: OpencodeSession[] = [];
    let current: OpencodeSession | undefined = session;
    while (current !== undefined && !done.has(current.sessionId)) {
      done.add(current.sessionId);
      chain.push(current);
      current = parentOf(current, byId);
    }
    ordered.push(...chain.reverse());
  }
  return ordered;
}

// _import_present of Python without the update of a tree or flat file, the origins of
// the run and the present count, which are left to the caller. A ReadError of a header
// goes to the caller too, whose unreadable() reports the session.
export function detectImported(context: DetectContext, place: OpencodePlace): Detection {
  const { sessionId } = place.session;
  // The archive tree decides first, wherever --repair has put the file.
  const found = context.archive.files.get(sessionId) ?? [];
  if (found.length > 1) {
    const listed = found.join(", ");
    context.problem(`session ${sessionId} has several files: ${listed}, left as is`);
    return { kind: "conflict" };
  }
  const [path] = found;
  if (path !== undefined) return { kind: "tree", path };
  const { target } = place;
  if (exists(target)) {
    context.problem(`${target} exists but is not a file of session ${sessionId}`);
    return { kind: "conflict" };
  }
  // Restored into pi or moved back into the flat archive by --reverse. The flat file is
  // looked for before the restored one, as in Python: its unreadable header stops both.
  const flat = flatFile(context, sessionId, place.session.fileName);
  const recorded = recordedOrigin(context, place);
  if (recorded !== undefined) return { kind: "restored", origin: recorded };
  if (readHeader(context, place.original)["id"] === sessionId) {
    return { kind: "restored", origin: place.original };
  }
  if (readHeader(context, flat)["id"] === sessionId) {
    return { kind: "flat", path: flat, origin: flatOrigin(context, sessionId, flat) };
  }
  // A record without its file is replaced along with the file.
  return { kind: "absent" };
}

// A session restored under another session directory stays where its record says.
function recordedOrigin(
  context: DetectContext,
  place: OpencodePlace,
): string | undefined {
  const { sessionId } = place.session;
  for (const item of context.summaries.entries(place.slot.summary)) {
    if (item.sessionId !== sessionId || item.cwd !== place.cwd) continue;
    if (readHeader(context, item.originalPath)["id"] === sessionId) {
      return item.originalPath;
    }
  }
  return undefined;
}

// The record of archived-sessions.json names the file, also a renamed one.
function flatFile(context: DetectContext, sessionId: string, fileName: string): string {
  const flatDir = join(context.options.dataDir, FLAT_DIR_NAME);
  for (const record of indexRecords(context) ?? []) {
    const recorded = recordFileName(record);
    if (record["sessionId"] !== sessionId || recorded === "") continue;
    const path = join(flatDir, recorded);
    if (readHeader(context, path)["id"] === sessionId) return path;
  }
  return join(flatDir, fileName);
}

// The record of archived-sessions.json knows where the session came from. The first
// record of the session wins, also when another one has named the file.
function flatOrigin(context: DetectContext, sessionId: string, flat: string): string {
  const records = indexRecords(context);
  if (records === undefined) return flat;
  for (const record of records) {
    const original = textOf(record["originalPath"]);
    if (record["sessionId"] === sessionId && original !== undefined && original !== "") {
      return original;
    }
  }
  return flat;
}

// An index that cannot be read or has another form has no records, as Python catches
// OSError, TypeError and ValueError there; bad UTF-8 is a TypeError and bad JSON a
// SyntaxError of readJson. Read again on each call: an update may rewrite the index.
function indexRecords(context: DetectContext): Record<string, unknown>[] | undefined {
  try {
    return readIndex(join(context.options.dataDir, INDEX_NAME));
  } catch (error) {
    if (isOsError(error) || error instanceof TypeError || error instanceof SyntaxError) {
      return undefined;
    }
    throw error;
  }
}
