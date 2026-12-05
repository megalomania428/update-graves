import { join } from "node:path";
import { copyLeftovers, monthsOf } from "./archiveDirs.js";
import { FLAT_DIR_NAME } from "./common.js";
import {
  dropLostRecords,
  fixMtime,
  repairFile,
  type RepairFilesContext,
} from "./repairFiles.js";
import { projectCwds } from "./repairPlacement.js";
import { placements, plannedOrigins } from "./repairPlan.js";

// What --repair needs from the run beyond the placement of the archived files.
export interface RepairContext extends RepairFilesContext {
  scanArchive(): void;
}

// --repair: the leftovers of interrupted operations are resolved, then every archived
// file goes to the project and day its header and name give, with its record. Ctrl+C
// stops before the next step of each loop that writes or removes a file, also with
// --dry-run; a later --repair takes up what is left.
export function repair(context: RepairContext): void {
  const { leftovers } = context;
  context.progress.start(undefined);
  const months = monthsOf(context.treeRoot);
  // Everything is indexed before the first change, with the records of a summary lost
  // by a failed undo read from its newest backup.
  for (const monthDir of months) leftovers.readBackup(monthDir);
  context.scanArchive();
  for (const monthDir of months) {
    context.checkInterrupt();
    leftovers.clean(monthDir);
  }
  // A header rewrite leaves its unfinished copy next to the file at any depth.
  const flatDir = join(context.options.dataDir, FLAT_DIR_NAME);
  for (const leftover of copyLeftovers(flatDir, context.treeRoot)) {
    context.checkInterrupt();
    leftovers.removeLeftover(leftover);
  }
  leftovers.knownDirs = context.archive.originDirs();
  for (const parked of leftovers.unplacedParked) {
    context.checkInterrupt();
    context.unreadable(parked, () => {
      leftovers.resolveUnplaced(parked);
    });
  }
  const cwds = projectCwds(context);
  const planned = placements(context, cwds);
  const origins = plannedOrigins(context, planned);
  for (const placement of planned) {
    context.checkInterrupt();
    context.unreadable(`session ${placement.entry.sessionId}`, () => {
      repairFile(context, placement, origins);
    });
    context.progress.step();
  }
  dropLostRecords(context, cwds);
  if (!context.options.fixMtime) return;
  for (const path of context.settled) {
    context.checkInterrupt();
    context.unreadable(path, () => {
      fixMtime(context, path);
    });
  }
}
