import { resolve } from "node:path";
import { parseArgs, type ParseArgsOptionsConfig } from "node:util";
import { piWebDataDir } from "../../config.js";

// Flags and exit codes of convert-session-archive.py; the messages are our own.
export const USAGE =
  "usage: pi-web-archive [-h] [--reverse | --repair | --opencode DB] [--data-dir DIR]\n" +
  "  [--dry-run] [--fix-mtime] [--name-unnamed] [--pi PI] [--model MODEL]\n" +
  "  [--name-limit N] [--name-timeout SECONDS]\n";
export const HELP = `${USAGE}
Convert the PI WEB session archive between archived-sessions.json and the
archived-projects/ tree, repair the tree or import opencode sessions. Stop PI WEB first.

  -h, --help              show this help
  --reverse               convert archived-projects/ back to archived-sessions.json
  --repair                put the files and records of archived-projects/ in place
  --opencode DB           import or update the sessions of an opencode.db
  --data-dir DIR          default: $PI_WEB_DATA_DIR or ~/.pi-web
  --dry-run               report without changes
  --fix-mtime             --repair: move a session file mtime back to its last entry
  --name-unnamed          forward and --opencode: name unnamed sessions with pi -p
  --pi, --model           pi executable (default: pi) and its --model for naming
  --name-limit N          name at most N sessions
  --name-timeout SECONDS  seconds per pi call, default: 120
`;

const OPTIONS: ParseArgsOptionsConfig = {
  help: { type: "boolean", short: "h" },
  reverse: { type: "boolean" },
  repair: { type: "boolean" },
  opencode: { type: "string" },
  "data-dir": { type: "string" },
  "dry-run": { type: "boolean" },
  "fix-mtime": { type: "boolean" },
  "name-unnamed": { type: "boolean" },
  pi: { type: "string" },
  model: { type: "string" },
  "name-limit": { type: "string" },
  "name-timeout": { type: "string" },
};
const MODES = new Set(["reverse", "repair", "opencode"]);
// Values argparse takes for a negative number rather than an option: its \d is any
// decimal digit of Unicode and its $ also stops before a final newline.
const NEGATIVE_NUMBER = /^-\p{Nd}+\n?$|^-\p{Nd}*\.\p{Nd}+\n?$/u;
const OPTION_STRINGS = ["-h", ...Object.keys(OPTIONS).map((name) => `--${name}`)];
// int() and float() of Python skip the whitespace of str.strip() but U+001C-U+001F.
const SPACE =
  String.raw`[\t-\r \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]`;
const NUMBER_SPACE = new RegExp(`^${SPACE}+|${SPACE}+$`, "gu");
// The numbers int() and float() of Python read in the forms a person types.
const INTEGER = /^[+-]?\d+$/u;
const FLOAT = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/iu;

export type Mode = "forward" | "reverse" | "repair" | "opencode";

export interface NamingOptions {
  readonly pi: string;
  readonly model: string | undefined;
  readonly limit: number | undefined;
  readonly timeout: number;
}

export interface Options {
  readonly dataDir: string;
  readonly mode: Mode;
  readonly dryRun: boolean;
  readonly naming: NamingOptions | undefined;
  readonly opencode: string | undefined;
  readonly fixMtime: boolean;
}

// A bad command line: usage and the message go to stderr, exit code 2.
export class UsageError extends Error {}

