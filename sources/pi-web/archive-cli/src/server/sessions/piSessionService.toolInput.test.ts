import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionUiEvent } from "../../shared/apiTypes.js";
import { PiSessionService, type PiAgentSession } from "./piSessionService.js";
import { CapturingSessionEventHub, fakeRuntime, fakeSessionManager, runtimeCreator, sessionGateway, sessionRecord, sessionRef, testModelRuntime } from "./piSessionService.testSupport.js";

const TEST_AGENT_DIR = "/tmp/pi-web-test-agent";

async function onlineService(patch: Parameters<typeof fakeRuntime>[1] = {}) {
  const fake = fakeRuntime("session-1", patch);
  let rebindSession: ((session: PiAgentSession) => Promise<void>) | undefined;
  fake.runtime.setRebindSession = (callback) => { rebindSession = callback; };
  const events = new CapturingSessionEventHub();
  const service = new PiSessionService(events, {
    agentDir: TEST_AGENT_DIR,
    modelRuntime: testModelRuntime,
    createAgentRuntime: runtimeCreator(fake.runtime),
    sessionManager: sessionGateway([sessionRecord("session-1")]),
    heartbeatIntervalMs: 60_000,
  });
  await service.status(sessionRef("session-1")); // bring the session online so it publishes events
  events.sessionEvents.length = 0;
  events.globalEvents.length = 0;
  const replaceRuntime = async (replacement: ReturnType<typeof fakeRuntime>) => {
    Object.defineProperty(fake.runtime, "session", { configurable: true, value: replacement.session });
    await rebindSession?.(replacement.session);
  };
  return { fake, service, replaceRuntime, published: () => events.sessionEvents.map(({ event }) => event) };
}

/** An assistant message whose content blocks the SDK replaces in place, as pi-ai does. */
function assistantStream() {
  const content: unknown[] = [];
  const message = { role: "assistant", provider: "fake", model: "fake-model", content };
  return {
    start: () => ({ type: "message_start", message }),
    update: (assistantMessageEvent: Record<string, unknown>) => ({
      type: "message_update", message, assistantMessageEvent: { ...assistantMessageEvent, partial: message },
    }),
    end: () => ({ type: "message_end", message }),
    text: (index: number, text: string) => { content[index] = { type: "text", text }; },
    toolCall: (index: number, id: string, name: string, args: unknown) => {
      content[index] = { type: "toolCall", id, name, arguments: args, partialJson: JSON.stringify(args), index };
    },
  };
}

function streamIdOf(message: unknown): string | undefined {
  if (typeof message !== "object" || message === null || !("streamId" in message)) return undefined;
  return typeof message.streamId === "string" ? message.streamId : undefined;
}

function firstStreamId(events: SessionUiEvent[]): string {
  const start = events.find((event) => event.type === "assistant.start");
  const streamId = start?.type === "assistant.start" ? streamIdOf(start.message) : undefined;
  if (streamId === undefined) throw new Error("no assistant.start with a streamId");
  return streamId;
}

function toolInputs(events: SessionUiEvent[]) {
  return events.flatMap((event) => event.type === "tool.input" ? [event] : []);
}

function activityLabels(events: SessionUiEvent[]): string[] {
  return events.flatMap((event) => event.type === "activity.update" ? [event.activity.label] : []);
}

