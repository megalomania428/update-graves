import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider, type FauxProviderHandle } from "@earendil-works/pi-ai";
import { AgentSession } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPiSessionManagerGateway } from "./piSessionManagerGateway.js";
import { PendingExtensionDialogStore } from "./pendingExtensionDialogStore.js";
import { PiSessionService } from "./piSessionService.js";
import { CapturingSessionEventHub, createTestModelRuntime, emptyArchiveStore } from "./piSessionService.testSupport.js";
import { SessionNotificationStore } from "./sessionNotificationStore.js";
import { SessionUnreadStore } from "./sessionUnreadStore.js";

/**
 * Fork, clone and tree fork after `/reload` and after failed session switches,
 * through a real pi `AgentSessionRuntime`: every prompt lands in the file of
 * the session it was sent to.
 */

const HANDOVER_WARNING = "notification handover failed during session replacement; the session switch goes on";

const WAIT_WARNING = "a session switch did not finish in time; opening the session it left without waiting";

const PROBE_KEY = "__piWebForkRebindProbe";

/**
 * A global extension: its command reports the argument through the extension
 * notification API, and the test hook can slow the shutdown of the replaced
 * session or park the start of the forked one while keeping its `ctx.ui`.
 */
const NOTIFY_PROBE_SOURCE = `
export default function (pi) {
  const hook = () => globalThis["${PROBE_KEY}"];
  pi.registerCommand("notify-probe", {
    description: "fork rebind acceptance probe",
    async handler(args, ctx) {
      ctx.ui.notify("probe " + args, "info");
    },
  });
  pi.on("session_shutdown", async (event) => {
    const delay = hook()?.shutdownDelayMs;
    if (event.reason === "fork" && delay !== undefined) await new Promise((resolve) => setTimeout(resolve, delay));
    if (event.reason === "fork") hook()?.afterShutdown?.();
  });
  pi.on("session_start", async (event, ctx) => {
    const current = hook();
    if (event.reason !== "fork" || (current?.gate === undefined && current?.during === undefined)) return;
    current.ui = ctx.ui;
    current.reached();
    await current.during?.();
    await current.gate;
  });
}
`;

interface ProbeHook {
  shutdownDelayMs?: number;
  /** Parks the `session_start` of a fork until it settles. */
  gate?: Promise<void>;
  /** Called once the replaced session finished its shutdown handlers: the switch handler comes next. */
  afterShutdown?: () => void;
  /** Awaited by the `session_start` of a fork, as an extension awaits a request of its own. */
  during?: () => Promise<unknown>;
  reached: () => void;
  /** The UI object the fork's extension kept at `session_start`. */
  ui?: { notify: (message: string, type?: string) => void };
}

interface SessionRef { id: string; cwd: string }

interface SessionFile { ref: SessionRef; path: string }

interface ForkedSession { id: string; path: string; name?: string | undefined }

interface FileEntry { id: string; parentId: string | null; type: string; role?: string; text?: string }

interface Harness {
  service: PiSessionService;
  gateway: ReturnType<typeof createPiSessionManagerGateway>;
  events: CapturingSessionEventHub;
  faux: FauxProviderHandle;
  store: SessionNotificationStore;
  unread: SessionUnreadStore;
  dialogs: PendingExtensionDialogStore;
  workspaceActivity: ReturnType<typeof workspaceActivityProbe>;
  cwd: string;
  /** Messages the service logged through `warn`, or through `info` for a logger without `warn`. */
  logged: string[];
  /** Messages the service logged through `info`, whatever the logger offers. */
  infoLogged: string[];
}

const tempDirs: string[] = [];
const services: PiSessionService[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  Reflect.deleteProperty(globalThis, PROBE_KEY);
  await Promise.all(services.splice(0).map((service) => service.dispose()));
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function workspaceActivityProbe() {
  return { applySessionStatus: vi.fn(), applySessionActivity: vi.fn(), removeSession: vi.fn(), reconcileSessionActivity: vi.fn() };
}

async function harness(
  options: { loggerWithWarn?: boolean; heartbeatIntervalMs?: number; sessionReplacementWaitMs?: number; subsessions?: boolean } = {},
): Promise<Harness> {
  // Isolate Pi's per-user resource discovery (~/.agents/skills et al.).
  vi.stubEnv("HOME", await tempDir("pi-web-fork-home-"));
  const agentDir = await tempDir("pi-web-fork-agent-");
  // A fork without messages picks its model anew: pin it to faux, whatever
  // provider keys the environment holds.
  await writeFile(join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "faux", defaultModel: "faux-1" }));
  await mkdir(join(agentDir, "extensions"), { recursive: true });
  await writeFile(join(agentDir, "extensions", "notify-probe.js"), NOTIFY_PROBE_SOURCE);
  const cwd = await tempDir("pi-web-fork-project-");
  const modelRuntime = await createTestModelRuntime();
  const faux = fauxProvider();
  modelRuntime.registerNativeProvider(faux.provider);
  await modelRuntime.refresh({ allowNetwork: false });
  const gateway = createPiSessionManagerGateway({ agentDir, env: {} });
  const events = new CapturingSessionEventHub();
  const store = new SessionNotificationStore();
  const unread = new SessionUnreadStore();
  const dialogs = new PendingExtensionDialogStore();
  const workspaceActivity = workspaceActivityProbe();
  const logged: string[] = [];
  const infoLogged: string[] = [];
  const logger = options.loggerWithWarn === false
    ? {
      info(_details: Record<string, unknown>, message: string) {
        logged.push(message);
        infoLogged.push(message);
      },
    }
    : {
      info(_details: Record<string, unknown>, message: string) {
        infoLogged.push(message);
      },
      warn(_details: Record<string, unknown>, message: string) {
        logged.push(message);
      },
    };
  const service = new PiSessionService(events, {
    agentDir,
    modelRuntime,
    sessionManager: gateway,
    archiveStore: emptyArchiveStore(),
    notificationStore: store,
    unreadStore: unread,
    pendingExtensionDialogStore: dialogs,
    workspaceActivity,
    heartbeatIntervalMs: options.heartbeatIntervalMs ?? 60_000,
    ...(options.sessionReplacementWaitMs === undefined ? {} : { sessionReplacementWaitMs: options.sessionReplacementWaitMs }),
    ...(options.subsessions === true ? { spawnTargets: { resolveSpawnTarget: () => Promise.resolve({ allowed: true as const, cwd }) } } : {}),
    logger,
  });
  services.push(service);
  return { service, gateway, events, faux, store, unread, dialogs, workspaceActivity, cwd, logged, infoLogged };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: unknown[] = content;
  return parts.map((part) => {
    if (!isRecord(part)) return "";
    const text = part["text"];
    return typeof text === "string" ? text : "";
  }).join("");
}

