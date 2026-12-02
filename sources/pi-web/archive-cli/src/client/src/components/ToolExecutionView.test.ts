// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { ToolExecutionView } from "./ToolExecutionView";
import type { ToolExecutionPart } from "./shared";

const ARGS = { path: "notes.md", edits: [{ oldText: "---\nold", newText: "new" }] };
const DIFF = " 1 ---\n-2 old\n+2 new";
const APPLIED_DIFF = " 1 ---\n-2 old\n+2 newer\n 3 tail";
const PREVIEW_ERROR = "Could not find the exact text in notes.md.";

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
});

function editPart(overrides: Partial<ToolExecutionPart> = {}): ToolExecutionPart {
  return { type: "toolExecution", toolName: "edit", toolCallId: "edit-1", summary: "notes.md", status: "pending", args: ARGS, ...overrides };
}

async function settle(view: ToolExecutionView): Promise<void> {
  await view.updateComplete;
  await view.updateComplete;
}

async function mount(execution: ToolExecutionPart): Promise<ToolExecutionView> {
  const view = new ToolExecutionView();
  view.execution = execution;
  document.body.append(view);
  await settle(view);
  return view;
}

async function update(view: ToolExecutionView, execution: ToolExecutionPart): Promise<void> {
  view.execution = execution;
  await settle(view);
}

function root(view: ToolExecutionView): ShadowRoot {
  const shadow = view.shadowRoot;
  if (shadow === null) throw new Error("tool-execution-view has no shadow root");
  return shadow;
}

function textOf(node: Node | null): string {
  return node?.textContent ?? "";
}

function diffSections(view: ToolExecutionView): Element[] {
  return Array.from(root(view).querySelectorAll(".diff-details"));
}

function diffLabel(view: ToolExecutionView): string {
  return textOf(root(view).querySelector(".diff-details > summary > span"));
}

function diffLines(view: ToolExecutionView): string[] {
  return Array.from(root(view).querySelectorAll(".diff-content > span"), (span) => textOf(span));
}

function diffClasses(view: ToolExecutionView): string[] {
  return Array.from(root(view).querySelectorAll(".diff-content > span"), (span) => span.className);
}

describe("ToolExecutionView edit input", () => {
  it("replaces the live edit input with the preview and then the applied diff in one card", async () => {
    const view = await mount(editPart());
    expect(diffSections(view)).toHaveLength(1);
    expect(diffLabel(view)).toBe("Edit input");
    expect(diffLines(view)).toEqual(["@@ edit 1 @@", "----", "-old", "+new"]);
    expect(diffClasses(view)).toEqual(["hunk", "removed", "removed", "added"]);
    expect(root(view).querySelector(".diff-stats")).toBeNull();

    await update(view, editPart({ status: "running" }));
    expect(diffLabel(view)).toBe("Edit input");

    const editedArgs = { path: "notes.md", edits: [{ oldText: "old", newText: "new" }, { oldText: "two\nlines", newText: "2" }] };
    await update(view, editPart({ status: "running", args: editedArgs }));
    expect(diffSections(view)).toHaveLength(1);
    expect(diffLabel(view)).toBe("Edit input");
    expect(diffLines(view)).toEqual(["@@ edit 1 @@", "-old", "+new", "@@ edit 2 @@", "-two", "-lines", "+2"]);
    expect(diffClasses(view)).toEqual(["hunk", "removed", "added", "hunk", "removed", "removed", "added"]);

    await update(view, editPart({ status: "running", preview: { diff: DIFF } }));
    expect(diffSections(view)).toHaveLength(1);
    expect(diffLabel(view)).toBe("Preview diff");
    expect(diffLines(view)).toEqual(DIFF.split("\n"));
    expect(textOf(root(view).querySelector(".diff-stats"))).toBe("+1/-1");

    await update(view, editPart({ status: "success", preview: { diff: DIFF }, details: { diff: DIFF } }));
    expect(diffSections(view)).toHaveLength(1);
    expect(diffLabel(view)).toBe("Applied diff");
    expect(diffLines(view)).toEqual(DIFF.split("\n"));

    await update(view, editPart({ status: "success", preview: { diff: DIFF }, details: { diff: APPLIED_DIFF } }));
    expect(diffSections(view)).toHaveLength(1);
    expect(diffLabel(view)).toBe("Applied diff");
    expect(diffLines(view)).toEqual(APPLIED_DIFF.split("\n"));
    expect(diffLines(view)).not.toEqual(DIFF.split("\n"));
    expect(document.body.querySelectorAll("tool-execution-view")).toHaveLength(1);
  });

  it("shows every line of a live edit input but keeps the limit of a preview diff", async () => {
    const newText = Array.from({ length: 200 }, (_, index) => `line ${String(index + 1)}`).join("\n");
    const args = { path: "notes.md", edits: [{ oldText: "old", newText }] };
    const view = await mount(editPart({ args }));
    expect(diffLabel(view)).toBe("Edit input");
    expect(diffLines(view)).toHaveLength(202);
    expect(root(view).querySelector(".diff-details .show-more")).toBeNull();
    expect(textOf(root(view).querySelector(".diff-toolbar > span"))).toBe("Full diff");

    const longDiff = ["-1 old", ...newText.split("\n").map((line, index) => `+${String(index + 1)} ${line}`)].join("\n");
    await update(view, editPart({ args, status: "running", preview: { diff: longDiff } }));
    expect(diffLabel(view)).toBe("Preview diff");
    expect(diffLines(view)).toHaveLength(180);
    expect(root(view).querySelector(".diff-details .show-more")).not.toBeNull();
  });

  it("drops the edit input for a preview error and a call that ends without a diff", async () => {
    const view = await mount(editPart({ status: "running" }));
    expect(diffLabel(view)).toBe("Edit input");

    await update(view, editPart({ status: "running", preview: { error: PREVIEW_ERROR } }));
    expect(diffSections(view)).toHaveLength(0);
    expect(textOf(root(view).querySelector(".result-body .detail-result pre"))).toBe(PREVIEW_ERROR);

    await update(view, editPart({ status: "error", resultText: PREVIEW_ERROR }));
    expect(diffSections(view)).toHaveLength(0);
    expect(textOf(root(view).querySelector(".result-body .detail-result pre"))).toBe(PREVIEW_ERROR);
  });
});
