// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppAction } from "../../actions";
import type { PiWebConfigResponse, PiWebConfigValues } from "../../api";
import { COMPOSER_SEND_DESKTOP, COMPOSER_SEND_MOBILE } from "../../composerShortcuts";
import { SettingsShortcutsPanel } from "./SettingsShortcutsPanel";

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("settings-shortcuts-panel layout", () => {
  it("renders the shared frame, ordered notices, and composer actions without registered app actions", async () => {
    const panel = new SettingsShortcutsPanel();
    panel.configResponse = configResponse({ shortcuts: {} });
    panel.error = "Failed to load shortcut settings.";
    panel.savedMessage = "Shortcut settings saved.";
    panel.onReload = vi.fn();
    await mount(panel);

    const frame = frameRoot(panel);
    expect(frame.querySelector("h2")?.textContent).toBe("Keyboard shortcuts");
    expect(frame.querySelector(".description")?.textContent).toContain("Edit app shortcuts by action.");
    expect(frame.querySelector("code")?.textContent).toBe("mod+k");
    expect([...frame.querySelectorAll(".notice")].map((notice) => ({
      role: notice.getAttribute("role"),
      text: notice.textContent.trim(),
    }))).toEqual([
      { role: "alert", text: "Failed to load shortcut settings." },
      { role: "status", text: "Shortcut settings saved." },
    ]);
    button(frame, "Reload").click();
    expect(panel.onReload).toHaveBeenCalledOnce();
    expect(panel.renderRoot.querySelector(".config-path-card")?.textContent).toContain("/tmp/pi-web/config.json");
    expect([...panel.renderRoot.querySelectorAll("h3")].map((heading) => heading.textContent)).toContain("Chat composer");
    expect(row(panel, COMPOSER_SEND_DESKTOP).textContent).toContain("Send message — desktop");
    expect(row(panel, COMPOSER_SEND_MOBILE).textContent).toContain("Send message — touch or narrow screen");
    expect(panel.renderRoot.querySelectorAll("article")).toHaveLength(2);
    expect(panel.renderRoot.querySelector('input[type="radio"]')).toBeNull();
    expect(panel.renderRoot.textContent).not.toContain("No actions registered.");
  });

  it("renders the loading state without the old prompt-enter card", async () => {
    const panel = new SettingsShortcutsPanel();
    panel.loading = true;
    await mount(panel);

    expect(frameRoot(panel).querySelector("h2")?.textContent).toBe("Keyboard shortcuts");
    expect(button(frameRoot(panel), "Reload").disabled).toBe(true);
    expect(panel.renderRoot.querySelector(".loading-card")?.textContent).toBe("Loading shortcuts…");
    expect(panel.renderRoot.querySelector(".config-path-card")).toBeNull();
    expect(panel.renderRoot.querySelector(".prompt-enter-card")).toBeNull();
  });
});

describe("settings-shortcuts-panel shortcut row actions", () => {
  it("saves edited shortcuts, disables them with None, and resets overrides", async () => {
    const onSave = vi.fn<SaveHandler>();
    const panel = await panelWithShortcuts({ shortcuts: { "core:other": "mod+o" } }, onSave);
    await editShortcut(panel, "core:open-palette", " control + shift + p ");

    expect(row(panel, "core:open-palette").querySelector(".shortcut-status")?.textContent).toContain("Ctrl+Shift+P");
    expect(row(panel, "core:open-palette").textContent).toContain("Custom · Unsaved");
    await clickRow(panel, "core:open-palette", "Save");
    expect(onSave).toHaveBeenLastCalledWith({ shortcuts: { "core:other": "mod+o", "core:open-palette": "mod+shift+p" } });

    panel.configResponse = configResponse({ shortcuts: { "core:open-palette": "mod+shift+p", "core:other": "mod+o" } });
    await settle(panel);
    await clickRow(panel, "core:open-palette", "None");
    expect(onSave).toHaveBeenLastCalledWith({ shortcuts: { "core:open-palette": null, "core:other": "mod+o" } });

    panel.configResponse = configResponse({ shortcuts: { "core:open-palette": null, "core:other": "mod+o" } });
    await settle(panel);
    expect(row(panel, "core:open-palette").textContent).toContain("Disabled");
    await clickRow(panel, "core:open-palette", "Reset");
    expect(onSave).toHaveBeenLastCalledWith({ shortcuts: { "core:other": "mod+o" } });
    expect(onSave).toHaveBeenCalledTimes(3);
  });

  it.each(["Save", "None", "Reset"] as const)("migrates former action ids when using %s", async (operation) => {
    const onSave = vi.fn<SaveHandler>();
    const action = shortcutAction({ id: "git:view.git", shortcutAliases: ["core:view.git"], shortcut: "mod+3" });
    const panel = await panelWithShortcuts({ shortcuts: { "core:view.git": "mod+8", "core:other": "mod+o" } }, onSave, action);

    expect(input(panel, action.id).value).toBe("mod+8");
    expect(row(panel, action.id).querySelector(".shortcut-status")?.textContent).toContain("Ctrl+8");
    expect(row(panel, action.id).textContent).toContain("Custom");
    if (operation === "Save") await editShortcut(panel, action.id, "mod+9");
    await clickRow(panel, action.id, operation);

    expect(onSave).toHaveBeenCalledExactlyOnceWith({
      shortcuts: {
        "core:other": "mod+o",
        ...(operation === "Reset" ? {} : { "git:view.git": operation === "None" ? null : "mod+9" }),
      },
    });
  });
});

