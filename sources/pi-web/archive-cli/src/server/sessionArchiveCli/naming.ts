import type { ArchiveEntry } from "./entries.js";
import type { FileContext } from "./fileTimes.js";
import type { Namer } from "./namer.js";

// What name_entry of Python reads: step 034 must not change the signature in forward.ts.
export interface NamingContext extends FileContext {
  readonly namer: Namer | undefined;
}

// name_entry of Python, which step 034 ports. Until then a run that would name a session
// stops; an entry with a name or a run without --name-unnamed returns as in Python.
export function nameEntry(
  context: NamingContext,
  entry: ArchiveEntry,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- read at step 034.
  path: string,
): void {
  if (entry.name !== undefined && entry.name !== "") return;
  if (context.options.naming === undefined) return;
  throw new Error("not implemented yet: name-unnamed");
}
