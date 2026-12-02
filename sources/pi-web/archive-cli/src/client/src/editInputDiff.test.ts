import { describe, expect, it } from "vitest";
import { toolDiffCardVisible } from "./chatDisclosureModes";
import type { ToolExecutionPart } from "./components/shared";
import { editInputDiff, editInputLineClass, liveEditInputDiff } from "./editInputDiff";

const ARGS = { path: "notes.md", edits: [{ oldText: "a", newText: "b" }] };

function editPart(overrides: Partial<ToolExecutionPart> = {}): ToolExecutionPart {
  return { type: "toolExecution", toolName: "edit", summary: "notes.md", status: "pending", args: ARGS, ...overrides };
}

describe("editInputDiff", () => {
  it("numbers several edits and prefixes their old and new lines", () => {
    const args = { path: "notes.md", edits: [{ oldText: "one\ntwo", newText: "uno" }, { oldText: "three", newText: "tres\ncuatro" }] };
    expect(editInputDiff(args)).toBe("@@ edit 1 @@\n-one\n-two\n+uno\n@@ edit 2 @@\n-three\n+tres\n+cuatro");
  });

  it("drops one trailing line break and gives no lines for empty text", () => {
    const args = { edits: [{ oldText: "a\n", newText: "" }, { oldText: "\n", newText: "b\n\n" }] };
    expect(editInputDiff(args)).toBe("@@ edit 1 @@\n-a\n@@ edit 2 @@\n-\n+b\n+");
  });

  it("keeps partial arguments renderable", () => {
    const args = { edits: [{ oldText: "a" }, {}, { oldText: 1, newText: null }, "x", null, ["y"], { newText: "z" }] };
    expect(editInputDiff(args)).toBe("@@ edit 1 @@\n-a\n@@ edit 2 @@\n@@ edit 3 @@\n@@ edit 7 @@\n+z");
    expect(editInputDiff({ path: "notes.md" })).toBeUndefined();
    expect(editInputDiff(undefined)).toBeUndefined();
    expect(editInputDiff(null)).toBeUndefined();
    expect(editInputDiff("{\"edits\":[]}")).toBeUndefined();
    expect(editInputDiff(["x"])).toBeUndefined();
  });

  it("gives no body for an empty edits array", () => {
    expect(editInputDiff({ edits: [] })).toBeUndefined();
    expect(editInputDiff({ edits: [], oldText: "a", newText: "b" })).toBeUndefined();
    expect(editInputDiff({ edits: [1, "x", null] })).toBeUndefined();
  });

  it("supports the single oldText/newText form", () => {
    expect(editInputDiff({ path: "notes.md", oldText: "a", newText: "b" })).toBe("@@ edit 1 @@\n-a\n+b");
    expect(editInputDiff({ oldText: "a" })).toBe("@@ edit 1 @@\n-a");
    expect(editInputDiff({ edits: "[]", newText: "b" })).toBe("@@ edit 1 @@\n+b");
    expect(editInputDiff({ oldText: 1, newText: null })).toBeUndefined();
  });

  it("keeps every line of a very long text", () => {
    const oldText = "x\n".repeat(300_000);
    const diff = editInputDiff({ edits: [{ oldText, newText: "y" }] });
    expect(diff?.split("\n")).toHaveLength(300_002);
  });

  it("prefixes diff-looking text without changing it", () => {
    expect(editInputDiff({ edits: [{ oldText: "---\n+++ b", newText: "@@ x" }] })).toBe("@@ edit 1 @@\n----\n-+++ b\n+@@ x");
  });
});

describe("editInputLineClass", () => {
  it("classifies by the first character only", () => {
    const lines = ["@@ edit 1 @@", "----", "-+++ b", "+@@ x", "+++", "plain"];
    expect(lines.map((line) => editInputLineClass(line))).toEqual(["hunk", "removed", "removed", "added", "added", "context"]);
  });
});

describe("liveEditInputDiff", () => {
  it("shows the edit input of a live edit call without a preview or applied diff", () => {
    expect(liveEditInputDiff(editPart())).toBe("@@ edit 1 @@\n-a\n+b");
    expect(liveEditInputDiff(editPart({ status: "running" }))).toBe("@@ edit 1 @@\n-a\n+b");
    expect(liveEditInputDiff(editPart({ status: "running", preview: {} }))).toBe("@@ edit 1 @@\n-a\n+b");
    expect(liveEditInputDiff(editPart({ status: "running", preview: { error: "" } }))).toBe("@@ edit 1 @@\n-a\n+b");
    expect(liveEditInputDiff(editPart({ status: "running", details: { preview: { diff: "x" } } }))).toBe("@@ edit 1 @@\n-a\n+b");
  });

  it("gives way to a preview, a preview error, an applied diff or a finished call", () => {
    expect(liveEditInputDiff(editPart({ status: "running", preview: { diff: "" } }))).toBeUndefined();
    expect(liveEditInputDiff(editPart({ status: "running", preview: { error: "Could not find the text" } }))).toBeUndefined();
    expect(liveEditInputDiff(editPart({ status: "running", details: { diff: "-a\n+b" } }))).toBeUndefined();
    expect(liveEditInputDiff(editPart({ status: "success" }))).toBeUndefined();
    expect(liveEditInputDiff(editPart({ status: "error" }))).toBeUndefined();
    expect(liveEditInputDiff(editPart({ toolName: "write" }))).toBeUndefined();
  });
});

describe("toolDiffCardVisible", () => {
  it("counts a live edit input as a diff card only while it is shown", () => {
    expect(toolDiffCardVisible(editPart())).toBe(true);
    expect(toolDiffCardVisible(editPart({ status: "running" }))).toBe(true);
    expect(toolDiffCardVisible(editPart({ args: { path: "notes.md" } }))).toBe(false);
    expect(toolDiffCardVisible(editPart({ status: "running", preview: { error: "Could not find the text" } }))).toBe(false);
    expect(toolDiffCardVisible(editPart({ status: "error" }))).toBe(false);
    expect(toolDiffCardVisible(editPart({ toolName: "write" }))).toBe(false);
    expect(toolDiffCardVisible(editPart({ status: "success", details: { diff: "-a\n+b" } }))).toBe(true);
  });
});