type SaveHandler = (config: PiWebConfigValues) => void | Promise<void>;

async function settle(panel: SettingsShortcutsPanel): Promise<void> {
  await panel.updateComplete;
  const frame = panel.renderRoot.querySelector("settings-panel-frame");
  if (frame === null) throw new Error("Expected settings panel frame");
  await frame.updateComplete;
}

async function mount(panel: SettingsShortcutsPanel): Promise<void> {
  document.body.append(panel);
  await settle(panel);
}

function frameRoot(panel: SettingsShortcutsPanel): ShadowRoot {
  const root = panel.renderRoot.querySelector("settings-panel-frame")?.shadowRoot;
  if (root == null) throw new Error("Expected settings panel frame shadow root");
  return root;
}

function input(panel: SettingsShortcutsPanel, actionId: string): HTMLInputElement {
  const result = [...panel.renderRoot.querySelectorAll("input")].find((element) => element.dataset["actionId"] === actionId);
  if (result === undefined) throw new Error(`Expected shortcut input for ${actionId}`);
  return result;
}

function row(panel: SettingsShortcutsPanel, actionId: string): HTMLElement {
  const result = input(panel, actionId).closest("article");
  if (result === null) throw new Error(`Expected shortcut row for ${actionId}`);
  return result;
}

function button(root: ParentNode, label: string): HTMLButtonElement {
  const result = [...root.querySelectorAll("button")].find((element) => element.textContent.trim() === label);
  if (result === undefined) throw new Error(`Expected button: ${label}`);
  return result;
}

async function clickRow(panel: SettingsShortcutsPanel, actionId: string, label: string): Promise<void> {
  const control = button(row(panel, actionId), label);
  expect(control.disabled).toBe(false);
  control.click();
  await settle(panel);
}

async function editShortcut(panel: SettingsShortcutsPanel, actionId: string, value: string): Promise<void> {
  const control = input(panel, actionId);
  control.value = value;
  control.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  await settle(panel);
}

async function panelWithShortcuts(config: PiWebConfigValues, onSave: SaveHandler, action = shortcutAction()): Promise<SettingsShortcutsPanel> {
  const panel = new SettingsShortcutsPanel();
  panel.actions = [action];
  panel.configResponse = configResponse(config);
  panel.onSave = onSave;
  await mount(panel);
  return panel;
}

function shortcutAction(patch: Partial<AppAction> = {}): AppAction {
  return {
    id: "core:open-palette",
    title: "Open palette",
    description: "Open the command palette.",
    shortcut: "mod+k",
    group: "Navigation",
    run: vi.fn(),
    ...patch,
  };
}

function configResponse(config: PiWebConfigValues): PiWebConfigResponse {
  return {
    path: "/tmp/pi-web/config.json",
    exists: true,
    config,
    effectiveConfig: config,
    envOverrides: { host: false, port: false, allowedHosts: false, spawnSessions: false, subsessions: false, askUser: false },
  };
}