describe("PiSessionService streamed tool input", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("publishes a set on start and end and splices while one string grows", async () => {
    const { fake, service, published } = await onlineService();
    const stream = assistantStream();
    fake.emit(stream.start());
    stream.toolCall(0, "call-1", "write", {});
    fake.emit(stream.update({ type: "toolcall_start", contentIndex: 0 }));
    stream.toolCall(0, "call-1", "write", { path: "a.txt", content: "one\n" });
    fake.emit(stream.update({ type: "toolcall_delta", contentIndex: 0, delta: "fragment" }));
    stream.toolCall(0, "call-1", "write", { path: "a.txt", content: "one\ntwo" });
    fake.emit(stream.update({ type: "toolcall_delta", contentIndex: 0, delta: "two" }));
    const final = { type: "toolCall", id: "call-1", name: "write", arguments: { path: "a.txt", content: "one\ntwo\n" } };
    fake.emit(stream.update({ type: "toolcall_end", contentIndex: 0, toolCall: final }));

    const call = { type: "tool.input", streamId: firstStreamId(published()), toolCallId: "call-1", toolName: "write" };
    expect(toolInputs(published())).toEqual([
      { ...call, revision: 1, operation: { op: "set", args: {} } },
      { ...call, revision: 2, operation: { op: "set", args: { path: "a.txt", content: "one\n" } } },
      { ...call, revision: 3, operation: { op: "splice", path: ["content"], offset: 4, text: "two", baseRevision: 2 } },
      { ...call, revision: 4, operation: { op: "set", args: { path: "a.txt", content: "one\ntwo\n" } } },
    ]);
    expect(published().some((event) => event.type === "pi.event")).toBe(false);
    await service.dispose();
  });

  it("publishes nothing for a chunk that leaves the parsed arguments unchanged", async () => {
    const { fake, service, published } = await onlineService();
    const stream = assistantStream();
    fake.emit(stream.start());
    stream.toolCall(0, "call-1", "read", {});
    fake.emit(stream.update({ type: "toolcall_start", contentIndex: 0 }));
    stream.toolCall(0, "call-1", "read", { path: "a" });
    fake.emit(stream.update({ type: "toolcall_delta", contentIndex: 0, delta: "{\"path\":\"a" }));
    fake.emit(stream.update({ type: "toolcall_delta", contentIndex: 0, delta: "" }));
    stream.toolCall(0, "call-1", "read", { path: "ab" });
    fake.emit(stream.update({ type: "toolcall_delta", contentIndex: 0, delta: "b" }));

    expect(toolInputs(published()).map((event) => event.revision)).toEqual([1, 2, 3]);
    expect(toolInputs(published()).at(-1)?.operation)
      .toEqual({ op: "splice", path: ["path"], offset: 1, text: "b", baseRevision: 2 });
    await service.dispose();
  });

  it("cuts back a string tail the partial parser rebuilt", async () => {
    const { fake, service, published } = await onlineService();
    const stream = assistantStream();
    fake.emit(stream.start());
    stream.toolCall(0, "call-1", "write", { content: "a\\" });
    fake.emit(stream.update({ type: "toolcall_start", contentIndex: 0 }));
    stream.toolCall(0, "call-1", "write", { content: "a\n" });
    fake.emit(stream.update({ type: "toolcall_delta", contentIndex: 0, delta: "n" }));

    expect(toolInputs(published()).at(-1)?.operation)
      .toEqual({ op: "splice", path: ["content"], offset: 1, text: "\n", baseRevision: 1 });
    await service.dispose();
  });

  it("follows SDK state that runs ahead of the events and snapshots only what was published", async () => {
    const { fake, service, published } = await onlineService();
    const stream = assistantStream();
    fake.emit(stream.start());
    stream.text(0, "Hello world");
    fake.emit(stream.update({ type: "text_delta", contentIndex: 0, delta: "Hello" }));
    stream.toolCall(1, "call-1", "write", { path: "a.txt", content: "one\ntwo\n" });
    fake.emit(stream.update({ type: "toolcall_start", contentIndex: 1 }));
    fake.emit(stream.update({ type: "toolcall_delta", contentIndex: 1, delta: "{" }));

    const snapshot = await service.streamSnapshot(sessionRef("session-1"));

    expect(toolInputs(published()).map((event) => event.revision)).toEqual([1]);
    expect(snapshot.partial).toEqual({
      role: "assistant",
      provider: "fake",
      model: "fake-model",
      content: [
        { type: "text", text: "Hello" },
        { type: "toolCall", id: "call-1", name: "write", arguments: { path: "a.txt", content: "one\ntwo\n" }, inputRevision: 1 },
      ],
      streamId: firstStreamId(published()),
    });
    await service.dispose();
  });

  it("carries one identity per answer on its start, deltas and end", async () => {
    const { fake, service, published } = await onlineService();
    const first = assistantStream();
    fake.emit(first.start());
    first.text(0, "Hi");
    fake.emit(first.update({ type: "text_delta", contentIndex: 0, delta: "Hi" }));
    fake.emit(first.end());
    fake.emit({ type: "message_end", message: { role: "toolResult", toolCallId: "call-1", toolName: "read", content: [], isError: false } });
    fake.emit(assistantStream().start());

    const events = published();
    const starts = events.flatMap((event) => event.type === "assistant.start" ? [streamIdOf(event.message)] : []);
    const deltas = events.flatMap((event) => event.type === "assistant.delta" ? [event.streamId] : []);
    const ends = events.flatMap((event) => event.type === "message.end" ? [streamIdOf(event.message)] : []);
    expect(starts).toHaveLength(2);
    expect(typeof starts[0]).toBe("string");
    expect(starts[1]).not.toBe(starts[0]);
    expect(deltas).toEqual([starts[0]]);
    expect(ends).toEqual([starts[0], undefined]);
    await service.dispose();
  });

  it("drops the published answer once it ends or the run ends", async () => {
    const { fake, service } = await onlineService();
    const first = assistantStream();
    fake.emit(first.start());
    first.text(0, "Hi");
    fake.emit(first.update({ type: "text_delta", contentIndex: 0, delta: "Hi" }));
    expect((await service.streamSnapshot(sessionRef("session-1"))).partial).not.toBeNull();
    fake.emit(first.end());
    expect((await service.streamSnapshot(sessionRef("session-1"))).partial).toBeNull();
    const second = assistantStream();
    fake.emit(second.start());
    fake.emit({ type: "agent_end", messages: [] });
    expect((await service.streamSnapshot(sessionRef("session-1"))).partial).toBeNull();
    await service.dispose();
  });

  it("publishes activity only when it changes and names the tool being prepared", async () => {
    const { fake, service, published } = await onlineService();
    // A running agent keeps its activity; an idle fake would add an "idle" reset.
    fake.session.isStreaming = true;
    const stream = assistantStream();
    fake.emit(stream.start());
    for (const delta of ["a", "b", "c"]) {
      stream.text(0, delta);
      fake.emit(stream.update({ type: "text_delta", contentIndex: 0, delta }));
    }
    stream.toolCall(1, "call-1", "write", {});
    fake.emit(stream.update({ type: "toolcall_start", contentIndex: 1 }));
    stream.toolCall(1, "call-1", "write", { path: "a" });
    fake.emit(stream.update({ type: "toolcall_delta", contentIndex: 1, delta: "x" }));
    fake.emit(stream.update({ type: "toolcall_end", contentIndex: 1, toolCall: { type: "toolCall", id: "call-1", name: "write", arguments: { path: "a" } } }));

    const activities = published().flatMap((event) => event.type === "activity.update" ? [[event.activity.label, event.activity.detail]] : []);
    expect(activities).toEqual([
      ["message started", undefined],
      ["receiving response", undefined],
      ["preparing tool input", "write"],
    ]);
    await service.dispose();
  });

  it("does not repeat idle activity when the delayed check after agent_end fires", async () => {
    vi.useFakeTimers();
    const { fake, service, published } = await onlineService();
    fake.emit({ type: "agent_end", messages: [] });
    const idleBefore = activityLabels(published()).filter((label) => label === "idle").length;
    const statusesBefore = published().filter((event) => event.type === "status.update").length;
    vi.advanceTimersByTime(250);

    expect(activityLabels(published()).filter((label) => label === "idle")).toHaveLength(idleBefore);
    expect(published().filter((event) => event.type === "status.update").length).toBeGreaterThan(statusesBefore);
    await service.dispose();
    vi.useRealTimers();
  });

  it("keeps a run that starts before the delayed check after agent_end running", async () => {
    vi.useFakeTimers();
    const { fake, service, published } = await onlineService();
    fake.emit({ type: "agent_end", messages: [] });
    fake.session.isStreaming = true;
    fake.emit({ type: "agent_start" });
    const countAfterStart = activityLabels(published()).length;
    vi.advanceTimersByTime(250);

    const labels = activityLabels(published());
    expect(labels.at(-1)).toBe("agent running");
    expect(labels.slice(countAfterStart)).not.toContain("idle");
    await service.dispose();
    vi.useRealTimers();
  });

  it("publishes idle when a late event changed the activity of a session without active work", async () => {
    vi.useFakeTimers();
    const { fake, service, published } = await onlineService();
    fake.emit({ type: "agent_end", messages: [] });
    fake.session.isStreaming = false;
    fake.emit({ type: "turn_end" });
    expect(activityLabels(published()).at(-1)).toBe("turn complete");
    vi.advanceTimersByTime(250);

    expect(activityLabels(published()).at(-1)).toBe("idle");
    await service.dispose();
    vi.useRealTimers();
  });

  it("publishes nothing from the delayed check after agent_end once the runtime was replaced", async () => {
    vi.useFakeTimers();
    const { fake, service, replaceRuntime, published } = await onlineService();
    fake.emit({ type: "agent_end", messages: [] });
    const replacement = fakeRuntime("session-1");
    await replaceRuntime(replacement);
    replacement.session.isStreaming = true;
    replacement.emit({ type: "agent_start" });
    const countBefore = published().length;
    vi.advanceTimersByTime(250);

    expect(published().slice(countBefore).filter((event) => event.type === "activity.update" || event.type === "status.update")).toEqual([]);
    expect(activityLabels(published()).at(-1)).toBe("agent running");
    await service.dispose();
    vi.useRealTimers();
  });

  it("keeps status updates off content progress", async () => {
    const { fake, service, published } = await onlineService();
    const statuses = () => published().filter((event) => event.type === "status.update").length;
    const stream = assistantStream();
    fake.emit(stream.start());
    const afterStart = statuses();
    stream.text(0, "a");
    fake.emit(stream.update({ type: "text_delta", contentIndex: 0, delta: "a" }));
    fake.emit({ type: "tool_execution_update", toolCallId: "call-1", toolName: "bash", partialResult: { content: [] } });
    fake.emit({ type: "bash_execution_update", chunk: "x" });
    expect(statuses()).toBe(afterStart);
    fake.emit(stream.end());
    expect(statuses()).toBe(afterStart + 1);
    await service.dispose();
  });

  it("publishes fresh statistics once the run goes idle", async () => {
    const entries: unknown[] = [];
    const { fake, service, published } = await onlineService({
      sessionManager: fakeSessionManager("/workspace", { getEntries: () => entries }),
    });
    const stream = assistantStream();
    fake.emit(stream.start());
    stream.text(0, "Hi");
    fake.emit(stream.update({ type: "text_delta", contentIndex: 0, delta: "Hi" }));
    fake.emit(stream.end());
    // The SDK appends the answer right after its message_end listeners return.
    entries.push({ type: "message", message: { role: "assistant", content: [], usage: { input: 3, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 8, reasoning: 2 } } });
    fake.emit({ type: "agent_end", messages: [] });

    const statuses = published().flatMap((event) => event.type === "status.update" ? [event.status] : []);
    expect(statuses.at(-1)?.tokens).toMatchObject({ total: 8, reasoning: 2 });
    await service.dispose();
  });

  it("keeps a published prompt echo in snapshots until history records it", async () => {
    const branch: unknown[] = [];
    let release: () => void = () => undefined;
    const running = new Promise<void>((resolve) => { release = resolve; });
    const { service } = await onlineService({
      sessionManager: fakeSessionManager("/workspace", { getBranch: () => [...branch] }),
      prompt: () => running,
    });

    await service.prompt(sessionRef("session-1"), "hello");
    const before = await service.streamSnapshot(sessionRef("session-1"));
    branch.push({ type: "message", message: { role: "user", content: "hello" } });
    const after = await service.streamSnapshot(sessionRef("session-1"));

    expect(before.messagePage?.messages).toEqual([{ role: "user", content: "hello", echo: true }]);
    expect(after.messagePage?.messages).toEqual([{ role: "user", content: "hello" }]);
    release();
    await running;
    await service.dispose();
  });
});
