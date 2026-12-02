import type { Workspace } from "../api";
import { browserSessionStorage, parseStoredString, PersistentValueMap, type KeyValueStorage } from "./sessionStorageMemory";

export interface WorkspaceSelectionMemory {
  latestWorkspaceId(projectId: string): string | undefined;
  rememberWorkspace(workspace: Workspace): void;
  forgetProject(projectId: string): void;
}

export class InMemoryWorkspaceSelectionMemory implements WorkspaceSelectionMemory {
  private readonly workspaceIdsByProject = new Map<string, string>();

  latestWorkspaceId(projectId: string): string | undefined {
    return this.workspaceIdsByProject.get(projectId);
  }

  rememberWorkspace(workspace: Workspace): void {
    this.workspaceIdsByProject.set(workspace.projectId, workspace.id);
  }

  forgetProject(projectId: string): void {
    this.workspaceIdsByProject.delete(projectId);
  }
}

const workspaceSelectionStorageKey = "pi-web:workspace-selection:v1";

export class SessionStorageWorkspaceSelectionMemory implements WorkspaceSelectionMemory {
  private readonly workspaceIdsByProject: PersistentValueMap<string>;

  constructor(storage: KeyValueStorage | undefined = browserSessionStorage()) {
    this.workspaceIdsByProject = new PersistentValueMap(workspaceSelectionStorageKey, parseStoredString, storage);
  }

  latestWorkspaceId(projectId: string): string | undefined {
    return this.workspaceIdsByProject.get(projectId);
  }

  rememberWorkspace(workspace: Workspace): void {
    this.workspaceIdsByProject.set(workspace.projectId, workspace.id);
  }

  forgetProject(projectId: string): void {
    this.workspaceIdsByProject.delete(projectId);
  }
}

/** Projects always open their default (main) workspace; other workspaces are not selectable. */
export function selectPreferredWorkspace(workspaces: Workspace[]): Workspace | undefined {
  return workspaces.find((workspace) => workspace.isMain) ?? workspaces[0];
}
