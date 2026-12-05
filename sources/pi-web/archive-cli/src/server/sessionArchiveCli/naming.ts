import type { ArchiveEntry } from "./entries.js";
import type { FileContext } from "./fileTimes.js";
import { isPermissionError } from "./files.js";
import type { Namer } from "./namer.js";
import { ReadOnlyError, SessionFile } from "./sessionFile.js";

// What name_entry of Python reads.
export interface NamingContext extends FileContext {
  readonly namer: Namer | undefined;
}

// name_entry of Python: an entry without a name takes the one of its file or one pi
// gives, which goes to the file first. The summaries keep the entry by reference, so the
// name reaches the summary at the next flush.
export function nameEntry(
  context: NamingContext,
  entry: ArchiveEntry,
  path: string,
): void {
  if (entry.name !== undefined && entry.name !== "") return;
  if (context.options.naming === undefined) return;
  context.counts.add("unnamed");
  // Under --dry-run there is no namer and the file is not read: it may not have moved.
  const namer = context.namer;
  if (namer === undefined) return;
  const session = new SessionFile(context, path);
  if (session.name !== undefined) {
    entry.name = session.name;
    return;
  }
  // Python stops before pi starts; pi launched after Ctrl+C would never get the signal.
  const name = namer.nameFor(session, () => {
    context.checkInterrupt();
  });
  // Ctrl+C of a terminal reaches pi too and ends the wait; Python stops there.
  context.checkInterrupt();
  if (name === undefined) return;
  try {
    session.appendName(name);
  } catch (error) {
    if (!(error instanceof ReadOnlyError) && !isPermissionError(error)) throw error;
    context.warning(`${path} is read-only, left unnamed`);
    return;
  }
  // The name as the file has it: appendName replaces a lone surrogate.
  entry.name = session.name;
  context.counts.add("named");
}
