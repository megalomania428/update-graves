import { basename, join } from "node:path";
import {
  MONTH_DIR_PATTERN,
  SUMMARY_FILE_NAME,
  YEAR_DIR_PATTERN,
} from "../sessions/sessionArchiveStore.js";
import { childDirs } from "./archiveDirs.js";
import { exists, FLAT_DIR_NAME, INDEX_NAME, PLACED, textOf } from "./common.js";
import { ReadError } from "./converter.js";
import { entryFile } from "./entries.js";
import { reading, writeJson } from "./files.js";
import { place, type PlaceContext } from "./place.js";
import { flatRecord, readIndex, type Summaries } from "./summaries.js";

type IndexRecord = Record<string, unknown>;

// The state of the Converter the reverse mode reads beyond a placement.
export interface ReverseContext extends PlaceContext {
  readonly treeRoot: string;
  readonly summaries: Summaries;
}

// --reverse: the files of the archive tree go back to the flat directory and the records
// of their summaries to the old flat index, merged with the records already there. A test
// passes write to fail the write of the index.
export function reverse(context: ReverseContext, write = writeJson): void {
  const indexPath = join(context.options.dataDir, INDEX_NAME);
  const index = readIndex(indexPath);
  // The last record of an id wins, as in the dict of Python.
  const known = new Map<string | undefined, IndexRecord>(
    index.map((record) => [textOf(record["sessionId"]), record]),
  );
  const count = index.length;
  try {
    // Every month is listed and every summary read before the first move, as in Python.
    const months = monthsOf(context.treeRoot);
    let total = 0;
    for (const month of months) {
      total += context.summaries.entries(join(month, SUMMARY_FILE_NAME)).length;
    }
    context.progress.start(total);
    for (const monthDir of months) {
      context.checkInterrupt();
      reverseMonth(context, monthDir, index, known);
    }
  } finally {
    // The records of the files moved before an error or Ctrl+C are kept.
    if (index.length > count) {
      let written = false;
      try {
        write(context.say, indexPath, { sessions: index }, context.options.dryRun);
        written = true;
      } finally {
        // Without their index records the moved files stay in the summaries.
        if (!written) context.summaries.discard();
      }
    }
  }
}

function reverseMonth(
  context: ReverseContext,
  monthDir: string,
  index: IndexRecord[],
  known: Map<string | undefined, IndexRecord>,
): void {
  const summary = join(monthDir, SUMMARY_FILE_NAME);
  const flatDir = join(context.options.dataDir, FLAT_DIR_NAME);
  // A copy: remove() puts a new list of the summary in place of this one.
  for (const entry of [...context.summaries.entries(summary)]) {
    context.checkInterrupt();
    context.progress.step();
    const source = entryFile(context, monthDir, entry);
    const target = join(flatDir, basename(source));
    const existing = known.get(entry.sessionId);
    // As in Python a record of the id under another path stays a problem even where only
    // the data dir has moved: such an index is fixed by hand.
    if (existing !== undefined && textOf(existing["archivePath"]) !== target) {
      context.problem(`${INDEX_NAME} already has another record of ${entry.sessionId}`);
      continue;
    }
    if (!PLACED.has(place(context, source, target, entry.sessionId))) continue;
    if (existing === undefined) {
      // Under --dry-run the file has not moved.
      const record = flatRecord(context, entry, exists(target) ? target : source, target);
      index.push(record);
      known.set(entry.sessionId, record);
    }
    context.summaries.remove(summary, entry);
  }
}

// The month directories of every project in the order of Python, year by year.
function monthsOf(treeRoot: string): string[] {
  return listed(treeRoot).flatMap((project) =>
    listed(project, YEAR_DIR_PATTERN).flatMap((year) => listed(year, MONTH_DIR_PATTERN)),
  );
}

// A directory of the tree that cannot be listed stops the run before any move with the
// message of the other modes; Python stops there as well, with the error of the system.
// The days of a month are listed only by entryFile, later, and stop as in Python.
function listed(path: string, pattern?: RegExp): string[] {
  try {
    return reading(path, () => childDirs(path, pattern));
  } catch (error) {
    if (!(error instanceof ReadError)) throw error;
    throw new Error(`cannot list ${path}: ${error.reason}`, { cause: error });
  }
}
