import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultPiSessionDir } from "../sessions/piSessionManagerGateway.js";
import { Converter } from "./converter.js";
import type { Mode } from "./options.js";

let base: string | undefined;

afterEach(() => {
  vi.unstubAllEnvs();
  if (base !== undefined) rmSync(base, { recursive: true, force: true });
  base = undefined;
});

// A test dir with a home, an agent dir, a project and a data dir.
function tempBase(): string {
  base = mkdtempSync(join(tmpdir(), "pi-web-archive-env-"));
  return base;
}

// A string or a buffer goes as it is, any other value as JSON.
function write(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  if (typeof value === "string" || value instanceof Buffer) writeFileSync(path, value);
  else writeFileSync(path, JSON.stringify(value));
}

// A run in the test dir: its home, a missing PI WEB config, then the given variables.
function converter(
  root: string,
  env: NodeJS.ProcessEnv = {},
  mode: Mode = "forward",
): Converter {
  const options = {
    dataDir: join(root, "data"),
    mode,
    dryRun: false,
    naming: undefined,
    opencode: undefined,
    fixMtime: false,
  };
  const full = { HOME: join(root, "home"), PI_WEB_CONFIG: join(root, "config.json") };
  return new Converter(options, () => undefined, { ...full, ...env }, join(root, "cwd"));
}

describe("agentDir", () => {
  it("takes the variables, the PI WEB config and the default in this order", () => {
    const root = tempBase();
    write(join(root, "config.json"), { agent: { dir: "/config/agent" } });
    const both = { PI_WEB_AGENT_DIR: "/web", PI_CODING_AGENT_DIR: "/pi" };
    expect(converter(root, both).agentDir()).toBe("/web");
    expect(converter(root, { ...both, PI_WEB_AGENT_DIR: "" }).agentDir()).toBe("/pi");
    expect(converter(root).agentDir()).toBe("/config/agent");
    const missing = { PI_WEB_CONFIG: join(root, "missing.json") };
    expect(converter(root, missing).agentDir()).toBe(join(root, "home", ".pi", "agent"));
  });

  it("trims a variable and expands ~ as PI WEB", () => {
    const root = tempBase();
    const home = join(root, "home");
    expect(converter(root, { PI_CODING_AGENT_DIR: " /pi/agent " }).agentDir()).toBe(
      "/pi/agent",
    );
    expect(converter(root, { PI_CODING_AGENT_DIR: "~" }).agentDir()).toBe(home);
    // Agreed with the user (q1-tilde): Python takes "~//agent" for "/agent".
    expect(converter(root, { PI_CODING_AGENT_DIR: "~//agent" }).agentDir()).toBe(
      join(home, "agent"),
    );
  });

  // Agreed with the user (q1-agent): Python takes all these values for a path, the
  // relative ones from the cwd.
  it.each([["rel/agent"], ["~user/agent"], ["   "], ["/a\u0007b"]])(
    "refuses an agent dir PI WEB cannot use: %j",
    (dir) => {
      const root = tempBase();
      const run = converter(root, { PI_CODING_AGENT_DIR: dir });
      expect(() => run.agentDir()).toThrow(/must /u);
    },
  );

  it("refuses the default agent dir under a relative home", () => {
    const root = tempBase();
    expect(() => converter(root, { HOME: "home" }).agentDir()).toThrow(/must /u);
  });

  // Agreed with the user (q1-agent): Python takes an empty HOME for "/". The process
  // gets it too, since homedir() of Node reads the HOME of the process.
  it("refuses the default agent dir under an empty home", () => {
    const root = tempBase();
    vi.stubEnv("HOME", "");
    expect(() => converter(root, { HOME: "" }).agentDir()).toThrow(/must /u);
  });

  // Agreed with the user (q1-config): Python takes a broken config for a missing one,
  // so any error of the config stops the run, in the field of another setting too.
  it.each([
    ["{ not json"],
    ["[]"],
    ['{"agent": {"dir": 5}}'],
    ['{"port": "x"}'],
    ["\uFEFF{}"],
  ])(
    "reads the PI WEB config strictly, and only without the variables: %j",
    (text) => {
      const root = tempBase();
      const config = join(root, "config.json");
      write(config, text);
      expect(() => converter(root).agentDir()).toThrow(config);
      expect(converter(root, { PI_WEB_AGENT_DIR: "/web" }).agentDir()).toBe("/web");
    },
  );

  it("names a config that cannot be read, and skips it with a variable", () => {
    const root = tempBase();
    const config = join(root, "config.json");
    mkdirSync(config);
    expect(() => converter(root).agentDir()).toThrow(config);
    expect(converter(root, { PI_WEB_AGENT_DIR: "/web" }).agentDir()).toBe("/web");
  });

  it("keeps the agent dir of a run", () => {
    const root = tempBase();
    write(join(root, "config.json"), { agent: { dir: "/first" } });
    const run = converter(root);
    expect(run.agentDir()).toBe("/first");
    write(join(root, "config.json"), { agent: { dir: "/second" } });
    expect(run.agentDir()).toBe("/first");
    expect(converter(root).agentDir()).toBe("/second");
  });
});

