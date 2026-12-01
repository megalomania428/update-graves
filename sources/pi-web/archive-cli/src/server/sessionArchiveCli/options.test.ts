import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOptions, pythonStrip, UsageError } from "./options.js";

const CWD = join(tmpdir(), "work");

function parse(
  argv: string[],
  env: NodeJS.ProcessEnv = {},
): ReturnType<typeof parseOptions> {
  return parseOptions(argv, env, CWD);
}

describe("parseOptions", () => {
  it("defaults to the forward mode in the PI WEB data dir", () => {
    expect(parse([])).toEqual({
      dataDir: join(homedir(), ".pi-web"),
      mode: "forward",
      dryRun: false,
      naming: undefined,
      opencode: undefined,
      fixMtime: false,
    });
    expect(parse([], { PI_WEB_DATA_DIR: "data" })).toMatchObject({
      dataDir: resolve(CWD, "data"),
    });
    expect(parse(["--data-dir="])).toMatchObject({ dataDir: CWD });
  });

  it.each([
    [["--reverse", "--reverse", "--dry-run"], { mode: "reverse", dryRun: true }],
    [["--repair", "--fix-mtime"], { mode: "repair", fixMtime: true }],
    [
      ["--opencode", "db", "--opencode=other.db"],
      { mode: "opencode", opencode: resolve(CWD, "other.db") },
    ],
    [["--data-dir", "-a b"], { dataDir: resolve(CWD, "-a b") }],
    [["--data-dir", "--dry b"], { dataDir: resolve(CWD, "--dry b") }],
  ])("reads %j", (argv, expected) => {
    expect(parse(argv)).toMatchObject(expected);
  });

  it.each(["-5", "-5.5", "-.5", "-5\n", "-\u0665", "-\u0665.\u0665", "-.\u0661"])(
    "takes the negative number %j for a value, not for an option",
    (dir) => {
      expect(parse(["--data-dir", dir])).toMatchObject({ dataDir: resolve(CWD, dir) });
    },
  );

  it("reads the naming flags with Python defaults", () => {
    expect(parse(["--name-unnamed"])).toMatchObject({
      naming: { pi: "pi", model: undefined, limit: undefined, timeout: 120 },
    });
    const argv = [
      "--opencode",
      "db",
      "--name-unnamed",
      "--pi",
      "/bin/pi",
      "--model=",
      "--name-limit",
      "-5",
    ];
    expect(parse([...argv, "--name-timeout", " 1e3 "])).toMatchObject({
      naming: { pi: "/bin/pi", model: undefined, limit: -5, timeout: 1000 },
    });
    expect(
      parse([
        "--name-unnamed",
        "--name-limit",
        "5\u0085",
        "--name-timeout",
        "\u20022\u2028",
      ]),
    ).toMatchObject({
      naming: { limit: 5, timeout: 2 },
    });
  });

  it.each([
    [["-h"]],
    [["--help", "--reverse", "--repair"]],
    [["--bogus", "-h"]],
    [["-hx"]],
    [["-hhx=1"]],
    [["-xh", "-h"]],
    [["-xh=1", "-h"]],
    [["-h", "-xh"]],
    [["-xx", "-xh", "-h"]],
    [["--data-dir", "d", "-h", "x"]],
  ])("gives help for %j", (argv) => {
    expect(parse(argv)).toBe("help");
  });

  it.each([
    [["--bogus"]],
    [["stray"]],
    [["-x"]],
    [["--"]],
    [["--", "--reverse"]],
    [["--rev"]],
    [["--data-dir"]],
    [["--data-dir", "--reverse"]],
    [["--data-dir", "-x"]],
    [["--data-dir", "-x\u0665"]],
    [["--data-dir", "-\u0665x"]],
    [["--data-dir", "-\u0665."]],
    [["--data-dir", "-h 1"]],
    [["--data-dir", "-= 1"]],
    [["--data-dir", "--= 1"]],
    [["--data-dir", "--dry=a b"]],
    [["--dry-run=1"]],
    [["--help=1"]],
    [["-h="]],
    [["-h-"]],
    [["-hh="]],
    [["-hh=x"]],
    [["-h--reverse"]],
    [["-xh"]],
    [["--reverse", "-xh"]],
    [["-xh", "--reverse", "--repair"]],
    [["--fix-mtime", "-h=1"]],
    [["--name-limit", "x", "-h"]],
    [["--name-limit", "1.5"]],
    [["--name-limit", "1_000"]],
    [["--name-limit", "\u0665"]],
    [["--name-limit", "\ufeff5"]],
    [["--name-limit", "\u001c5"]],
    [["--name-timeout", "soon"]],
    [["--name-timeout", "inf"]],
    [["--name-limit", "inf"]],
    [["--name-limit", "nan"]],
    [["--name-timeout", "\u0665"]],
    [["--name-timeout", "1_000"]],
    [["--name-timeout", "nan"]],
    [["--reverse", "--repair"]],
    [["--repair", "--opencode", "db"]],
    [["--fix-mtime"]],
    [["--reverse", "--fix-mtime"]],
    [["--repair", "--name-unnamed"]],
    [["--reverse", "--name-unnamed"]],
  ])("rejects %j", (argv) => {
    expect(() => parse(argv)).toThrow(UsageError);
  });
});

describe("pythonStrip", () => {
  it("strips the whitespace of Python, not of JavaScript", () => {
    expect(pythonStrip("\u001c\u0085 name\u00a0\u2028")).toBe("name");
    expect(pythonStrip("\ufeffname")).toBe("\ufeffname");
  });
});