async function fileEntries(path: string): Promise<FileEntry[]> {
  const entries: FileEntry[] = [];
  for (const line of (await readFile(path, "utf8")).split("\n")) {
    if (line.trim() === "") continue;
    const entry: unknown = JSON.parse(line);
    if (!isRecord(entry)) continue;
    const id = entry["id"];
    const parentId = entry["parentId"];
    const type = entry["type"];
    if (typeof id !== "string" || typeof type !== "string") continue;
    const base = { id, parentId: typeof parentId === "string" ? parentId : null, type };
    const message = entry["message"];
    if (type !== "message" || !isRecord(message)) {
      entries.push(base);
      continue;
    }
    const role = message["role"];
    entries.push({ ...base, role: typeof role === "string" ? role : "", text: contentText(message["content"]) });
  }
  return entries;
}

function textsOf(entries: FileEntry[]): string[] {
  return entries.flatMap((entry) => entry.type === "message" && entry.text !== undefined ? [entry.text] : []);
}

async function messageTexts(path: string): Promise<string[]> {
  return textsOf(await fileEntries(path));
}

/** The nearest `message` ancestor of an entry, skipping metadata entries such as names and model changes. */
function previousMessageId(entries: FileEntry[], entry: FileEntry): string | null {
  const byId = new Map(entries.map((candidate) => [candidate.id, candidate]));
  let parentId = entry.parentId;
  while (parentId !== null) {
    const parent = byId.get(parentId);
    if (parent === undefined) return null;
    if (parent.type === "message") return parent.id;
    parentId = parent.parentId;
  }
  return null;
}

function lastMessageId(entries: FileEntry[]): string | null {
  return entries.filter((entry) => entry.type === "message").at(-1)?.id ?? null;
}

async function promptAndWait(h: Harness, file: SessionFile, text: string): Promise<void> {
  const reply = `reply to ${text}`;
  h.faux.appendResponses([fauxAssistantMessage(reply)]);
  await h.service.prompt(file.ref, text);
  await vi.waitFor(async () => {
    expect(await messageTexts(file.path)).toContain(reply);
    const status = await h.service.status(file.ref);
    expect(status.isStreaming).toBe(false);
    expect(status.pendingMessageCount).toBe(0);
  }, { timeout: 10_000, interval: 50 });
}

/** A session with two answered prompts: `first` and `second`. */
async function seededSession(h: Harness): Promise<SessionFile> {
  const session = await h.service.start(h.cwd, { initialModel: h.faux.getModel() });
  const file = { ref: { id: session.id, cwd: h.cwd }, path: session.path };
  await promptAndWait(h, file, "first");
  await promptAndWait(h, file, "second");
  return file;
}

async function reload(h: Harness, ref: SessionRef): Promise<void> {
  await expect(h.service.runCommand(ref, "/reload")).resolves.toMatchObject({ type: "done" });
}

/** Opens `/fork` and returns the respond arguments for the user message with the given text. */
async function forkSelection(h: Harness, ref: SessionRef, text: string): Promise<{ requestId: string; value: string }> {
  const select = await h.service.runCommand(ref, "/fork");
  if (select.type !== "select") throw new Error(`expected a fork selector, got ${select.type}`);
  const option = select.options.find((candidate) => candidate.label === text);
  if (option === undefined) throw new Error(`no fork option for ${text}`);
  return { requestId: select.requestId, value: option.value };
}

/** `/fork` from the user message with the given text, answered like the browser does. */
async function forkCommand(h: Harness, ref: SessionRef, text: string): Promise<ForkedSession> {
  const selection = await forkSelection(h, ref, text);
  const result = await h.service.respondToCommand(ref, selection.requestId, selection.value);
  if (result.type !== "done" || result.session === undefined) throw new Error(`fork did not finish: ${JSON.stringify(result)}`);
  return result.session;
}

async function cloneCommand(h: Harness, ref: SessionRef): Promise<ForkedSession> {
  const result = await h.service.runCommand(ref, "/clone");
  if (result.type !== "done" || result.session === undefined) throw new Error(`clone did not finish: ${JSON.stringify(result)}`);
  return result.session;
}

/** The arguments of a `tree/fork` request from the user message with the given text. */
async function treeSelection(h: Harness, file: SessionFile, text: string): Promise<{ entryId: string; expectedLeafId: string | null }> {
  const tree = await h.service.runCommand(file.ref, "/tree");
  if (tree.type !== "tree") throw new Error(`expected a tree, got ${tree.type}`);
  const target = (await fileEntries(file.path)).find((entry) => entry.role === "user" && entry.text === text);
  if (target === undefined) throw new Error(`no user entry ${text}`);
  return { entryId: target.id, expectedLeafId: tree.tree.activeLeafId };
}

async function treeFork(h: Harness, file: SessionFile, text: string): Promise<ForkedSession> {
  const result = await h.service.forkFromTree(file.ref, await treeSelection(h, file, text));
  if (result.cancelled) throw new Error("tree fork was cancelled");
  return result.session;
}

/** Makes the unread cleanup of the session switch fail once for the given session. */
function failUnreadCleanupOnce(h: Harness, sessionId: string): void {
  const forget = h.unread.forgetSession.bind(h.unread);
  let failed = false;
  vi.spyOn(h.unread, "forgetSession").mockImplementation((id, cwd) => {
    if (!failed && id === sessionId) {
      failed = true;
      throw new Error("injected unread failure");
    }
    return forget(id, cwd);
  });
}

/**
 * Makes the closing of the extension dialogs of the replaced session fail once.
 * It is armed after the session's shutdown, so only the switch handler hits it.
 */
function failDialogCloseOnce(h: Harness, sessionId: string, probe: ProbeHook): void {
  const pending = h.dialogs.pendingDialogs.bind(h.dialogs);
  let armed = false;
  probe.afterShutdown = () => {
    armed = true;
  };
  vi.spyOn(h.dialogs, "pendingDialogs").mockImplementation((id) => {
    if (armed && id === sessionId) {
      armed = false;
      throw new Error("injected dialog failure");
    }
    return pending(id);
  });
}

/**
 * Makes `bindRuntime` fail once when the switch handler calls it for the new
 * session. The failure comes before the runtime leaves the old id.
 */
function failRuntimeBindingOnce(h: Harness): void {
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- the method is private; the test reaches it to inject the failure.
  const internals = h.service as unknown as { bindRuntime: (active: unknown, session?: unknown) => void };
  const bind = internals.bindRuntime.bind(h.service);
  let failed = false;
  vi.spyOn(internals, "bindRuntime").mockImplementation((active, session) => {
    if (!failed && session !== undefined) {
      failed = true;
      throw new Error("injected runtime bind failure");
    }
    bind(active, session);
  });
}

/** Makes the extension binding of the next session that binds fail; that is the fork's. */
function failExtensionBindingOnce(): void {
  vi.spyOn(AgentSession.prototype, "bindExtensions").mockImplementationOnce(() => Promise.reject(new Error("injected bind failure")));
}