describe("defaultSessionDir", () => {
  // The paths of a test dir with the settings of its agent dir and of its project.
  function setUp(): { root: string; agent: string; project: string } {
    const root = tempBase();
    return { root, agent: join(root, "agent"), project: join(root, "project") };
  }

  it("takes the variables, the project, the agent and the default in this order", () => {
    const { root, agent, project } = setUp();
    const env = { PI_WEB_AGENT_DIR: agent };
    write(join(agent, "settings.json"), { sessionDir: "/agent-sessions" });
    write(join(project, ".pi", "settings.json"), { sessionDir: "sessions" });
    const both = { PI_WEB_AGENT_SESSION_DIR: "/web", PI_CODING_AGENT_SESSION_DIR: "pi" };
    expect(converter(root, { ...env, ...both }).defaultSessionDir(project)).toBe("/web");
    const pi = { ...env, ...both, PI_WEB_AGENT_SESSION_DIR: "" };
    expect(converter(root, pi).defaultSessionDir(project)).toBe(join(project, "pi"));
    const run = converter(root, env);
    expect(run.defaultSessionDir(project)).toBe(join(project, "sessions"));
    expect(run.defaultSessionDir(join(root, "other"))).toBe("/agent-sessions");
    // Python reads the project settings of an absolute cwd only.
    expect(run.defaultSessionDir(relative(process.cwd(), project))).toBe(
      "/agent-sessions",
    );
    const other = join(root, "p");
    expect(converter(root).defaultSessionDir(other)).toBe(
      defaultPiSessionDir(other, join(root, "home", ".pi", "agent")),
    );
  });

  it("expands ~ and file URLs of the settings as pi", () => {
    const { root, agent, project } = setUp();
    const env = { PI_WEB_AGENT_DIR: agent };
    const settings = join(agent, "settings.json");
    // Agreed with the user (q1-tilde): Python takes "~//sessions" for "/sessions".
    write(settings, { sessionDir: "~//sessions" });
    const home = join(root, "home");
    expect(converter(root, env).defaultSessionDir(project)).toBe(join(home, "sessions"));
    // Agreed with the user (q1-file-url): Python keeps a file URL as a relative path.
    write(settings, { sessionDir: pathToFileURL("/url/sessions").href });
    expect(converter(root, env).defaultSessionDir(project)).toBe("/url/sessions");
    write(settings, { sessionDir: "file://host/sessions" });
    expect(converter(root, env).defaultSessionDir(project)).toBe(
      defaultPiSessionDir(project, agent),
    );
  });

  it("normalizes a variable like absolute() of Python and keeps a file URL", () => {
    const { root, agent, project } = setUp();
    const run = (dir: string): string =>
      converter(root, { PI_WEB_AGENT_DIR: agent, PI_CODING_AGENT_SESSION_DIR: dir })
        .defaultSessionDir(project);
    expect(run("file:///x")).toBe(join(project, "file:/x"));
    expect(run("~//sessions")).toBe(join(root, "home", "sessions"));
    expect(run("/a/../b/")).toBe("/b");
  });

  // A difference of the environment: Python takes an empty HOME for "/" and gives
  // "/x", where the process has an empty home and the path stays relative.
  it("expands ~ of the settings against an empty home", () => {
    const { root, agent, project } = setUp();
    vi.stubEnv("HOME", "");
    write(join(agent, "settings.json"), { sessionDir: "~/x" });
    const run = converter(root, { HOME: "", PI_WEB_AGENT_DIR: agent });
    expect(run.defaultSessionDir(project)).toBe(join(project, "x"));
  });

  // Agreed with the user (q1-null, q2-nonstring): Python skips a value that is not a
  // string and takes the settings of the agent dir.
  it.each([[null], [5], [0], [true], [false], [{}], [[]], [""]])(
    "gives the default for a project value pi cannot take for a path: %j",
    (value) => {
      const { root, agent, project } = setUp();
      write(join(agent, "settings.json"), { sessionDir: "/agent-sessions" });
      write(join(project, ".pi", "settings.json"), { sessionDir: value });
      const run = converter(root, { PI_WEB_AGENT_DIR: agent });
      expect(run.defaultSessionDir(project)).toBe(defaultPiSessionDir(project, agent));
    },
  );

  it.each([
    ["{ not json"],
    ["[]"],
    // A valid JSON object whose string holds a byte that is not UTF-8.
    [Buffer.concat([Buffer.from('{"sessionDir": "/x'), Buffer.from([0xff, 0x22, 0x7d])])],
    [{ other: "/x" }],
    // A difference of the environment: Python reads NaN in JSON and takes "/nan".
    ['{"sessionDir": "/nan", "x": NaN}'],
  ])("skips project settings that are broken or lack the key: %j", (text) => {
    const { root, agent, project } = setUp();
    // The settings of the agent dir start with a BOM, which pi and Python drop.
    write(join(agent, "settings.json"), '\uFEFF{"sessionDir": "/bom"}');
    write(join(project, ".pi", "settings.json"), text);
    expect(converter(root, { PI_WEB_AGENT_DIR: agent }).defaultSessionDir(project)).toBe(
      "/bom",
    );
  });

  // The absolute forms are built in the test dir, so no settings of the host are read.
  it.each([
    ["a/b", true],
    ["a:b\\c", true],
    ["\\x/y", false],
    ["rel/x", false],
    ["", false],
  ])(
    "names the default dir as the session daemon does: %j",
    (name, inside) => {
      const { root, agent } = setUp();
      const cwd = inside ? join(root, name) : name;
      const run = converter(root, { PI_WEB_AGENT_DIR: agent });
      expect(run.defaultSessionDir(cwd)).toBe(defaultPiSessionDir(cwd, agent));
    },
  );

  it("keeps the dir of each cwd for a run", () => {
    const { root, agent, project } = setUp();
    const env = { PI_WEB_AGENT_DIR: agent };
    write(join(project, ".pi", "settings.json"), { sessionDir: "/first" });
    const run = converter(root, env);
    expect(run.defaultSessionDir(project)).toBe("/first");
    write(join(project, ".pi", "settings.json"), { sessionDir: "/second" });
    expect(run.defaultSessionDir(project)).toBe("/first");
    expect(converter(root, env).defaultSessionDir(project)).toBe("/second");
  });
});

