import { OriginMap, Placement } from "./archiveIndex.js";
import { compareCodePoints } from "./common.js";
import { dropIdentical, repairedEntry, type RepairEntryContext } from "./repairEntry.js";
import {
  moment,
  singleFile,
  slot,
  type RepairPlacementContext,
} from "./repairPlacement.js";

// What --repair needs from the run to plan where the archived session files go.
export interface RepairPlanContext extends RepairPlacementContext, RepairEntryContext {}

// The placements of the archived sessions by id in the code point order of sorted() in
// Python. Planning a session may already remove its identical copies and leftovers.
export function placements(
  context: RepairPlanContext,
  cwds: ReadonlyMap<string, string>,
): Placement[] {
  const { archive } = context;
  const planned: Placement[] = [];
  const sessions = [...archive.files].sort(([first], [second]) =>
    compareCodePoints(first, second),
  );
  for (const [sessionId, paths] of sessions) {
    // Ctrl+C stops before the next session, also with --dry-run; a later --repair
    // plans the sessions left.
    context.checkInterrupt();
    context.unreadable(`session ${sessionId}`, () => {
      const found = placement(context, sessionId, paths, cwds);
      if (found !== undefined) planned.push(found);
    });
  }
  for (const path of archive.unreadable) {
    if (cwds.has(archive.projectOf(path))) {
      context.problem(`${path} has no session header with an id`);
    }
  }
  return planned;
}

// A session of a project without a cwd is left without a word: projectCwds has
// reported the project.
function placement(
  context: RepairPlanContext,
  sessionId: string,
  paths: readonly string[],
  cwds: ReadonlyMap<string, string>,
): Placement | undefined {
  const { archive } = context;
  const path = singleFile(context, sessionId, paths, cwds);
  if (path === undefined) return undefined;
  const cwd = cwds.get(archive.projectOf(path));
  if (cwd === undefined) return undefined;
  const records = archive.records.get(sessionId) ?? [];
  const record = archive.recordOf(sessionId, path);
  // A file without a date is left as it is, even next to an identical original.
  const dated = moment(context, sessionId, path) !== undefined;
  if (dated && record !== undefined && dropIdentical(context, records, record, path)) {
    return undefined;
  }
  const found = slot(context, sessionId, path, cwd);
  if (found === undefined) return undefined;
  const entry = repairedEntry(context, record, path, cwd);
  if (entry === undefined) return undefined;
  const header = archive.headers.get(path);
  // The scan gives each file of the index a header, where Python fails with a KeyError.
  if (header === undefined) throw new Error(`${path} has no header in the index`);
  return new Placement({ path, cwd, slot: found, entry, records, header });
}

// The original paths the records have after --repair, among which the parents of the
// children are looked up. It reads memory only, so Ctrl+C is not checked.
export function plannedOrigins(
  context: RepairPlanContext,
  planned: readonly Placement[],
): OriginMap {
  const { archive } = context;
  const origins = new OriginMap();
  const placed = new Set(planned.map((placement) => placement.entry.sessionId));
  for (const placement of planned) {
    const { originalPath } = placement.entry;
    origins.add(originalPath);
    for (const record of placement.records) {
      if (record.entry.originalPath !== originalPath) {
        origins.moved.set(record.entry.originalPath, originalPath);
      }
    }
  }
  // A record without a file anywhere in the tree is no parent: it is about to go.
  for (const { entry } of archive.allRecords()) {
    if (!placed.has(entry.sessionId) && archive.files.has(entry.sessionId)) {
      origins.add(entry.originalPath);
    }
  }
  return origins;
}
