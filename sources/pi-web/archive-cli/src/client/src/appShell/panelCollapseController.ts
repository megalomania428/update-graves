import type { ReactiveController, ReactiveControllerHost } from "lit";
import type { AppState } from "../appState";

export type PanelCollapseStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export interface PanelCollapsePreferences {
  navigationPanelCollapsed?: boolean;
  workspacePanelCollapsed?: boolean;
  navigationSections?: string[];
  archivedSessionsExpanded?: boolean;
}

export interface PanelCollapseControllerOptions {
  storage?: PanelCollapseStorage;
}

export const PANEL_COLLAPSE_STORAGE_KEY = "pi-web:panel-collapse:v1";

interface StoredPanelCollapseEnvelope {
  version: 1;
  navigationPanelCollapsed?: boolean;
  workspacePanelCollapsed?: boolean;
  navigationSections?: string[];
  archivedSessionsExpanded?: boolean;
}

export class PanelCollapseController implements ReactiveController {
  private readonly storage: PanelCollapseStorage | undefined;
  navigationPanelCollapsed: boolean;
  workspacePanelCollapsed: boolean;

  constructor(private readonly host: ReactiveControllerHost, options: PanelCollapseControllerOptions = {}) {
    host.addController(this);
    this.storage = options.storage ?? browserPanelCollapseStorage();
    const stored = readStoredPanelCollapse(this.storage);
    this.navigationPanelCollapsed = stored.navigationPanelCollapsed ?? false;
    this.workspacePanelCollapsed = stored.workspacePanelCollapsed ?? false;
  }

  hostConnected(): void {
    return;
  }

  toggleNavigationPanel(): void {
    this.navigationPanelCollapsed = !this.navigationPanelCollapsed;
    this.persist();
    this.host.requestUpdate();
  }

  toggleWorkspacePanel(): void {
    this.workspacePanelCollapsed = !this.workspacePanelCollapsed;
    this.persist();
    this.host.requestUpdate();
  }

  expandNavigationPanel(): void {
    if (!this.navigationPanelCollapsed) return;
    this.navigationPanelCollapsed = false;
    this.persist();
    this.host.requestUpdate();
  }

  expandWorkspacePanel(): void {
    if (!this.workspacePanelCollapsed) return;
    this.workspacePanelCollapsed = false;
    this.persist();
    this.host.requestUpdate();
  }

  shellClass(mainView: AppState["mainView"]): string {
    return [
      "shell",
      mainViewClass(mainView),
      ...(this.navigationPanelCollapsed ? ["navigation-panel-collapsed"] : []),
      ...(this.workspacePanelCollapsed ? ["workspace-panel-collapsed"] : []),
    ].join(" ");
  }

  private persist(): void {
    writeStoredPanelCollapse(
      { navigationPanelCollapsed: this.navigationPanelCollapsed, workspacePanelCollapsed: this.workspacePanelCollapsed },
      this.storage,
    );
  }
}

export function mainViewClass(mainView: AppState["mainView"]): "navigation-view" | "chat-view" | "workspace-view" {
  if (mainView === "navigation") return "navigation-view";
  if (mainView === "chat") return "chat-view";
  return "workspace-view";
}

export function readStoredPanelCollapse(storage: PanelCollapseStorage | undefined = browserPanelCollapseStorage()): PanelCollapsePreferences {
  try {
    const raw = storage?.getItem(PANEL_COLLAPSE_STORAGE_KEY);
    if (raw === undefined || raw === null || raw === "") return {};
    const value: unknown = JSON.parse(raw);
    const parsed = parseStoredPanelCollapse(value);
    if (parsed === undefined) {
      storage?.removeItem(PANEL_COLLAPSE_STORAGE_KEY);
      return {};
    }
    return parsed;
  } catch {
    return {};
  }
}

export function writeStoredPanelCollapse(preferences: PanelCollapsePreferences, storage: PanelCollapseStorage | undefined = browserPanelCollapseStorage()): void {
  if (storage === undefined) return;
  try {
    const current = readStoredPanelCollapse(storage);
    const merged: PanelCollapsePreferences = { ...current, ...preferences };
    const envelope: StoredPanelCollapseEnvelope = { version: 1 };
    if (merged.navigationPanelCollapsed !== undefined) envelope.navigationPanelCollapsed = merged.navigationPanelCollapsed;
    if (merged.workspacePanelCollapsed !== undefined) envelope.workspacePanelCollapsed = merged.workspacePanelCollapsed;
    if (merged.navigationSections !== undefined) envelope.navigationSections = merged.navigationSections;
    if (merged.archivedSessionsExpanded !== undefined) envelope.archivedSessionsExpanded = merged.archivedSessionsExpanded;
    storage.setItem(PANEL_COLLAPSE_STORAGE_KEY, JSON.stringify(envelope));
  } catch {
    // Ignore localStorage quota/privacy errors; the collapse state still applies in memory for this tab.
  }
}

/** Returns undefined for a malformed envelope (not an object, wrong version, or non-boolean fields) so the caller can drop the stale key instead of trusting partial data. */
function parseStoredPanelCollapse(value: unknown): PanelCollapsePreferences | undefined {
  if (!isRecord(value) || value["version"] !== 1) return undefined;
  const preferences: PanelCollapsePreferences = {};
  for (const key of ["navigationPanelCollapsed", "workspacePanelCollapsed", "archivedSessionsExpanded"] as const) {
    const field = value[key];
    if (field === undefined) continue;
    if (typeof field !== "boolean") return undefined;
    preferences[key] = field;
  }
  const navigationSections = value["navigationSections"];
  if (navigationSections !== undefined) {
    if (!Array.isArray(navigationSections) || !navigationSections.every((section): section is string => typeof section === "string")) return undefined;
    preferences.navigationSections = navigationSections;
  }
  return preferences;
}

function browserPanelCollapseStorage(): PanelCollapseStorage | undefined {
  try {
    if (typeof window === "undefined") return undefined;
    return window.localStorage;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
