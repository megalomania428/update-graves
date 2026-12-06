import { randomUUID } from "node:crypto";
import {
  closeSync,
  fchmodSync,
  fsyncSync,
  mkdirSync,
  openSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { ArchiveIndex } from "./archiveIndex.js";
import { canonicalCwd, compareCodePoints, exists, INDEX_NAME, textOf } from "./common.js";
import { TreeSlot } from "./entries.js";
import type { EnvContext } from "./env.js";
import { removeFile, sameStream, settle, type MoveContext } from "./fileMoves.js";
import { readJson, writeJson } from "./files.js";
import { isObject, sameJson } from "./json.js";
import { nameEntry, type NamingContext } from "./naming.js";
import {
  ancestorsFirst,
  detectImported,
  opencodeRoot,
  type DetectContext,
} from "./opencodeDetect.js";
import { OpencodeReader } from "./opencodeReader.js";
import { OpencodePlace, Transcription } from "./opencodeTranscription.js";
import type { OpencodeSession } from "./opencodeValues.js";
import { SessionFile } from "./sessionFile.js";
import { parseIsoMs } from "./time.js";

// The state of the Converter the import reads and changes.
export interface ImportContext
  extends DetectContext, MoveContext, EnvContext, NamingContext {
  readonly treeRoot: string;
  readonly archive: ArchiveIndex;
  readonly cleanup: Set<string>;
  scanArchive(): void;
}

// What one --opencode run shares between its sessions. origins holds the file of each
// session in the session dir of pi, which its children refer to.
interface ImportRun {
  readonly reader: OpencodeReader;
  readonly byId: ReadonlyMap<string, OpencodeSession>;
  readonly origins: Map<string, string>;
  // The write of archived-sessions.json, which a test replaces to fail.
  readonly write: typeof writeJson;
}

type Status = "imported" | "present" | "skipped" | "conflict";

// import_opencode of Python: the sessions of the database, parents before children,
// then a warning for each cwd PI WEB has no project for. A test passes write to fail
// the write of the flat index; the dispatch does not.
export function importOpencode(context: ImportContext, write = writeJson): void {
  const database = context.options.opencode;
  if (database === undefined) return;
  const placed = new Map<string, number>();
  const reader = new OpencodeReader(database);
  try {
    const sessions = reader.sessions();
    const byId = new Map(sessions.map((session) => [session.sessionId, session]));
    context.scanArchive();
    context.progress.start(sessions.length);
    const run: ImportRun = { reader, byId, origins: new Map(), write };
    for (const session of ancestorsFirst(sessions, byId)) {
      context.checkInterrupt();
      const cwd = importSession(context, run, session);
      if (cwd !== undefined) placed.set(cwd, (placed.get(cwd) ?? 0) + 1);
      context.progress.step();
    }
  } finally {
    reader.close();
  }
  warnUnregistered(context, placed);
}

// The cwd a session counts for once it is imported or present.
function importSession(
  context: ImportContext,
  run: ImportRun,
  session: OpencodeSession,
): string | undefined {
  const { sessionId } = session;
  // A child session goes into the project of its root session to lie under it.
  const cwd = canonicalCwd(opencodeRoot(session, run.byId).directory);
  if (cwd === "" || cwd === "/") {
    context.problem(`opencode session ${sessionId} has no directory other than /`);
    return undefined;
  }
  const sessionDir = context.defaultSessionDir(cwd);
  const place = new OpencodePlace({
    session,
    cwd,
    slot: TreeSlot.at(context.treeRoot, cwd, session.created),
    original: join(sessionDir, session.fileName),
    // A parent without a file in the archive (skipped, problem) has no origin.
    parentPath: run.origins.get(session.parentId ?? ""),
  });
  const blocked = context.archive.blocked.get(sessionId);
  if (blocked !== undefined) {
    context.problem(
      `session ${sessionId} may be in ${blocked}, which cannot be read, left as is`,
    );
    return undefined;
  }
  // A property, so the status the callback sets is not narrowed to its first value.
  const outcome: { status: Status } = { status: "conflict" };
  context.unreadable(`session ${sessionId}`, () => {
    outcome.status = importPresent(context, run, place);
  });
  if (outcome.status === "imported") run.origins.set(sessionId, place.original);
  const counted = outcome.status === "present" || outcome.status === "imported";
  return counted ? cwd : undefined;
}

// What the archive already holds decides: a conflict is reported by the detection.
function importPresent(
  context: ImportContext,
  run: ImportRun,
  place: OpencodePlace,
): Status {
  const detection = detectImported(context, place);
  switch (detection.kind) {
    case "absent":
      return importNew(context, run, place);
    case "conflict":
      return "conflict";
    case "restored":
      run.origins.set(place.session.sessionId, detection.origin);
      context.counts.add("present");
      return "present";
    case "tree":
      return importUpdate(context, run, place, detection.path);
    case "flat":
      run.origins.set(place.session.sessionId, detection.origin);
      importFlat(context, run, place, detection.path, detection.origin);
      return "present";
  }
}

function importNew(context: ImportContext, run: ImportRun, place: OpencodePlace): Status {
  const { sessionId } = place.session;
  if (!run.reader.hasMessages(sessionId)) {
    context.counts.add("skipped");
    return "skipped";
  }
  const transcription = new Transcription(run.reader, place);
  writeTranscription(context, transcription, place.target, false);
  if (context.options.dryRun) context.say(`would import ${sessionId} -> ${place.target}`);
  else context.archive.add(place.target, { ...transcription.header });
  const entry = place.entry(transcription.messageCount, transcription.name);
  context.summaries.upsert(place.slot.summary, entry);
  nameEntry(context, entry, place.target);
  context.counts.add("imported");
  return "imported";
}

// A session continued in pi and archived again is not overwritten.
function updatable(
  context: ImportContext,
  run: ImportRun,
  stored: SessionFile,
  origin: string,
): boolean {
  if (stored.foreign.size === 0) return true;
  const sessionId = textOf(stored.header["id"]) ?? "";
  const kinds = [...stored.foreign].sort(compareCodePoints).join(", ");
  context.warning(
    `${stored.path} has entries the opencode import does not write (${kinds}), ` +
      "left as is",
  );
  run.origins.set(sessionId, origin);
  context.counts.add("present");
  return false;
}

// _import_update of Python: the file in the tree is rewritten where it lies, its record
// keeps all but the message count and the name.
function importUpdate(
  context: ImportContext,
  run: ImportRun,
  place: OpencodePlace,
  path: string,
): Status {
  const { sessionId } = place.session;
  const record = context.archive.recordOf(sessionId, path);
  const origin = record === undefined ? place.original : record.entry.originalPath;
  const stored = new SessionFile(context, path);
  if (!updatable(context, run, stored, origin)) return "present";
  // A file moved away without its summary gets its record from --repair, which knows
  // the project of the directory it lies in.
  const homeless = record === undefined && path !== place.target;
  if (homeless) context.warning(`${path} has no summary record, run --repair to add one`);
  const transcription = Transcription.updating(run.reader, place, stored);
  const changed = writeTranscription(context, transcription, path, true);
  // Written by a run stopped before its summary record, the file gets one now.
  const entry = record === undefined ? place.entry(0, undefined) : record.entry.copy();
  entry.messageCount = transcription.messageCount;
  entry.name = transcription.name;
  const summary = record === undefined ? place.slot.summary : record.summary;
  const naming = entry.name === undefined && context.options.naming !== undefined;
  if (!homeless && (record === undefined || !entry.equals(record.entry) || naming)) {
    context.summaries.upsert(summary, entry);
  }
  run.origins.set(sessionId, entry.originalPath);
  if (changed) context.say(context.past(`updated ${path}`, `update ${path}`));
  context.counts.add(changed ? "updated" : "present");
  if (!homeless) nameEntry(context, entry, path);
  return "present";
}

// _import_flat of Python: the flat archive is updated in place like the tree, its
// sessions are never named.
function importFlat(
  context: ImportContext,
  run: ImportRun,
  place: OpencodePlace,
  flat: string,
  origin: string,
): void {
  const stored = new SessionFile(context, flat);
  if (!updatable(context, run, stored, origin)) return;
  const transcription = Transcription.updating(run.reader, place, stored);
  if (writeTranscription(context, transcription, flat, true)) {
    context.say(context.past(`updated ${flat}`, `update ${flat}`));
    context.counts.add("updated");
  } else {
    context.counts.add("present");
  }
  // Also for an unchanged file: a run may have stopped before the index got its record.
  // Unlike the detection, an index that cannot be read stops the run, as in Python.
  const indexPath = join(context.options.dataDir, INDEX_NAME);
  const data = exists(indexPath) ? readJson(indexPath) : undefined;
  const sessions = isObject(data) ? data["sessions"] : undefined;
  const { sessionId } = place.session;
  const records = Array.isArray(sessions)
    ? sessions.filter(
        (record: unknown): record is Record<string, unknown> =>
          isObject(record) && record["sessionId"] === sessionId,
      )
    : [];
  let stale = false;
  for (const record of records) {
    const before = { ...record };
    record["messageCount"] = transcription.messageCount;
    // The name goes to the end of the record, as pop() and a new key of Python put it.
    Reflect.deleteProperty(record, "name");
    if (transcription.name !== undefined) record["name"] = transcription.name;
    // Equal as JSON: a count of true, which no writer gives, is stale here where
    // Python takes it for 1.
    stale = stale || !sameJson(record, before);
  }
  if (!stale) return;
  run.write(context.say, indexPath, data, context.options.dryRun);
  const name = basename(flat);
  context.say(
    context.past(
      `updated the record of ${name} in ${INDEX_NAME}`,
      `update the record of ${name} in ${INDEX_NAME}`,
    ),
  );
}

// _write_transcription of Python: a file gets its name only when complete, with the time
// of its latest entry as its mtime; a file to replace changes only when its contents
// differ. Returns whether the target changed or, in a dry run, would change.
function writeTranscription(
  context: ImportContext,
  transcription: Transcription,
  target: string,
  replaceTarget: boolean,
): boolean {
  if (context.options.dryRun) {
    if (replaceTarget) return wouldChange(context, transcription, target);
    transcription.write(() => undefined, context);
    return true;
  }
  const directory = dirname(target);
  mkdirSync(directory, { recursive: true });
  // A failed write leaves its new day directory empty for the cleanup.
  context.cleanup.add(directory);
  const temp = join(directory, `.${basename(target)}.${randomUUID()}.copying`);
  let created = false;
  try {
    // A new file gets the mode Python gives it, by the umask, and keeps it. The copy of a
    // file to replace holds the whole session while the old file may be private, so it
    // is created with 0600 at once: no other user can open it, whatever the umask. The
    // fchmod below sets exactly 0600 when the umask clears owner bits of the open mode.
    const output = replaceTarget
      ? openSync(temp, "wx", 0o600)
      : openSync(temp, "wx");
    created = true;
    try {
      if (replaceTarget) fchmodSync(output, 0o600);
      transcription.write((bytes) => {
        writeFileSync(output, bytes);
      }, context);
      // Flushed through the descriptor that wrote, so a deferred write error shows here.
      fsyncSync(output);
    } finally {
      closeSync(output);
    }
    // Ctrl+C after the last message, also during the flush: the finally below removes
    // the file and the target stays as it was.
    context.checkInterrupt();
    const momentMs = parseIsoMs(transcription.latestStamp);
    return settle(context, temp, target, { replaceTarget, momentMs });
  } finally {
    // Only a file this call has created: another one with the name is not ours.
    if (created) removeFile(temp, { missingOk: true });
  }
}

// TemporaryFile of Python: a file without a name in the temporary directory that only
// its descriptor reaches, so a dry run leaves nothing behind.
function wouldChange(
  context: ImportContext,
  transcription: Transcription,
  target: string,
): boolean {
  const path = join(tmpdir(), `.pi-web-archive-${randomUUID()}`);
  const descriptor = openSync(path, "wx+", 0o600);
  try {
    removeFile(path);
    transcription.write((bytes) => {
      writeFileSync(descriptor, bytes);
    }, context);
    return !sameStream(context, descriptor, target);
  } finally {
    closeSync(descriptor);
  }
}

// PI WEB shows archived sessions only in the project of their cwd. sorted() of Python
// orders the cwds by code points.
function warnUnregistered(
  context: ImportContext,
  placed: ReadonlyMap<string, number>,
): void {
  const projects = context.registeredProjects();
  const cwds = [...placed.keys()].sort(compareCodePoints);
  for (const cwd of cwds) {
    if (projects.has(cwd)) continue;
    const count = String(placed.get(cwd) ?? 0);
    context.warning(
      `${cwd} is not a pi-web project, add it to see its ${count} archived sessions`,
    );
  }
}