describe("registeredProjects", () => {
  it("takes the paths of the projects in the data dir", () => {
    const root = tempBase();
    const projects = [
      { path: "/a/../b/" },
      { path: "/b" },
      { path: "rel" },
      { id: "1", path: "/c" },
      { path: "" },
      { path: 5 },
      {},
      "/d",
      null,
    ];
    write(join(root, "data", "projects.json"), { projects });
    const found = converter(root).registeredProjects();
    expect(found).toEqual(new Set(["/b", "rel", "/c"]));
  });

  it("takes PI_WEB_PROJECTS_FILE over the data dir, against the cwd", () => {
    const root = tempBase();
    write(join(root, "data", "projects.json"), { projects: [{ path: "/data" }] });
    write(join(root, "other.json"), { projects: [{ path: "/other" }] });
    const run = converter(root, { PI_WEB_PROJECTS_FILE: "../other.json" });
    expect(run.registeredProjects()).toEqual(new Set(["/other"]));
  });

  it.each([
    ["{ not json"],
    ["[]"],
    ['{"projects": {}}'],
    [undefined],
    // A difference of the environment: Python reads NaN in JSON and takes "/a".
    ['{"projects": [{"path": "/a"}], "x": NaN}'],
  ])(
    "has no projects for a broken or missing file: %j",
    (text) => {
      const root = tempBase();
      if (text !== undefined) write(join(root, "data", "projects.json"), text);
      expect(converter(root).registeredProjects()).toEqual(new Set());
    },
  );
});

