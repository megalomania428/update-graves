import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ArchiveIndex } from "./archiveIndex.js";
import { canonicalCwd, compareCodePoints } from "./common.js";
import { TreeSlot } from "./entries.js";
import type { EnvContext } from "./env.js";
import { removeFile, settle, type MoveContext } from "./fileMoves.js";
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
}

type Status = "imported" | "present" | "skipped" | "conflict";

// import_opencode of Python: the sessions of the database, parents before children,
// then a warning for each cwd PI WEB has no project for.
export function importOpencode(context: ImportContext): void {
  const database = context.options.opencode;
  if (database === undefined) return;
  const placed = new Map<string, number>();
  const reader = new OpencodeReader(database);
  try {
    const sessions = reader.sessions();
    const byId = new Map(sessions.map((session) => [session.sessionId, session]));
    context.scanArchive();
    context.progress.start(sessions.length);
    const run: ImportRun = { reader, byId, origins: new Map() };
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
    case "flat":
      // The update of an imported session comes with step 076. Until then the run stops
      // here, as an exception of Python does: the sessions before it stay imported.
      throw new Error("not implemented yet: opencode update");
  }
}

function importNew(context: ImportContext, run: ImportRun, place: OpencodePlace): Status {
  const { sessionId } = place.session;
  if (!run.reader.hasMessages(sessionId)) {
    context.counts.add("skipped");
    return "skipped";
  }
  const transcription = new Transcription(run.reader, place);
  writeNew(context, place, transcription);
  if (context.options.dryRun) context.say(`would import ${sessionId} -> ${place.target}`);
  else context.archive.add(place.target, { ...transcription.header });
  const entry = place.entry(transcription.messageCount, transcription.name);
  context.summaries.upsert(place.slot.summary, entry);
  nameEntry(context, entry, place.target);
  context.counts.add("imported");
  return "imported";
}

// _write_transcription of Python for a new file: it gets its name only when complete,
// with the time of its latest entry as its mtime. A dry run translates the session all
// the same and writes nothing.
function writeNew(
  context: ImportContext,
  place: OpencodePlace,
  transcription: Transcription,
): void {
  if (context.options.dryRun) {
    transcription.write(() => undefined, context);
    return;
  }
  const { dayDir } = place.slot;
  mkdirSync(dayDir, { recursive: true });
  // A failed write leaves its new day directory empty for the cleanup.
  context.cleanup.add(dayDir);
  const target = place.target;
  const temp = join(dayDir, `.${place.session.fileName}.${randomUUID()}.copying`);
  let created = false;
  try {
    // The mode Python gives a new file, which the finished file keeps; the private
    // mode of a copy would differ from it.
    const output = openSync(temp, "wx");
    created = true;
    try {
      transcription.write((bytes) => {
        writeFileSync(output, bytes);
      }, context);
      // Flushed through the descriptor that wrote, so a deferred write error shows here.
      fsyncSync(output);
    } finally {
      closeSync(output);
    }
    // Ctrl+C after the last message, also during the flush: the finally below removes
    // the file and the target never appears.
    context.checkInterrupt();
    const momentMs = parseIsoMs(transcription.latestStamp);
    settle(context, temp, target, { replaceTarget: false, momentMs });
  } finally {
    // Only a file this call has created: another one with the name is not ours.
    if (created) removeFile(temp, { missingOk: true });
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