/** Records the id of the session the switch moves to, which a failed switch gives no other way to learn. */
function captureSwitchTarget(h: Harness): () => string {
  const begin = h.store.beginReplacement.bind(h.store);
  let target = "";
  vi.spyOn(h.store, "beginReplacement").mockImplementation((generation, identity) => {
    target = identity.sessionId;
    return begin(generation, identity);
  });
  return () => target;
}

function installProbe(hook: Partial<ProbeHook> = {}): ProbeHook {
  const probe: ProbeHook = { reached: () => undefined, ...hook };
  Reflect.set(globalThis, PROBE_KEY, probe);
  return probe;
}

interface Deferred { promise: Promise<void>; resolve: () => void }

function deferred(): Deferred {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** A probe that parks the fork's `session_start` until `release` is called. */
function installGate(): { probe: ProbeHook; reached: Promise<void>; release: () => void } {
  const gate = deferred();
  const reached = deferred();
  return { probe: installProbe({ gate: gate.promise, reached: reached.resolve }), reached: reached.promise, release: gate.resolve };
}

async function childPath(h: Harness, ref: SessionRef): Promise<string> {
  const match = await h.gateway.resolveSessionFile(ref.cwd, ref.id);
  if (match === undefined) throw new Error(`no file for ${ref.id}`);
  return match.path;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Runs the probe command in a session and waits until its notification reaches that session's inbox. */
async function expectNotificationDelivered(h: Harness, ref: SessionRef, text: string): Promise<void> {
  await expect(h.service.runCommand(ref, `/notify-probe ${text}`)).resolves.toMatchObject({ type: "done" });
  await vi.waitFor(() => {
    expect(h.service.notificationInbox(ref).notifications.map((entry) => entry.message)).toContain(`probe ${text}`);
  }, { timeout: 10_000, interval: 50 });
}

/** The UI object the extension kept from the fork's `session_start` delivers to the fork's inbox. */
async function expectKeptUiDelivered(h: Harness, probe: ProbeHook, fork: SessionRef, text: string): Promise<void> {
  if (probe.ui === undefined) throw new Error("the extension kept no UI object");
  probe.ui.notify(text, "info");
  await vi.waitFor(() => {
    expect(h.service.notificationInbox(fork).notifications.map((entry) => entry.message)).toContain(text);
  }, { timeout: 10_000, interval: 50 });
}

/**
 * Prompts the fork and then the original: each file holds only its own branch
 * and the extensions of both deliver notifications to their own inbox.
 * `originalBefore` is the original file as it was before the fork.
 */
async function expectIndependentSessions(
  h: Harness,
  original: SessionFile,
  originalBefore: FileEntry[],
  fork: ForkedSession,
  forkBase: string[],
): Promise<void> {
  const forkFile = { ref: { id: fork.id, cwd: h.cwd }, path: fork.path };
  expect(fork.id).not.toBe(original.ref.id);
  expect(fork.path).not.toBe(original.path);
  expect(await messageTexts(fork.path)).toEqual(forkBase);
  // The fork must not alter the original file: compare with its state before the fork.
  expect(await fileEntries(original.path)).toEqual(originalBefore);
  const forkBefore = await fileEntries(fork.path);
  await promptAndWait(h, forkFile, "fork question");
  await promptAndWait(h, original, "original question");
  const originalAfter = await fileEntries(original.path);
  const forkAfter = await fileEntries(fork.path);
  expect(textsOf(forkAfter)).toEqual([...forkBase, "fork question", "reply to fork question"]);
  expect(textsOf(originalAfter)).toEqual([...textsOf(originalBefore), "original question", "reply to original question"]);
  const forkQuestion = forkAfter.find((entry) => entry.role === "user" && entry.text === "fork question");
  const originalQuestion = originalAfter.find((entry) => entry.role === "user" && entry.text === "original question");
  if (forkQuestion === undefined || originalQuestion === undefined) throw new Error("a prompt is missing from its own file");
  expect(previousMessageId(forkAfter, forkQuestion)).toBe(lastMessageId(forkBefore));
  expect(previousMessageId(originalAfter, originalQuestion)).toBe(lastMessageId(originalBefore));
  await expectNotificationDelivered(h, forkFile.ref, "from fork");
  await expectNotificationDelivered(h, original.ref, "from original");
  expect(h.service.notificationInbox(original.ref).notifications.map((entry) => entry.message)).not.toContain("probe from fork");
}

/**
 * After a failed switch the fork file is a separate session in the list and a
 * prompt to the original id continues the original file only. Returns the fork.
 */
async function expectOriginalKept(h: Harness, original: SessionFile, seeded: string[], forkTexts: string[]): Promise<SessionFile> {
  const others = (await h.gateway.list(h.cwd)).filter((entry) => entry.id !== original.ref.id);
  expect(others).toHaveLength(1);
  const forkPath = others[0]?.path ?? "";
  expect(forkPath).not.toBe(original.path);
  expect(await messageTexts(forkPath)).toEqual(forkTexts);
  const originalBefore = await fileEntries(original.path);
  await promptAndWait(h, original, "after failure");
  const originalAfter = await fileEntries(original.path);
  expect(textsOf(originalAfter)).toEqual([...seeded, "after failure", "reply to after failure"]);
  const question = originalAfter.find((entry) => entry.role === "user" && entry.text === "after failure");
  if (question === undefined) throw new Error("the prompt is missing from the original file");
  expect(previousMessageId(originalAfter, question)).toBe(lastMessageId(originalBefore));
  expect(await messageTexts(forkPath)).toEqual(forkTexts);
  return { ref: { id: others[0]?.id ?? "", cwd: h.cwd }, path: forkPath };
}

/**
 * The fork of a failed switch is opened from its file with its extensions
 * bound: they deliver notifications to its inbox and its prompt lands in its file.
 */
async function expectForkReopenedFromFile(h: Harness, fork: SessionFile, forkTexts: string[]): Promise<void> {
  await expectNotificationDelivered(h, fork.ref, "from reopened fork");
  await promptAndWait(h, fork, "fork question");
  expect(await messageTexts(fork.path)).toEqual([...forkTexts, "fork question", "reply to fork question"]);
}

type SwitchPath = "fork" | "clone" | "tree";

const SWITCH_PATHS: SwitchPath[] = ["fork", "clone", "tree"];

/** Texts of the fork a successful switch of the given kind leaves. */
function switchedTexts(path: SwitchPath): string[] {
  return path === "clone" ? ["first", "reply to first", "second", "reply to second"] : ["first", "reply to first"];
}

async function successfulSwitch(h: Harness, original: SessionFile, path: SwitchPath): Promise<ForkedSession> {
  if (path === "fork") return forkCommand(h, original.ref, "second");
  if (path === "clone") return cloneCommand(h, original.ref);
  return treeFork(h, original, "second");
}

/** Fails the extension binding of the next session after its `session_start` ran. */
function failExtensionBindingLateOnce(): void {
  const bind = Reflect.get(AgentSession.prototype, "bindExtensions");
  vi.spyOn(AgentSession.prototype, "bindExtensions").mockImplementationOnce(async function (this: AgentSession, ...args) {
    await Reflect.apply(bind, this, args);
    throw new Error("injected late bind failure");
  });
}

/**
 * From the fork's `session_start`, opens the original once the wait limit has
 * passed and keeps its run going until `release`, so it works when the switch ends.
 */
function keepOriginalWorking(h: Harness, original: SessionFile): { probe: ProbeHook; release: () => void; finished: () => Promise<unknown> } {
  const started = deferred();
  const hold = deferred();
  let sent: Promise<unknown> = Promise.resolve();
  const probe = installProbe({
    during: async () => {
      await h.service.status(original.ref);
      h.faux.appendResponses([async () => {
        started.resolve();
        await hold.promise;
        return fauxAssistantMessage("held reply");
      }]);
      sent = h.service.prompt(original.ref, "while switching");
      await started.promise;
    },
  });
  return { probe, release: hold.resolve, finished: () => sent };
}

/** Activity updates published for a session id so far. */
function activityUpdates(h: Harness, sessionId: string): { phase: string; label: string }[] {
  return h.events.sessionEvents.flatMap((entry) => (
    entry.sessionId === sessionId && entry.event.type === "activity.update" ? [entry.event.activity] : []
  ));
}

/**
 * The original, reopened and working when the switch ended, keeps its activity:
 * the switch publishes no "idle" after its prompt and drops no workspace record.
 */
async function expectOriginalStillWorking(
  h: Harness,
  original: SessionFile,
  published: number,
  release: () => void,
  finished: () => Promise<unknown>,
): Promise<void> {
  expect((await h.service.status(original.ref)).isStreaming).toBe(true);
  const labels = activityUpdates(h, original.ref.id).slice(published).map((activity) => activity.label);
  expect(labels).toContain("prompt accepted");
  expect(labels.slice(labels.indexOf("prompt accepted"))).not.toContain("idle");
  expect(h.workspaceActivity.removeSession).not.toHaveBeenCalledWith(original.ref.id, expect.any(String));
  release();
  await finished();
  await vi.waitFor(async () => {
    expect(await messageTexts(original.path)).toContain("held reply");
    expect((await h.service.status(original.ref)).isStreaming).toBe(false);
  }, { timeout: 10_000, interval: 50 });
}

/** Starts a switch of the given kind that fails after pi moved the runtime, and returns the fork's expected texts. */
async function failingSwitch(h: Harness, original: SessionFile, path: SwitchPath, inject: () => void, message: string): Promise<string[]> {
  if (path === "fork") {
    const selection = await forkSelection(h, original.ref, "second");
    inject();
    await expect(h.service.respondToCommand(original.ref, selection.requestId, selection.value)).rejects.toThrow(message);
    return ["first", "reply to first"];
  }
  if (path === "clone") {
    inject();
    await expect(h.service.runCommand(original.ref, "/clone")).rejects.toThrow(message);
    return ["first", "reply to first", "second", "reply to second"];
  }
  const request = await treeSelection(h, original, "second");
  inject();
  await expect(h.service.forkFromTree(original.ref, request)).rejects.toThrow(message);
  return ["first", "reply to first"];
}

/** The id of the original must not stay active for its clients once the switch failed. */
function expectOriginalActivityCleared(h: Harness, originalId: string): void {
  const updates = h.events.sessionEvents.filter((entry) => entry.sessionId === originalId && entry.event.type === "activity.update");
  expect(updates.some((entry) => entry.event.type === "activity.update" && entry.event.activity.phase === "active")).toBe(true);
  expect(updates.at(-1)?.event).toMatchObject({ type: "activity.update", activity: { phase: "idle" } });
  expect(h.workspaceActivity.removeSession).toHaveBeenCalledWith(originalId, expect.any(String));
}

describe("session replacement after /reload", { timeout: 60_000 }, () => {
  it("forks with /fork after /reload", async () => {
    const h = await harness();
    const original = await seededSession(h);
    const seeded = await messageTexts(original.path);
    await reload(h, original.ref);
    const originalBefore = await fileEntries(original.path);
    const fork = await forkCommand(h, original.ref, "second");
    expect(fork.name).toBe("first — Fork 1");
    expect(await messageTexts(original.path)).toEqual(seeded);
    await expectIndependentSessions(h, original, originalBefore, fork, ["first", "reply to first"]);
  });

  it("clones with /clone after /reload", async () => {
    const h = await harness();
    const original = await seededSession(h);
    await reload(h, original.ref);
    const originalBefore = await fileEntries(original.path);
    const clone = await cloneCommand(h, original.ref);
    expect(clone.name).toBe("first — Copy 1");
    await expectIndependentSessions(h, original, originalBefore, clone, ["first", "reply to first", "second", "reply to second"]);
  });

  it("forks from /tree after /reload", async () => {
    const h = await harness();
    const original = await seededSession(h);
    await reload(h, original.ref);
    const originalBefore = await fileEntries(original.path);
    const fork = await treeFork(h, original, "second");
    expect(fork.name).toBe("first — Fork 1");
    await expectIndependentSessions(h, original, originalBefore, fork, ["first", "reply to first"]);
  });

  it("forks after two /reload commands in a row", async () => {
    const h = await harness();
    const original = await seededSession(h);
    await reload(h, original.ref);
    await reload(h, original.ref);
    const originalBefore = await fileEntries(original.path);
    const fork = await forkCommand(h, original.ref, "second");
    expect(fork.name).toBe("first — Fork 1");
    await expectIndependentSessions(h, original, originalBefore, fork, ["first", "reply to first"]);
  });

  it("forks a fork that was reloaded after its own fork", async () => {
    const h = await harness();
    const original = await seededSession(h);
    await reload(h, original.ref);
    const firstFork = await forkCommand(h, original.ref, "second");
    const firstForkFile = { ref: { id: firstFork.id, cwd: h.cwd }, path: firstFork.path };
    await promptAndWait(h, firstForkFile, "fork question");
    await reload(h, firstForkFile.ref);
    const firstForkBefore = await fileEntries(firstForkFile.path);
    const secondFork = await forkCommand(h, firstForkFile.ref, "fork question");
    expect(secondFork.name).toMatch(/^first — Fork \d+$/);
    expect(secondFork.name).not.toBe(firstFork.name);
    await expectIndependentSessions(h, firstForkFile, firstForkBefore, secondFork, ["first", "reply to first"]);
  });

  it("finishes the fork with a fresh notification registration when the handover cannot begin", async () => {
    const h = await harness();
    const original = await seededSession(h);
    await reload(h, original.ref);
    const originalBefore = await fileEntries(original.path);
    vi.spyOn(h.store, "beginReplacement").mockImplementationOnce(() => {
      throw new Error("injected handover failure");
    });
    const probe = installProbe({ during: () => Promise.resolve() });
    const fork = await forkCommand(h, original.ref, "second");
    expect(fork.name).toBe("first — Fork 1");
    expect(h.logged).toContain(HANDOVER_WARNING);
    await expectKeptUiDelivered(h, probe, { id: fork.id, cwd: h.cwd }, "kept ui after begin failure");
    await expectIndependentSessions(h, original, originalBefore, fork, ["first", "reply to first"]);
  });

  it("finishes the fork when the handover cannot be committed, logging through info without warn", async () => {
    const h = await harness({ loggerWithWarn: false });
    const original = await seededSession(h);
    await reload(h, original.ref);
    const originalBefore = await fileEntries(original.path);
    vi.spyOn(h.store, "commitReplacement").mockImplementationOnce(() => {
      throw new Error("injected commit failure");
    });
    const probe = installProbe({ during: () => Promise.resolve() });
    const fork = await forkCommand(h, original.ref, "second");
    expect(fork.name).toBe("first — Fork 1");
    expect(h.logged).toContain(HANDOVER_WARNING);
    await expectKeptUiDelivered(h, probe, { id: fork.id, cwd: h.cwd }, "kept ui after commit failure");
    await expectIndependentSessions(h, original, originalBefore, fork, ["first", "reply to first"]);
  });
});

describe("a request to the original id during the switch", { timeout: 60_000 }, () => {
  it("opens the original after the switch and keeps the fork's extension notifications", async () => {
    const h = await harness();
    const original = await seededSession(h);
    await reload(h, original.ref);
    const originalBefore = await fileEntries(original.path);
    const { probe, reached, release } = installGate();
    const selection = await forkSelection(h, original.ref, "second");
    const forking = h.service.respondToCommand(original.ref, selection.requestId, selection.value);
    // A fork that fails before `session_start` never reaches the gate.
    await Promise.race([reached, forking.then(() => undefined, () => undefined)]);
    const reopened = h.service.status(original.ref);
    // Time for a request that does not wait for the switch to open the original now.
    await Promise.race([reopened.catch(() => undefined), sleep(300)]);
    release();
    const result = await forking;
    if (result.type !== "done" || result.session === undefined) throw new Error(`fork did not finish: ${JSON.stringify(result)}`);
    await expect(reopened).resolves.toMatchObject({ sessionId: original.ref.id });
    // The extension kept `ctx.ui` from the fork's `session_start`.
    probe.ui?.notify("probe from kept ui", "info");
    await vi.waitFor(() => {
      const inbox = h.service.notificationInbox({ id: result.session?.id ?? "", cwd: h.cwd });
      expect(inbox.notifications.map((entry) => entry.message)).toContain("probe from kept ui");
    }, { timeout: 10_000, interval: 50 });
    expect(h.service.notificationInbox(original.ref).notifications.map((entry) => entry.message)).not.toContain("probe from kept ui");
    expect(h.logged).not.toContain(HANDOVER_WARNING);
    await expectIndependentSessions(h, original, originalBefore, result.session, ["first", "reply to first"]);
  });

  it("opens the original from its file when the switch fails, without failing the request", async () => {
    const h = await harness();
    const original = await seededSession(h);
    const seeded = await messageTexts(original.path);
    await reload(h, original.ref);
    const reached = deferred();
    const gate = deferred();
    vi.spyOn(AgentSession.prototype, "bindExtensions").mockImplementationOnce(async () => {
      reached.resolve();
      await gate.promise;
      throw new Error("injected bind failure");
    });
    const selection = await forkSelection(h, original.ref, "second");
    const forking = h.service.respondToCommand(original.ref, selection.requestId, selection.value);
    const failure = expect(forking).rejects.toThrow("injected bind failure");
    await Promise.race([reached.promise, forking.then(() => undefined, () => undefined)]);
    const reopened = h.service.status(original.ref);
    await Promise.race([reopened.catch(() => undefined), sleep(300)]);
    gate.resolve();
    await failure;
    await expect(reopened).resolves.toMatchObject({ sessionId: original.ref.id });
    const fork = await expectOriginalKept(h, original, seeded, ["first", "reply to first"]);
    await expectForkReopenedFromFile(h, fork, ["first", "reply to first"]);
  });
});

/** How many completion notices of subsessions a session file holds. */
async function subsessionNoticeCount(path: string): Promise<number> {
  return (await readFile(path, "utf8")).split("\n").filter((line) => line.includes('"customType":"subsession.completion"')).length;
}

describe("a subsession that finishes while its parent switches sessions", { timeout: 60_000 }, () => {
  it("delivers the notice to the original opened from its file and keeps the fork's kept ui", { timeout: 30_000 }, async () => {
    // The heartbeat re-checks the child, as the status events of a fast run may miss its end.
    const h = await harness({ subsessions: true, heartbeatIntervalMs: 50 });
    const original = await seededSession(h);
    // The child's first run ends with a notice to the parent, which answers it.
    h.faux.appendResponses([fauxAssistantMessage("child first"), fauxAssistantMessage("parent first")]);
    const child = await h.service.spawnSubsession({
      spawningCwd: h.cwd,
      parentSessionId: original.ref.id,
      parentSessionFile: original.path,
      prompt: "child task",
    });
    const childRef = { id: child.sessionId, cwd: h.cwd };
    await vi.waitFor(async () => {
      expect(await subsessionNoticeCount(original.path)).toBe(1);
      expect((await h.service.status(original.ref)).isStreaming).toBe(false);
    }, { timeout: 10_000, interval: 50 });
    await reload(h, original.ref);
    const { probe, reached, release } = installGate();
    const selection = await forkSelection(h, original.ref, "second");
    const forking = h.service.respondToCommand(original.ref, selection.requestId, selection.value);
    await Promise.race([reached, forking.then(() => undefined, () => undefined)]);
    // The second run ends while the fork's extensions are still being bound.
    h.faux.appendResponses([fauxAssistantMessage("child second"), fauxAssistantMessage("parent second")]);
    await h.service.prompt(childRef, "more work");
    await vi.waitFor(async () => {
      expect(await messageTexts(await childPath(h, childRef))).toContain("child second");
    }, { timeout: 10_000, interval: 50 });
    // The notice waits for the held switch instead of opening the original meanwhile.
    await sleep(300);
    expect(await subsessionNoticeCount(original.path)).toBe(1);
    release();
    const result = await forking;
    if (result.type !== "done" || result.session === undefined) throw new Error(`fork did not finish: ${JSON.stringify(result)}`);
    await vi.waitFor(async () => {
      expect(await subsessionNoticeCount(original.path)).toBe(2);
      expect(await messageTexts(original.path)).toContain("parent second");
    }, { timeout: 10_000, interval: 50 });
    expect(h.infoLogged).not.toContain("failed to notify parent of subsession completion");
    // The original id leads to the original, not to the runtime of the fork.
    await expect(h.service.status(original.ref)).resolves.toMatchObject({ sessionId: original.ref.id });
    expect(result.session.id).not.toBe(original.ref.id);
    // The extension kept `ctx.ui` from the fork's `session_start`.
    probe.ui?.notify("probe from kept ui", "info");
    await vi.waitFor(() => {
      const inbox = h.service.notificationInbox({ id: result.session?.id ?? "", cwd: h.cwd });
      expect(inbox.notifications.map((entry) => entry.message)).toContain("probe from kept ui");
    }, { timeout: 10_000, interval: 50 });
  });
});

/** Starts a switch of the given kind from the user message `text` and returns its outcome without awaiting it. */
async function startSwitch(h: Harness, file: SessionFile, path: SwitchPath, text: string): Promise<{ done: Promise<ForkedSession> }> {
  if (path === "clone") return { done: cloneCommand(h, file.ref) };
  if (path === "tree") {
    const selection = await treeSelection(h, file, text);
    return {
      done: h.service.forkFromTree(file.ref, selection).then((result) => {
        if (result.cancelled) throw new Error("tree fork was cancelled");
        return result.session;
      }),
    };
  }
  const selection = await forkSelection(h, file.ref, text);
  return {
    done: h.service.respondToCommand(file.ref, selection.requestId, selection.value).then((result) => {
      if (result.type !== "done" || result.session === undefined) throw new Error(`fork did not finish: ${JSON.stringify(result)}`);
      return result.session;
    }),
  };
}

/** Waits until the parent holds `count` completion notices and has answered them. */
async function parentSettled(h: Harness, parent: SessionFile, count: number): Promise<void> {
  await vi.waitFor(async () => {
    expect(await subsessionNoticeCount(parent.path)).toBe(count);
    const status = await h.service.status(parent.ref);
    expect(status.isStreaming).toBe(false);
    expect(status.pendingMessageCount).toBe(0);
  }, { timeout: 10_000, interval: 50 });
}

/** A tracked child that ran twice (`child task`, `more work`) while its parent answered both notices. */
async function twiceRunChild(h: Harness, parent: SessionFile): Promise<SessionFile> {
  const before = await subsessionNoticeCount(parent.path);
  h.faux.appendResponses([fauxAssistantMessage("child first"), fauxAssistantMessage("parent first")]);
  const spawned = await h.service.spawnSubsession({
    spawningCwd: h.cwd,
    parentSessionId: parent.ref.id,
    parentSessionFile: parent.path,
    prompt: "child task",
  });
  const ref = { id: spawned.sessionId, cwd: h.cwd };
  await parentSettled(h, parent, before + 1);
  h.faux.appendResponses([fauxAssistantMessage("child second"), fauxAssistantMessage("parent second")]);
  await h.service.prompt(ref, "more work");
  await parentSettled(h, parent, before + 2);
  return { ref, path: await childPath(h, ref) };
}

/** Counts how often a session file is opened through the session manager gateway. */
function countOpens(h: Harness, path: string): () => number {
  const open = h.gateway.open.bind(h.gateway);
  let count = 0;
  vi.spyOn(h.gateway, "open").mockImplementation((file) => {
    if (file === path) count += 1;
    return open(file);
  });
  return () => count;
}

describe("the parent inspecting a subsession that switches sessions", { timeout: 60_000 }, () => {
  for (const path of SWITCH_PATHS) {
    it(`waits for /${path} of the subsession in check and read, and keeps the fork's notifications`, { timeout: 30_000 }, async () => {
      const h = await harness({ subsessions: true, heartbeatIntervalMs: 50 });
      const parent = await seededSession(h);
      const child = await twiceRunChild(h, parent);
      const childTexts = await messageTexts(child.path);
      await reload(h, child.ref);
      const { probe, reached, release } = installGate();
      const switching = await startSwitch(h, child, path, "more work");
      await Promise.race([reached, switching.done.then(() => undefined, () => undefined)]);
      let settled = 0;
      const check = h.service.checkSubsession(parent.ref.id, child.ref.id, parent.path).finally(() => { settled += 1; });
      const read = h.service.readSubsession(parent.ref.id, child.ref.id, {}, parent.path).finally(() => { settled += 1; });
      await sleep(300);
      expect(settled).toBe(0);
      release();
      const fork = await switching.done;
      await expect(check).resolves.toMatchObject({ sessionId: child.ref.id });
      await expect(read).resolves.toMatchObject({ sessionId: child.ref.id });
      expect(h.logged).not.toContain(HANDOVER_WARNING);
      await expectKeptUiDelivered(h, probe, { id: fork.id, cwd: h.cwd }, "kept ui after check and read");
      expect(await messageTexts(child.path)).toEqual(childTexts);
    });

    it(`goes on without waiting once the limit passed during /${path} of the subsession, and keeps the fork's notifications`, { timeout: 30_000 }, async () => {
      const h = await harness({ subsessions: true, heartbeatIntervalMs: 50, sessionReplacementWaitMs: 300 });
      const parent = await seededSession(h);
      const child = await twiceRunChild(h, parent);
      await reload(h, child.ref);
      const { probe, reached, release } = installGate();
      const switching = await startSwitch(h, child, path, "more work");
      await Promise.race([reached, switching.done.then(() => undefined, () => undefined)]);
      // The switch is still held: only the limit lets these calls through.
      await expect(h.service.checkSubsession(parent.ref.id, child.ref.id, parent.path)).resolves.toMatchObject({ sessionId: child.ref.id });
      await expect(h.service.readSubsession(parent.ref.id, child.ref.id, {}, parent.path)).resolves.toMatchObject({ sessionId: child.ref.id });
      expect(h.logged).toContain(WAIT_WARNING);
      release();
      const fork = await switching.done;
      await expectKeptUiDelivered(h, probe, { id: fork.id, cwd: h.cwd }, "kept ui after the wait limit");
    });
  }
});

describe("subsessions that finish while their parent switches sessions", { timeout: 60_000 }, () => {
  it("opens the original once for two notices and keeps the fork's notifications", { timeout: 30_000 }, async () => {
    const h = await harness({ subsessions: true, heartbeatIntervalMs: 50 });
    const original = await seededSession(h);
    const first = await twiceRunChild(h, original);
    const second = await twiceRunChild(h, original);
    // Both children run again while the parent's switch is held; any answer works.
    await reload(h, original.ref);
    const { probe, reached, release } = installGate();
    const opens = countOpens(h, original.path);
    const switching = await startSwitch(h, original, "fork", "second");
    await Promise.race([reached, switching.done.then(() => undefined, () => undefined)]);
    h.faux.appendResponses(Array.from({ length: 8 }, (_, index) => fauxAssistantMessage(`answer ${String(index)}`)));
    await h.service.prompt(first.ref, "again one");
    await h.service.prompt(second.ref, "again two");
    await vi.waitFor(async () => {
      expect(await messageTexts(first.path)).toContain("again one");
      expect(await messageTexts(second.path)).toContain("again two");
    }, { timeout: 10_000, interval: 50 });
    await sleep(300);
    expect(await subsessionNoticeCount(original.path)).toBe(4);
    expect(opens()).toBe(0);
    release();
    const fork = await switching.done;
    await vi.waitFor(async () => {
      expect(await subsessionNoticeCount(original.path)).toBe(6);
    }, { timeout: 10_000, interval: 50 });
    expect(opens()).toBe(1);
    expect(h.infoLogged).not.toContain("failed to notify parent of subsession completion");
    expect(h.logged).not.toContain(HANDOVER_WARNING);
    await expectKeptUiDelivered(h, probe, { id: fork.id, cwd: h.cwd }, "kept ui after two notices");
  });

  it("goes on without waiting once the limit passed, and keeps the fork's notifications", { timeout: 30_000 }, async () => {
    const h = await harness({ subsessions: true, heartbeatIntervalMs: 50, sessionReplacementWaitMs: 300 });
    const original = await seededSession(h);
    const child = await twiceRunChild(h, original);
    await reload(h, original.ref);
    const { probe, reached, release } = installGate();
    const switching = await startSwitch(h, original, "fork", "second");
    await Promise.race([reached, switching.done.then(() => undefined, () => undefined)]);
    h.faux.appendResponses([fauxAssistantMessage("child third"), fauxAssistantMessage("parent third")]);
    await h.service.prompt(child.ref, "once more");
    // The switch is still held: only the limit lets the notice through.
    await vi.waitFor(async () => {
      expect(await subsessionNoticeCount(original.path)).toBe(3);
    }, { timeout: 10_000, interval: 50 });
    expect(h.logged).toContain(WAIT_WARNING);
    release();
    const fork = await switching.done;
    await expectKeptUiDelivered(h, probe, { id: fork.id, cwd: h.cwd }, "kept ui after the wait limit");
  });
});

describe("an extension of the fork that awaits a request to the original id", { timeout: 60_000 }, () => {
  for (const path of SWITCH_PATHS) {
    it(`does not block /${path} or the request for longer than the wait limit, and keeps the fork's notifications`, { timeout: 20_000 }, async () => {
      const h = await harness({ sessionReplacementWaitMs: 300 });
      const original = await seededSession(h);
      await reload(h, original.ref);
      const originalBefore = await fileEntries(original.path);
      let request: Promise<unknown> = Promise.resolve();
      const probe = installProbe({
        during: () => {
          request = h.service.status(original.ref);
          return request;
        },
      });
      const fork = await successfulSwitch(h, original, path);
      await expect(request).resolves.toMatchObject({ sessionId: original.ref.id });
      expect(fork.name).toBe(path === "clone" ? "first — Copy 1" : "first — Fork 1");
      expect(h.logged).toContain(WAIT_WARNING);
      // The extension kept `ctx.ui` from `session_start`; the original was opened meanwhile.
      await expectKeptUiDelivered(h, probe, { id: fork.id, cwd: h.cwd }, "kept ui after the wait limit");
      expect(h.service.notificationInbox(original.ref).notifications.map((entry) => entry.message)).not.toContain("kept ui after the wait limit");
      await expectIndependentSessions(h, original, originalBefore, fork, switchedTexts(path));
    });
  }
});

describe("the UI object an extension kept from the fork's session_start", { timeout: 60_000 }, () => {
  it("stops delivering to the fork once /reload replaced the extensions", async () => {
    const h = await harness();
    const original = await seededSession(h);
    await reload(h, original.ref);
    const probe = installProbe({ during: () => Promise.resolve() });
    const fork = await forkCommand(h, original.ref, "second");
    const forkRef = { id: fork.id, cwd: h.cwd };
    await expectKeptUiDelivered(h, probe, forkRef, "kept ui before reload");
    await reload(h, forkRef);
    const before = h.service.notificationInbox(forkRef).notifications.map((entry) => entry.message);
    probe.ui?.notify("kept ui after reload", "info");
    await sleep(200);
    expect(h.service.notificationInbox(forkRef).notifications.map((entry) => entry.message)).toEqual(before);
    await expectNotificationDelivered(h, forkRef, "from reloaded fork");
  });

  for (const path of SWITCH_PATHS) {
    it(`does not write into the reopened fork after /${path} failed and released its environment`, async () => {
      const h = await harness();
      const original = await seededSession(h);
      const seeded = await messageTexts(original.path);
      await reload(h, original.ref);
      const probe = installProbe({ during: () => Promise.resolve() });
      const target = captureSwitchTarget(h);
      const forkTexts = await failingSwitch(h, original, path, failExtensionBindingLateOnce, "injected late bind failure");
      const fork = await expectOriginalKept(h, original, seeded, forkTexts);
      expect(fork.ref.id).toBe(target());
      await expectForkReopenedFromFile(h, fork, forkTexts);
      probe.ui?.notify("kept ui of the closed environment", "info");
      await sleep(200);
      expect(h.service.notificationInbox(fork.ref).notifications.map((entry) => entry.message)).not.toContain("kept ui of the closed environment");
    });
  }
});

describe("the original id reopened after the wait limit while a switch ends", { timeout: 60_000 }, () => {
  for (const path of SWITCH_PATHS) {
    it(`keeps its activity after /${path} succeeds`, { timeout: 20_000 }, async () => {
      const h = await harness({ sessionReplacementWaitMs: 300 });
      const original = await seededSession(h);
      await reload(h, original.ref);
      const { release, finished } = keepOriginalWorking(h, original);
      h.workspaceActivity.removeSession.mockClear();
      const published = activityUpdates(h, original.ref.id).length;
      await successfulSwitch(h, original, path);
      await expectOriginalStillWorking(h, original, published, release, finished);
    });

    it(`keeps its activity after /${path} fails after the original was reopened`, { timeout: 20_000 }, async () => {
      const h = await harness({ sessionReplacementWaitMs: 300 });
      const original = await seededSession(h);
      await reload(h, original.ref);
      const { release, finished } = keepOriginalWorking(h, original);
      h.workspaceActivity.removeSession.mockClear();
      const published = activityUpdates(h, original.ref.id).length;
      await failingSwitch(h, original, path, failExtensionBindingLateOnce, "injected late bind failure");
      await expectOriginalStillWorking(h, original, published, release, finished);
    });
  }
});

describe("a switch that fails after pi moved the runtime", { timeout: 60_000 }, () => {
  const failures = [
    {
      name: "the unread cleanup",
      reloads: 1,
      message: "injected unread failure",
      inject: (h: Harness, original: SessionFile): void => {
        failUnreadCleanupOnce(h, original.ref.id);
      },
    },
    {
      name: "the extension binding",
      reloads: 2,
      message: "injected bind failure",
      inject: (): void => {
        failExtensionBindingOnce();
      },
    },
  ];
  const paths: SwitchPath[] = ["fork", "clone", "tree"];

  for (const failure of failures) {
    for (const path of paths) {
      it(`reopens the fork from its file and keeps the original id after /${path} fails in ${failure.name}`, async () => {
        const h = await harness();
        const original = await seededSession(h);
        const seeded = await messageTexts(original.path);
        for (let count = 0; count < failure.reloads; count += 1) await reload(h, original.ref);
        const forkTexts = await failingSwitch(h, original, path, () => {
          failure.inject(h, original);
        }, failure.message);
        const fork = await expectOriginalKept(h, original, seeded, forkTexts);
        await expectForkReopenedFromFile(h, fork, forkTexts);
      });
    }
  }

  for (const path of ["fork", "tree"] as const) {
    it(`does not keep a fork without a file in memory after /${path} fails`, async () => {
      const h = await harness();
      const original = await seededSession(h);
      const seeded = await messageTexts(original.path);
      await reload(h, original.ref);
      const target = captureSwitchTarget(h);
      failUnreadCleanupOnce(h, original.ref.id);
      if (path === "fork") {
        const selection = await forkSelection(h, original.ref, "first");
        await expect(h.service.respondToCommand(original.ref, selection.requestId, selection.value)).rejects.toThrow("injected unread failure");
      } else {
        const request = await treeSelection(h, original, "first");
        await expect(h.service.forkFromTree(original.ref, request)).rejects.toThrow("injected unread failure");
      }
      expect(target()).not.toBe("");
      expect(target()).not.toBe(original.ref.id);
      await expect(h.service.status({ id: target(), cwd: h.cwd })).rejects.toThrow("Session not found");
      expect((await h.gateway.list(h.cwd)).map((entry) => entry.id)).toEqual([original.ref.id]);
      await promptAndWait(h, original, "after failure");
      expect(await messageTexts(original.path)).toEqual([...seeded, "after failure", "reply to after failure"]);
    });
  }

  it("reports the error to the original id when a /tree fork fails and leaves it idle", async () => {
    const h = await harness({ heartbeatIntervalMs: 20 });
    const original = await seededSession(h);
    const seeded = await messageTexts(original.path);
    await reload(h, original.ref);
    installProbe({ shutdownDelayMs: 200 });
    const request = await treeSelection(h, original, "second");
    failUnreadCleanupOnce(h, original.ref.id);
    h.workspaceActivity.removeSession.mockClear();
    await expect(h.service.forkFromTree(original.ref, request)).rejects.toThrow("injected unread failure");
    expect(h.events.sessionEvents).toContainEqual({
      sessionId: original.ref.id,
      event: { type: "session.error", message: "injected unread failure" },
    });
    expectOriginalActivityCleared(h, original.ref.id);
    await expectOriginalKept(h, original, seeded, ["first", "reply to first"]);
  });

  it("leaves the original id idle when /fork fails after a heartbeat published it as active", async () => {
    const h = await harness({ heartbeatIntervalMs: 20 });
    const original = await seededSession(h);
    const seeded = await messageTexts(original.path);
    await reload(h, original.ref);
    installProbe({ shutdownDelayMs: 200 });
    const selection = await forkSelection(h, original.ref, "second");
    failUnreadCleanupOnce(h, original.ref.id);
    h.workspaceActivity.removeSession.mockClear();
    await expect(h.service.respondToCommand(original.ref, selection.requestId, selection.value)).rejects.toThrow("injected unread failure");
    expectOriginalActivityCleared(h, original.ref.id);
    await expectOriginalKept(h, original, seeded, ["first", "reply to first"]);
  });
});

describe("the original id after a successful switch", { timeout: 60_000 }, () => {
  for (const path of ["fork", "clone", "tree"] as const) {
    it(`is idle after /${path} when a heartbeat published it as active, and reports its own activity once reopened`, async () => {
      const h = await harness({ heartbeatIntervalMs: 20 });
      const original = await seededSession(h);
      await reload(h, original.ref);
      installProbe({ shutdownDelayMs: 200 });
      h.workspaceActivity.removeSession.mockClear();
      if (path === "fork") await forkCommand(h, original.ref, "second");
      else if (path === "clone") await cloneCommand(h, original.ref);
      else await treeFork(h, original, "second");
      expectOriginalActivityCleared(h, original.ref.id);
      const updatesBefore = h.events.sessionEvents.filter((entry) => entry.sessionId === original.ref.id && entry.event.type === "activity.update").length;
      await promptAndWait(h, original, "after switch");
      const updates = h.events.sessionEvents.filter((entry) => entry.sessionId === original.ref.id && entry.event.type === "activity.update");
      expect(updates.length).toBeGreaterThan(updatesBefore);
      expect(updates.slice(updatesBefore).some((entry) => entry.event.type === "activity.update" && entry.event.activity.phase === "active")).toBe(true);
    });
  }
});

describe("a switch whose first steps fail after pi moved the runtime", { timeout: 60_000 }, () => {
  for (const path of ["fork", "clone", "tree"] as const) {
    it(`handles a failed closing of the replaced session's dialogs after /${path} like any other failure`, async () => {
      const h = await harness();
      const original = await seededSession(h);
      const seeded = await messageTexts(original.path);
      await reload(h, original.ref);
      const probe = installProbe();
      h.workspaceActivity.removeSession.mockClear();
      const forkTexts = await failingSwitch(h, original, path, () => {
        failDialogCloseOnce(h, original.ref.id, probe);
      }, "injected dialog failure");
      expect(h.workspaceActivity.removeSession).toHaveBeenCalledWith(original.ref.id, expect.any(String));
      const fork = await expectOriginalKept(h, original, seeded, forkTexts);
      await expectForkReopenedFromFile(h, fork, forkTexts);
    });
  }
});

describe("a switch whose runtime binding fails before the runtime leaves the old id", { timeout: 60_000 }, () => {
  for (const path of SWITCH_PATHS) {
    it(`does not route the original id to the fork after /${path}`, async () => {
      const h = await harness({ heartbeatIntervalMs: 20 });
      const original = await seededSession(h);
      const seeded = await messageTexts(original.path);
      await reload(h, original.ref);
      installProbe({ shutdownDelayMs: 200 });
      h.workspaceActivity.removeSession.mockClear();
      const forkTexts = await failingSwitch(h, original, path, () => { failRuntimeBindingOnce(h); }, "injected runtime bind failure");
      expectOriginalActivityCleared(h, original.ref.id);
      const fork = await expectOriginalKept(h, original, seeded, forkTexts);
      await expectForkReopenedFromFile(h, fork, forkTexts);
    });
  }
});