export function parseOptions(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
): Options | "help" {
  const { tokens } = parseArgs({
    args: [...argv],
    options: OPTIONS,
    strict: false,
    allowPositionals: true,
    tokens: true,
  });
  const flags = new Set<string>();
  const values = new Map<string, string>();
  const extras: string[] = [];
  let modeOption: string | undefined;
  // Python reports a bad option when it reads it and unknown arguments at the end,
  // so -h wins over the arguments it does not know but not over earlier errors.
  for (const token of tokens) {
    if (token.kind !== "option") {
      extras.push(token.kind === "positional" ? token.value : "--");
      continue;
    }
    const { name, rawName, value, inlineValue } = token;
    const spec = Object.hasOwn(OPTIONS, name) ? OPTIONS[name] : undefined;
    if (spec === undefined) {
      extras.push(rawName);
      continue;
    }
    if (spec.type === "boolean" && inlineValue === true) {
      throw new UsageError(`${rawName} takes no value`);
    }
    if (name === "help") {
      // argparse reads a group of short options letter by letter: an unknown letter
      // ends it and "=" or "-" after -h is an error. A group not led by -h is one
      // unknown argument, already counted at its first letter.
      const raw = argv[token.index] ?? "";
      if (raw.startsWith("--") || /^-h+(?:[^=h-]|$)/u.test(raw)) return "help";
      if (!raw.startsWith("-h")) continue;
      throw new UsageError(`${raw} is not a valid group of short options`);
    }
    // parseArgs takes any next argument for a value, argparse not one like an option.
    const missing = value === undefined || (!inlineValue && isOptionLike(value));
    if (spec.type === "string" && missing) {
      throw new UsageError(`${rawName} needs a value`);
    }
    checkNumber(name, value);
    if (MODES.has(name)) {
      if (modeOption !== undefined && modeOption !== name) {
        throw new UsageError(`--${name} cannot be used with --${modeOption}`);
      }
      modeOption = name;
    }
    if (value === undefined) flags.add(name);
    else values.set(name, value);
  }
  if (extras.length > 0) {
    throw new UsageError(`unknown arguments: ${extras.join(" ")}`);
  }
  return optionsOf(flags, values, env, cwd);
}

function optionsOf(
  flags: ReadonlySet<string>,
  values: ReadonlyMap<string, string>,
  env: NodeJS.ProcessEnv,
  cwd: string,
): Options {
  const opencode = values.get("opencode");
  let mode: Mode = flags.has("reverse") ? "reverse" : "forward";
  if (flags.has("repair")) mode = "repair";
  if (opencode !== undefined) mode = "opencode";
  const nameUnnamed = flags.has("name-unnamed");
  if (nameUnnamed && mode !== "forward" && mode !== "opencode") {
    throw new UsageError("--name-unnamed works only in the forward and --opencode modes");
  }
  const fixMtime = flags.has("fix-mtime");
  if (fixMtime && mode !== "repair") {
    throw new UsageError("--fix-mtime works only with --repair");
  }
  const limit = values.get("name-limit");
  const timeout = values.get("name-timeout");
  const model = values.get("model");
  const naming: NamingOptions | undefined = nameUnnamed
    ? {
        pi: values.get("pi") ?? "pi",
        model: model === "" ? undefined : model,
        limit: limit === undefined ? undefined : Number(numberText(limit)),
        timeout: timeout === undefined ? 120 : Number(numberText(timeout)),
      }
    : undefined;
  const dataDir = values.get("data-dir");
  return {
    dataDir: dataDir === undefined ? piWebDataDir(env, cwd) : resolve(cwd, dataDir),
    mode,
    dryRun: flags.has("dry-run"),
    naming,
    opencode: opencode === undefined ? undefined : resolve(cwd, opencode),
    fixMtime,
  };
}

// argparse treats a dash-led argument as an option, never as a value, when an option
// starts with its part before "=" or, for one dash, is its first two characters, even
// with a space; any other one only when it is no lone dash or negative number and has
// no space.
function isOptionLike(arg: string): boolean {
  if (!arg.startsWith("-") || arg === "-") return false;
  const head = arg.split("=", 1)[0] ?? arg;
  const short = arg.startsWith("--") ? undefined : arg.slice(0, 2);
  if (OPTION_STRINGS.some((option) => option.startsWith(head) || option === short)) {
    return true;
  }
  return !NEGATIVE_NUMBER.test(arg) && !arg.includes(" ");
}

function checkNumber(name: string, value: string | undefined): void {
  if (value === undefined) return;
  if (name === "name-limit" && !INTEGER.test(numberText(value))) {
    throw new UsageError(`--name-limit needs an integer, not '${value}'`);
  }
  if (name === "name-timeout" && !FLOAT.test(numberText(value))) {
    throw new UsageError(`--name-timeout needs a number of seconds, not '${value}'`);
  }
}

function numberText(value: string): string {
  return value.replace(NUMBER_SPACE, "");
}

// str.strip() of Python, whose whitespace differs from the one of String.trim().
export function pythonStrip(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && isPythonSpace(text.charCodeAt(start))) start += 1;
  while (end > start && isPythonSpace(text.charCodeAt(end - 1))) end -= 1;
  return text.slice(start, end);
}

function isPythonSpace(code: number): boolean {
  if ((code >= 0x09 && code <= 0x0d) || (code >= 0x1c && code <= 0x20)) return true;
  if (code >= 0x2000 && code <= 0x200a) return true;
  return [0x85, 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000].includes(code);
}