// Every path under the root with its type, size and mtime, and the bytes of a file.
function snapshot(root: string): string[] {
  const paths = ["", ...readdirSync(root, { recursive: true, encoding: "utf8" })];
  return paths.sort().map((path) => {
    const full = join(root, path);
    const stat = statSync(full);
    const data = stat.isFile() ? readFileSync(full).toString("hex") : "";
    const kind = stat.isDirectory() ? "dir" : "file";
    return [path, kind, String(stat.size), String(stat.mtimeMs), data].join(" ");
  });
}

describe("the directories of a run", () => {
  it("write nothing, not even a lock beside the settings", () => {
    const root = tempBase();
    const agent = join(root, "agent");
    const bare = join(root, "bare");
    const project = join(root, "project");
    write(join(root, "config.json"), { agent: { dir: agent } });
    write(join(agent, "settings.json"), { sessionDir: "/agent-sessions" });
    write(join(project, ".pi", "settings.json"), { sessionDir: "sessions" });
    write(join(root, "data", "projects.json"), { projects: [{ path: project }] });
    mkdirSync(bare);
    // The mtime of a dir has the step of the kernel clock: wait for a later tick.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    const before = snapshot(root);
    const run = converter(root);
    run.agentDir();
    run.defaultSessionDir(project);
    run.defaultSessionDir(join(root, "other"));
    run.registeredProjects();
    // The default dir of a project with no settings is a name, not a created dir.
    const plain = converter(root, { PI_WEB_AGENT_DIR: bare });
    plain.defaultSessionDir(join(root, "plain"));
    expect(snapshot(root)).toEqual(before);
  });

  it("checks the agent dir before a mode, but not for --reverse", () => {
    const root = tempBase();
    write(join(root, "data", "projects.json"), []);
    const env = {
      PI_CODING_AGENT_DIR: "rel/agent",
      PI_CODING_AGENT_SESSION_DIR: join(root, "sessions"),
    };
    expect(() => {
      converter(root, env).run();
    }).toThrow(/must /u);
    expect(() => {
      converter(root, env, "opencode").run();
    }).toThrow(/must /u);
    expect(() => {
      converter(root, env, "reverse").run();
    }).toThrow("not implemented yet: reverse");
  });

  it("does not check the agent dir for an empty or missing data dir", () => {
    const root = tempBase();
    const env = { PI_CODING_AGENT_DIR: "rel/agent" };
    mkdirSync(join(root, "data"));
    expect(() => {
      converter(root, env).run();
    }).not.toThrow();
    rmSync(join(root, "data"), { recursive: true });
    expect(() => {
      converter(root, env).run();
    }).not.toThrow();
  });
});
