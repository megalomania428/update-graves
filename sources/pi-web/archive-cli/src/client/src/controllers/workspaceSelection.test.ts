import { describe, expect, it } from "vitest";
import type { Workspace } from "../api";
import type { KeyValueStorage } from "./sessionStorageMemory";
import { InMemoryWorkspaceSelectionMemory, selectPreferredWorkspace, SessionStorageWorkspaceSelectionMemory } from "./workspaceSelection";

describe("selectPreferredWorkspace", () => {
  it("always selects the main workspace", () => {
    const workspaces = [testWorkspace("feature"), testWorkspace("main")];

    expect(selectPreferredWorkspace(workspaces)?.id).toBe("main");
  });

  it("falls back to the first workspace when none is main", () => {
    const workspaces = [testWorkspace("feature"), testWorkspace("other")];

    expect(selectPreferredWorkspace(workspaces)?.id).toBe("feature");
  });
});

describe("InMemoryWorkspaceSelectionMemory", () => {
  it("remembers and forgets the latest selected workspace per project", () => {
    const memory = new InMemoryWorkspaceSelectionMemory();

    memory.rememberWorkspace({ ...testWorkspace("feature"), projectId: "p1" });
    memory.rememberWorkspace({ ...testWorkspace("other"), projectId: "p2" });

    expect(memory.latestWorkspaceId("p1")).toBe("feature");
    expect(memory.latestWorkspaceId("p2")).toBe("other");

    memory.forgetProject("p1");

    expect(memory.latestWorkspaceId("p1")).toBeUndefined();
    expect(memory.latestWorkspaceId("p2")).toBe("other");
  });
});

describe("SessionStorageWorkspaceSelectionMemory", () => {
  it("persists the latest selected workspace per project", () => {
    const storage = memoryStorage();
    const memory = new SessionStorageWorkspaceSelectionMemory(storage);

    memory.rememberWorkspace({ ...testWorkspace("feature"), projectId: "local:p1" });
    memory.rememberWorkspace({ ...testWorkspace("other"), projectId: "remote:p1" });

    const restored = new SessionStorageWorkspaceSelectionMemory(storage);

    expect(restored.latestWorkspaceId("local:p1")).toBe("feature");
    expect(restored.latestWorkspaceId("remote:p1")).toBe("other");

    restored.forgetProject("local:p1");

    expect(new SessionStorageWorkspaceSelectionMemory(storage).latestWorkspaceId("local:p1")).toBeUndefined();
    expect(new SessionStorageWorkspaceSelectionMemory(storage).latestWorkspaceId("remote:p1")).toBe("other");
  });
});

function testWorkspace(id: string): Workspace {
  return { id, projectId: "project", path: `/tmp/project/${id}`, label: id, isMain: id === "main", effectiveConfig: {} };
}

function memoryStorage(seed: Record<string, string> = {}): KeyValueStorage {
  const values = new Map(Object.entries(seed));
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: (key) => { values.delete(key); },
  };
}
