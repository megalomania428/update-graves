import { basename, dirname, join } from "node:path";
import { childDirs } from "./archiveDirs.js";
import type { ArchiveIndex } from "./archiveIndex.js";
import { exists, projectDirName } from "./common.js";
import { TreeSlot } from "./entries.js";
import type { EnvContext } from "./env.js";
import { dropDuplicate, sameContents } from "./fileMoves.js";
import { createdMs } from "./files.js";
import type { FileContext } from "./fileTimes.js";
import { compareText } from "./json.js";
import { parseIsoMs } from "./time.js";

// What --repair needs from the run to find the cwd of a project and the place of a file.
export interface RepairPlacementContext extends FileContext, EnvContext {
  readonly treeRoot: string;
  readonly archive: ArchiveIndex;
  readonly cleanup: Set<string>;
}

// The cwd of a project directory is the one candidate whose name it has. The loop only
// reads the index and projects.json, so Ctrl+C is not checked in it.
export function projectCwds(context: RepairPlacementContext): Map<string, string> {
  const { archive } = context;
  const registered = context.registeredProjects();
  const cwds = new Map<string, string>();
  for (const projectDir of childDirs(context.treeRoot)) {
    if (!archive.hasContent(projectDir)) continue;
    const name = basename(projectDir);
    const candidates = new Set([...registered, ...archive.cwdsIn(projectDir)]);
    // Cwds with one directory name first differ at an ASCII character, where the UTF-16
    // order of compareText is the code point order of sorted() in Python.
    const matching = [...candidates]
      .filter((cwd) => projectDirName(cwd) === name)
      .sort(compareText);
    const listed = matching.join(", ");
    const [only] = matching;
    if (only !== undefined && matching.length === 1) {
      cwds.set(projectDir, only);
    } else if (only !== undefined) {
      context.problem(`${projectDir} fits several cwds: ${listed}, left as is`);
    } else {
      context.problem(
        "no record, session header or PI WEB project gives a cwd that fits " +
          `${projectDir}, left as is`,
      );
    }
  }
  return cwds;
}

// The day directory of the session in the project of cwd, unless another file already
// takes its name there.
export function slot(
  context: RepairPlacementContext,
  sessionId: string,
  path: string,
  cwd: string,
): TreeSlot | undefined {
  const at = moment(context, sessionId, path);
  if (at === undefined) {
    context.problem(`cannot date session file ${path}`);
    return undefined;
  }
  const found = TreeSlot.at(context.treeRoot, cwd, at);
  const target = join(found.dayDir, basename(path));
  if (target !== path && exists(target)) {
    // Planned before any move, so no child links to a parent that stays where it is.
    context.problem(`${target} exists, ${path} is left as is`);
    return undefined;
  }
  return found;
}

// The creation time of a session from its id or file name, else the timestamp of the
// header the scan has read: the file is not read again.
export function moment(
  context: RepairPlacementContext,
  sessionId: string,
  path: string,
): number | undefined {
  const created = createdMs(sessionId, basename(path));
  if (created !== undefined) return created;
  const header = context.archive.headers.get(path);
  // The callers pass the files of the index, where Python fails with a KeyError.
  if (header === undefined) throw new Error(`${path} has no header in the index`);
  return parseIsoMs(header["timestamp"]);
}

// Identical copies are what a move interrupted between link and unlink leaves. A session
// that an unreadable file may hold stays as it is: the README says how Python differs.
export function singleFile(
  context: RepairPlacementContext,
  sessionId: string,
  paths: readonly string[],
  cwds: ReadonlyMap<string, string>,
): string | undefined {
  const { archive } = context;
  const blocked = archive.blocked.get(sessionId);
  if (blocked !== undefined) {
    context.problem(
      `session ${sessionId} may be in ${blocked}, which cannot be read, left as is`,
    );
    return undefined;
  }
  const [first, ...others] = paths;
  // The index has no empty lists.
  if (first === undefined || others.length === 0) return first;
  const projects = new Set(paths.map((path) => archive.projectOf(path)));
  const listed = paths.join(", ");
  const identical = others.every((path) => sameContents(context, first, path));
  const known = [...projects].every((project) => cwds.has(project));
  if (!identical || projects.size !== 1 || !known) {
    context.problem(`session ${sessionId} has several files: ${listed}, left as is`);
    return undefined;
  }
  if (paths.some((path) => moment(context, sessionId, path) === undefined)) {
    context.problem(`cannot date session files ${listed}, left as is`);
    return undefined;
  }
  const kept =
    paths.find((path) => path === targetOf(context, sessionId, path, cwds)) ?? first;
  // Ctrl+C stops before any copy, also with --dry-run; a later --repair removes the
  // copies left.
  for (const path of paths) {
    context.checkInterrupt();
    if (path !== kept) dropCopy(context, path, kept);
  }
  return kept;
}

function dropCopy(context: RepairPlacementContext, path: string, kept: string): void {
  if (context.options.dryRun) {
    context.say(`would remove ${path}, identical to ${kept}`);
  } else {
    dropDuplicate(kept, path);
    context.cleanup.add(dirname(path));
    context.say(`removed ${path}, identical to ${kept}`);
  }
  context.counts.add("repaired");
}

// Python gives None for a file without a time or a cwd, which singleFile has ruled out.
function targetOf(
  context: RepairPlacementContext,
  sessionId: string,
  path: string,
  cwds: ReadonlyMap<string, string>,
): string | undefined {
  const at = moment(context, sessionId, path);
  const cwd = cwds.get(context.archive.projectOf(path));
  if (at === undefined || cwd === undefined) return undefined;
  return join(TreeSlot.at(context.treeRoot, cwd, at).dayDir, basename(path));
}
