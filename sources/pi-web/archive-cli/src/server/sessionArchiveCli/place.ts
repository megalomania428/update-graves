import { dirname } from "node:path";
import { exists } from "./common.js";
import { dropDuplicate, moveFile, sameContents, type MoveContext } from "./fileMoves.js";
import { readHeader } from "./files.js";

type Placement = "moved" | "present" | "missing" | "conflict";

// The directories a run removes once empty, which the Converter keeps.
export interface PlaceContext extends MoveContext {
  readonly cleanup: Set<string>;
}

// The file of a session at target: moved there, already there, missing, or in the way
// of another file. Both files of a conflict stay as they are.
export function place(
  context: PlaceContext,
  source: string,
  target: string,
  sessionId: string,
): Placement {
  const sourceExists = exists(source);
  const targetExists = exists(target);
  if (sourceExists && targetExists) {
    const sameSession = readHeader(context, target)["id"] === sessionId;
    if (!sameSession || !sameContents(context, source, target)) {
      context.problem(`both ${source} and ${target} exist, left as is`);
      return "conflict";
    }
    // A move interrupted between the link and the unlink, maybe before the flush.
    if (context.options.dryRun) {
      context.say(`would remove ${source}, identical to ${target}`);
    } else {
      dropDuplicate(target, source);
    }
    return moved(context, source);
  }
  if (!sourceExists) {
    if (!targetExists) {
      context.problem(`session file ${source} is missing`);
      return "missing";
    }
    // A file moved by an earlier interrupted run.
    if (readHeader(context, target)["id"] === sessionId) return "present";
    context.problem(`${target} exists but is not a file of session ${sessionId}`);
    return "conflict";
  }
  if (context.options.dryRun) context.say(`would move ${source} -> ${target}`);
  else moveFile(context, source, target);
  return moved(context, source);
}

function moved(context: PlaceContext, source: string): Placement {
  context.counts.add("moved");
  context.cleanup.add(dirname(source));
  return "moved";
}
