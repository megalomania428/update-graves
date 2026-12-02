import { describe, expect, it } from "vitest";
import { Converter, Counts, Progress, ReadError } from "./converter.js";
import type { Options } from "./options.js";

const OPTIONS: Options = {
  dataDir: "/nonexistent/pi-web-archive-data",
  mode: "forward",
  dryRun: false,
  naming: { pi: "pi", model: undefined, limit: undefined, timeout: 120 },
  opencode: undefined,
  fixMtime: false,
};

function converter(options: Partial<Options> = {}): {
  converter: Converter;
  lines: string[];
} {
  const lines: string[] = [];
  return {
    converter: new Converter(
      { ...OPTIONS, ...options },
      (line) => lines.push(line),
      {},
      "/",
    ),
    lines,
  };
}

describe("Counts", () => {
  it("lists the counters sorted by name as Python sorts its Counter", () => {
    const counts = new Counts();
    counts.add("warnings");
    counts.add("Zeta", 2);
    counts.add("archived");
    counts.add("warnings");
    expect(counts.get("warnings")).toBe(2);
    expect(counts.get("unknown")).toBe(0);
    expect(counts.items()).toEqual(["Zeta: 2", "archived: 1", "warnings: 2"]);
  });
});

describe("Progress", () => {
  it("shows the processed count with the counters at most every 5 seconds", () => {
    const counts = new Counts();
    const lines: string[] = [];
    let now = 100;
    const progress = new Progress(
      counts,
      (line) => lines.push(line),
      () => now,
    );
    progress.start(3);
    counts.add("archived");
    progress.step();
    now = 104.9;
    progress.step();
    now = 105.1;
    progress.step();
    progress.start(undefined);
    now = 111;
    progress.step();
    expect(lines).toEqual(["processed 3/3, archived: 1", "processed 1, archived: 1"]);
  });
});

describe("Converter", () => {
  it("reports problems and warnings and counts them", () => {
    const { converter: run, lines } = converter({ dryRun: true });
    run.problem("broken");
    run.warning("odd");
    run.warnPrefix("a.jsonl", "b.jsonl");
    run.report();
    expect(lines).toEqual([
      "problem: broken",
      "warning: odd",
      "warning: a.jsonl is a strict prefix of b.jsonl, both files are kept",
      "problems: 1, warnings: 2",
    ]);
    expect(run.past("moved", "move")).toBe("would move");
    expect(converter().converter.past("moved", "move")).toBe("moved");
  });

  it("turns only unreadable files into problems", () => {
    const { converter: run, lines } = converter();
    run.unreadable("the session", () => {
      throw new ReadError("/a.jsonl", "Permission denied");
    });
    expect(lines).toEqual([
      "problem: cannot read /a.jsonl: Permission denied, the session left as is",
    ]);
    expect(() => {
      run.unreadable("the session", () => {
        throw new Error("disk full");
      });
    }).toThrow("disk full");
  });

  it("names sessions only when it changes files", () => {
    expect(converter().converter.namer).toBeDefined();
    expect(converter({ dryRun: true }).converter.namer).toBeUndefined();
    expect(converter({ naming: undefined }).converter.namer).toBeUndefined();
  });
});
