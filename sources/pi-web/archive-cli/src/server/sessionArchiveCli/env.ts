import { readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  agentSessionDirEnvOverride,
  effectiveAgentConfig,
  envValue,
  expandHomePath,
  loadPiWebConfig,
  PI_CODING_AGENT_DIR_ENV,
  PI_WEB_AGENT_DIR_ENV,
  piWebConfigPath,
  type PiWebConfig,
} from "../../config.js";
import { projectStorePath } from "../storage/projectStore.js";
import { canonicalCwd, textOf, type Context } from "./common.js";
import { objectOf } from "./json.js";

const SESSION_DIR_KEY = "sessionDir";

// The directories of pi and PI WEB a run looks up. The Converter keeps the caches of
// agent_dir() and default_session_dir() of Python as its fields, one set per run.
export interface EnvContext extends Context {
  agentDir(): string;
  defaultSessionDir(cwd: string): string;
  registeredProjects(): Set<string>;
}

// The agent dir as PI WEB resolves it at its start, which refuses a dir it cannot use.
// The PI WEB config is read only without the variables, as in Python, but strictly.
export function resolveAgentDir(ctx: Context): string {
  const { env, cwd } = ctx;
  const fromEnv =
    envValue(env, PI_WEB_AGENT_DIR_ENV) ?? envValue(env, PI_CODING_AGENT_DIR_ENV);
  const config = fromEnv === undefined ? loadConfig(env, cwd) : {};
  return effectiveAgentConfig(env, config).dir;
}

function loadConfig(env: NodeJS.ProcessEnv, cwd: string): PiWebConfig {
  try {
    return loadPiWebConfig({ env, cwd }).config;
  } catch (error) {
    // The messages of JSON.parse() and of a failed read do not name the file.
    if (!(error instanceof Error) || !isNamedFailure(error)) throw error;
    const path = piWebConfigPath(env, cwd);
    const what = error instanceof SyntaxError ? "is not JSON" : "cannot be read";
    throw new Error(`PI WEB config ${what}: ${path}: ${error.message}`, {
      cause: error,
    });
  }
}

function isNamedFailure(error: Error): boolean {
  return (
    error instanceof SyntaxError || ("code" in error && typeof error.code === "string")
  );
}

// default_session_dir() of Python with the settings merged as pi merges them.
export function resolveSessionDir(ctx: EnvContext, cwd: string): string {
  const { env } = ctx;
  // PI WEB takes the variable as it is, without the file URLs of the settings of pi.
  const fromEnv = agentSessionDirEnvOverride(env);
  if (fromEnv !== undefined) return resolve(ctx.cwd, cwd, expandHomePath(fromEnv, env));
  const configured = settingsPath(settingsSessionDir(ctx, cwd), env);
  if (configured !== undefined) return resolve(ctx.cwd, cwd, configured);
  const name = cwd.replace(/^[/\\]/u, "").replace(/[/\\:]/gu, "-");
  return join(ctx.agentDir(), "sessions", `--${name}--`);
}

// A project value wins unless the project lacks the key, null included, as pi merges.
function settingsSessionDir(ctx: EnvContext, cwd: string): unknown {
  const agent = readJsonObject(join(ctx.agentDir(), "settings.json"));
  // Python reads the project settings of an absolute cwd only.
  const project: Record<string, unknown> = isAbsolute(cwd)
    ? readJsonObject(join(cwd, ".pi", "settings.json"))
    : {};
  const value = project[SESSION_DIR_KEY];
  return value === undefined ? agent[SESSION_DIR_KEY] : value;
}

// The path of a sessionDir setting as pi normalizes it, "~" first, then a file URL.
// A value pi cannot take for a path, a URL it rejects included, gives the default.
function settingsPath(value: unknown, env: NodeJS.ProcessEnv): string | undefined {
  if (typeof value !== "string" || value === "") return undefined;
  const expanded = expandHomePath(value, env);
  if (!expanded.startsWith("file://")) return expanded;
  try {
    return fileURLToPath(expanded);
  } catch {
    return undefined;
  }
}

// registered_projects() of Python: only the path of each project counts, where the
// ProjectStore of PI WEB requires all its fields. The file goes with --data-dir.
export function readRegisteredProjects(ctx: Context): Set<string> {
  const env = { ...ctx.env, PI_WEB_DATA_DIR: ctx.options.dataDir };
  const projects = readJsonObject(projectStorePath(env, ctx.cwd))["projects"];
  const list: unknown[] = Array.isArray(projects) ? projects : [];
  const paths = new Set<string>();
  for (const project of list) {
    const path = textOf(objectOf(project)["path"]);
    if (path !== undefined && path !== "") paths.add(canonicalCwd(path));
  }
  return paths;
}

// read_json_object() of Python: a file that is missing, unreadable, not UTF-8 or not a
// JSON object reads as an empty object. The decoder drops a BOM, as utf-8-sig does.
function readJsonObject(path: string): Record<string, unknown> {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(path));
    return objectOf(JSON.parse(text));
  } catch {
    return {};
  }
}
