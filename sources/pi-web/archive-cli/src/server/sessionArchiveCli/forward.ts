import { basename, join } from "node:path";
import { canonicalCwd, exists, PLACED, textOf } from "./common.js";
import { ArchiveEntry, findProjectFile, TreeSlot } from "./entries.js";
import type { EnvContext } from "./env.js";
import { createdMs, headerMs } from "./files.js";
import { nameEntry, type NamingContext } from "./naming.js";
import { pythonStrip } from "./options.js";
import { place, type PlaceContext } from "./place.js";
import { SessionFile } from "./sessionFile.js";
import { recordCount, recordFileName, type Summaries } from "./summaries.js";
import { mtimeIso } from "./time.js";

// The state of the Converter the default mode reads beyond a placement.
export interface ForwardContext extends PlaceContext, EnvContext, NamingContext {
  readonly treeRoot: string;
  readonly summaries: Summaries;
}

// The record of summary.json for a session file the old index does not name. join folds
// the ".." parts Path keeps, which no producer writes.
export function entryFromFile(
  context: ForwardContext,
  path: string,
  sessionDirs: ReadonlyMap<string, string>,
): ArchiveEntry | undefined {
  const session = new SessionFile(context, path);
  const sessionId = textOf(session.header["id"]);
  const cwd = canonicalCwd(textOf(session.header["cwd"]) ?? "");
  if (sessionId === undefined || cwd === "" || cwd === "/") {
    context.problem(`${path} has no session header with an id and a cwd other than /`);
    return undefined;
  }
  // Python computes the default for a known cwd as well; the Converter caches it.
  const fallback = context.defaultSessionDir(cwd);
  const directory = sessionDirs.get(cwd) ?? fallback;
  return new ArchiveEntry({
    sessionId,
    cwd,
    archivedAt: mtimeIso(path),
    originalPath: join(directory, basename(path)),
    messageCount: session.messageCount,
    name: session.name,
    parentSessionPath: textOf(session.header["parentSession"]),
  });
}

// A record of the old flat index: its file goes to the day of the session in the tree and
// the record to the summary of that month. False keeps the record in the index.
export function forwardRecord(
  context: ForwardContext,
  record: Record<string, unknown>,
  flatDir: string,
): boolean {
  const sessionId = textOf(record["sessionId"]);
  const cwd = canonicalCwd(textOf(record["cwd"]) ?? "");
  const original = textOf(record["originalPath"]);
  const fileName = recordFileName(record);
  if (
    sessionId === undefined ||
    original === undefined ||
    fileName === "" ||
    cwd === "" ||
    cwd === "/"
  ) {
    context.problem(`index record ${shown(record["sessionId"])} is incomplete or of /`);
    return false;
  }
  const source = join(flatDir, fileName);
  const moment = recordMoment(context, source, sessionId, cwd, fileName);
  if (moment === undefined) {
    context.problem(`cannot date session ${sessionId}`);
    return false;
  }
  const slot = TreeSlot.at(context.treeRoot, cwd, moment);
  const target = join(slot.dayDir, fileName);
  if (!PLACED.has(place(context, source, target, sessionId))) return false;
  // Under --dry-run the file has not moved.
  const readable = exists(target) ? target : source;
  const name = pythonStrip(textOf(record["name"]) ?? "");
  const archivedAt = textOf(record["archivedAt"]);
  const entry = new ArchiveEntry({
    sessionId,
    cwd,
    archivedAt:
      archivedAt === undefined || archivedAt === "" ? mtimeIso(readable) : archivedAt,
    originalPath: original,
    messageCount: recordCount(context, record, readable),
    name: name === "" ? undefined : name,
    parentSessionPath: textOf(record["parentSessionPath"]),
  });
  context.summaries.upsert(slot.summary, entry);
  nameEntry(context, entry, readable);
  return true;
}

// The time of the session: of its id or file name, else of the header of its file.
function recordMoment(
  context: ForwardContext,
  source: string,
  sessionId: string,
  cwd: string,
  fileName: string,
): number | undefined {
  const moment = createdMs(sessionId, fileName) ?? headerMs(context, source);
  if (moment !== undefined || exists(source)) return moment;
  // An interrupted run may have moved the file already: its header dates it.
  const placed = findProjectFile(context, context.treeRoot, cwd, sessionId, fileName);
  return placed === undefined ? undefined : headerMs(context, placed);
}

// !r of Python as JSON: a string in double quotes where Python puts single ones, a
// missing value as None. The message is a text golden does not compare.
function shown(value: unknown): string {
  return value === undefined ? "None" : JSON.stringify(value);
}
