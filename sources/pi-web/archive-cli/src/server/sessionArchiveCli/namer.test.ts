import { existsSync } from "node:fs";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Namer, SIGINT_WAIT_MS } from "./namer.js";
import type { NamingOptions } from "./options.js";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-web-archive-namer-test-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

// A fake pi: records its arguments and input, then runs the given shell body.
async function fakePi(body: string): Promise<string> {
  const path = join(dir, "pi");
  const record = `printf '%s\\n' "$@" >"${dir}/args"\ncat >"${dir}/input"`;
  const script = `#!/bin/sh\n${record}\n${body}\n`;
  await writeFile(path, script, "utf8");
  await chmod(path, 0o755);
  return path;
}

// A path as one word of sh: an apostrophe or a space in it does not break the script.
function shellQuote(path: string): string {
  return `'${path.replaceAll("'", "'\\''")}'`;
}

function noFlag(): void {
  // Ctrl+C never comes.
}

function namer(options: Partial<NamingOptions>): { namer: Namer; lines: string[] } {
  const lines: string[] = [];
  const naming: NamingOptions = {
    pi: "pi",
    model: undefined,
    limit: undefined,
    timeout: 120,
    ...options,
  };
  return { namer: new Namer(naming, (line) => lines.push(line)), lines };
}

describe.skipIf(process.platform === "win32")("Namer", () => {
  it("names a session from the first output of pi", async () => {
    const pi = await fakePi(`printf ' \\n\\034A title\\r\\nfrom pi\\n'`);
    const { namer: run, lines } = namer({ pi, model: "provider/model" });
    expect(
      run.nameFor({ path: "/archive/s.jsonl", firstUserText: "Fix the build" }),
    ).toBe("A title from pi");
    expect(lines).toEqual(["naming s.jsonl\u2026"]);
    const args = (await readFile(join(dir, "args"), "utf8")).split("\n");
    expect(args.slice(0, 6)).toEqual([
      "-p",
      "--no-session",
      "--no-tools",
      "--no-extensions",
      "--no-skills",
      "--no-context-files",
    ]);
    expect(args.slice(-3)).toEqual(["--model", "provider/model", ""]);
    expect(await readFile(join(dir, "input"), "utf8")).toBe(
      "Create a 2-6 word title for this request:\n\nFix the build",
    );
  });

  it("cuts the input and the name by code points", async () => {
    const pi = await fakePi(`printf '%s' '${"\u{1f600}".repeat(70)}'`);
    const { namer: run } = namer({ pi });
    expect(
      run.nameFor({ path: "s.jsonl", firstUserText: "\u{1f600}".repeat(4001) }),
    ).toBe("\u{1f600}".repeat(60));
    expect(await readFile(join(dir, "input"), "utf8")).toMatch(
      /^Create[^]*\u{1f600}{4000}\u2026$/u,
    );
  });

  it("writes each lone surrogate of the text as a question mark", async () => {
    const { namer: run } = namer({ pi: await fakePi("echo Title") });
    // High and low ones at both ends, in a row and on both sides of a pair, which stays.
    const texts: [string, string][] = [
      ["\ud800a\udc00\udc00b\ud800\ud800\u{1f600}\ude00c\udc00", "?a??b??\u{1f600}?c?"],
      ["\udc00a\u{1f600}\ud83d", "?a\u{1f600}?"],
    ];
    for (const [text, sent] of texts) {
      expect(run.nameFor({ path: "s.jsonl", firstUserText: text })).toBe("Title");
      expect(await readFile(join(dir, "input"), "utf8")).toBe(
        `Create a 2-6 word title for this request:\n\n${sent}`,
      );
    }
  });

  it("leaves a session unnamed without text, over the limit or on errors", async () => {
    const pi = await fakePi("exit 3");
    const { namer: run, lines } = namer({ pi, limit: 1 });
    expect(run.nameFor({ path: "a.jsonl", firstUserText: undefined })).toBeUndefined();
    expect(run.nameFor({ path: "a.jsonl", firstUserText: "text" })).toBeUndefined();
    expect(run.nameFor({ path: "b.jsonl", firstUserText: "text" })).toBeUndefined();
    expect(run.used).toBe(1);
    expect(lines).toEqual([
      "naming a.jsonl\u2026",
      "naming a.jsonl failed: pi exited with 3",
    ]);
  });

  it("reports a missing pi and a pi that runs too long", async () => {
    const missing = namer({ pi: join(dir, "missing") });
    expect(
      missing.namer.nameFor({ path: "a.jsonl", firstUserText: "text" }),
    ).toBeUndefined();
    expect(missing.lines[1]).toMatch(/^naming a\.jsonl failed: .*ENOENT/u);
    const slow = namer({ pi: await fakePi("exec sleep 5"), timeout: 0.2 });
    expect(
      slow.namer.nameFor({ path: "a.jsonl", firstUserText: "text" }),
    ).toBeUndefined();
    expect(slow.lines[1]).toMatch(/^naming a\.jsonl failed: .*ETIMEDOUT/u);
  });

  it("stops at the check before pi starts, after the line of naming", async () => {
    const marker = join(dir, "started");
    const pi = await fakePi(`touch ${shellQuote(marker)}`);
    const lines: string[] = [];
    const stop = new Error("interrupted");
    // Ctrl+C comes while the line is being printed: the flag is up after the output.
    let raised = false;
    const check = (): void => {
      if (raised) throw stop;
    };
    const say = (line: string): void => {
      lines.push(line);
      raised = true;
    };
    const stopper = new Namer(
      { pi, model: undefined, limit: undefined, timeout: 120 },
      say,
    );
    expect(() =>
      stopper.nameFor({ path: "/archive/s.jsonl", firstUserText: "text" }, check),
    ).toThrow(stop);
    expect(lines).toEqual(["naming s.jsonl\u2026"]);
    expect(existsSync(marker)).toBe(false);
  });

  it("waits for the flag of Ctrl+C that killed pi and reports no failure", async () => {
    const { namer: run, lines } = namer({ pi: await fakePi("kill -INT $$") });
    const stop = new Error("interrupted");
    let calls = 0;
    // The flag is late: the first calls, before pi and right after it, see nothing.
    const check = (): void => {
      calls += 1;
      if (calls >= 3) throw stop;
    };
    expect(() => run.nameFor({ path: "s.jsonl", firstUserText: "text" }, check)).toThrow(
      stop,
    );
    expect(lines).toEqual(["naming s.jsonl\u2026"]);
  });

  it("reports pi killed by SIGINT after the wait when no flag comes", async () => {
    const { namer: run, lines } = namer({ pi: await fakePi("kill -INT $$") });
    const started = Date.now();
    const name = run.nameFor({ path: "s.jsonl", firstUserText: "text" }, noFlag);
    expect(Date.now() - started).toBeGreaterThanOrEqual(SIGINT_WAIT_MS);
    expect(name).toBeUndefined();
    expect(lines).toEqual([
      "naming s.jsonl\u2026",
      "naming s.jsonl failed: pi exited with SIGINT",
    ]);
  });

  it("does not wait for the flag when pi exits with a code", async () => {
    const { namer: run, lines } = namer({ pi: await fakePi("exit 3") });
    let calls = 0;
    const check = (): void => {
      calls += 1;
    };
    const name = run.nameFor({ path: "s.jsonl", firstUserText: "text" }, check);
    expect(calls).toBe(1);
    expect(name).toBeUndefined();
    expect(lines).toEqual([
      "naming s.jsonl\u2026",
      "naming s.jsonl failed: pi exited with 3",
    ]);
  });
});
