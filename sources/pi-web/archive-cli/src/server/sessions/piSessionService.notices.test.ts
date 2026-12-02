import { SessionManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import type { SessionUiEvent } from "../../shared/apiTypes.js";
import { PiSessionService } from "./piSessionService.js";
import { CapturingSessionEventHub, fakeRuntime, fakeSessionManager, runtimeCreator, sessionGateway, sessionRecord, sessionRef, testModelRuntime } from "./piSessionService.testSupport.js";

const TEST_AGENT_DIR = "/tmp/pi-web-test-agent";
const TIME = "2026-11-29T12:00:00.000Z";

function noticeEntry(id: string, notice: unknown, customType = "llm-retry"): Record<string, unknown> {
  return { type: "custom", id, parentId: null, timestamp: TIME, customType, data: { notice, attempt: 1 } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function userEntry(text: string): Record<string, unknown> {
  return { type: "message", message: { role: "user", content: [{ type: "text", text }] } };
}

function assistantEntry(text: string): Record<string, unknown> {
  return { type: "message", message: { role: "assistant", provider: "fake", model: "fake-model", content: [{ type: "text", text }] } };
}

async function onlineService(branch: () => unknown[], patch: Parameters<typeof fakeRuntime>[1] = {}) {
  const fake = fakeRuntime("session-1", {
    sessionFile: "/tmp/session-1.jsonl",
    sessionManager: fakeSessionManager("/workspace", { getBranch: branch }),
    ...patch,
  });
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
  return { fake, service, events, published: () => events.sessionEvents.map(({ event }) => event) };
}

function streamIdOf(events: SessionUiEvent[]): string {
  const start = events.find((event) => event.type === "assistant.start");
  const message: unknown = start?.type === "assistant.start" ? start.message : undefined;
  const streamId = typeof message === "object" && message !== null && "streamId" in message ? message.streamId : undefined;
  if (typeof streamId !== "string") throw new Error("no assistant.start with a streamId");
  return streamId;
}

describe("PiSessionService notice entries", () => {
  it("puts notices into history in branch order, between messages and after a compaction", async () => {
    const branch = [
      userEntry("first"),
      noticeEntry("n1", { text: "retry 1 of 3", level: "warning" }),
      assistantEntry("answer"),
      { type: "compaction", summary: "short", timestamp: TIME },
      noticeEntry("n2", { text: "after compaction", level: "error", details: "line 1\n  line 2" }),
      userEntry("second"),
    ];
    const { service } = await onlineService(() => branch);

    const page = await service.messages(sessionRef("session-1"));

    expect(page.total).toBe(6);
    expect(page.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "first" }] },
      { role: "notice", customType: "llm-retry", level: "warning", text: "retry 1 of 3", entryId: "n1", timestamp: TIME },
      { role: "assistant", provider: "fake", model: "fake-model", content: [{ type: "text", text: "answer" }] },
      { role: "system", source: "compaction", content: "Compacted history:\n\nshort", timestamp: TIME },
      { role: "notice", customType: "llm-retry", level: "error", text: "after compaction", details: "line 1\n  line 2", entryId: "n2", timestamp: TIME },
      { role: "user", content: [{ type: "text", text: "second" }] },
    ]);
    await service.dispose();
  });

  it("keeps notices of an abandoned tree branch out of history", async () => {
    const manager = SessionManager.inMemory("/workspace", { id: "session-1" });
    const firstId = manager.appendMessage({ role: "user", content: "first", timestamp: Date.now() });
    manager.appendCustomEntry("llm-retry", { notice: { text: "abandoned notice" } });
    manager.appendMessage({ role: "user", content: "abandoned", timestamp: Date.now() });
    manager.branch(firstId);
    manager.appendCustomEntry("llm-retry", { notice: { text: "kept notice" } });
    const { service } = await onlineService(() => [], { sessionFile: undefined, sessionManager: manager });

    const page = await service.messages(sessionRef("session-1"));

    expect(page.messages).toHaveLength(2);
    expect(page.messages).toMatchObject([
      { role: "user", content: "first" },
      { role: "notice", customType: "llm-retry", level: "info", text: "kept notice" },
    ]);
    await service.dispose();
  });

  it("shows only custom entries with a valid data.notice and defaults the level to info", async () => {
    const branch = [
      userEntry("only message"),
      { type: "custom", id: "c1", customType: "state", data: { attempt: 1 } },
      { type: "custom", id: "c2", customType: "state" },
      noticeEntry("c3", "not an object"),
      noticeEntry("c4", { text: "" }),
      noticeEntry("c5", { text: 42, level: "error" }),
      noticeEntry("c6", { level: "warning" }),
      { type: "custom", id: "c7", customType: "pi-web.subsession.link", data: { version: 1, spawnedBySessionId: "session-1", spawnedSessionId: "child-1" } },
      noticeEntry("c8", { text: "unknown level", level: "fatal" }),
      noticeEntry("c9", { text: "no level" }),
    ];
    const { service } = await onlineService(() => branch);

    const page = await service.messages(sessionRef("session-1"));

    expect(page.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "only message" }] },
      { role: "notice", customType: "llm-retry", level: "info", text: "unknown level", entryId: "c8", timestamp: TIME },
      { role: "notice", customType: "llm-retry", level: "info", text: "no level", entryId: "c9", timestamp: TIME },
    ]);
    await service.dispose();
  });

  it("keeps only non-empty string details and cuts long text and details at their UTF-8 caps", async () => {
    // "€" is 3 bytes, so neither cap falls on a code point boundary.
    const longText = "€".repeat(3000);
    const longDetails = "€".repeat(22_000);
    const exactText = "a".repeat(8 * 1024);
    const branch = [
      noticeEntry("d1", { text: "string details", details: "{\n  \"a\": 1\n}" }),
      noticeEntry("d2", { text: "empty details", details: "" }),
      noticeEntry("d3", { text: "number details", details: 42 }),
      noticeEntry("d4", { text: "object details", details: { a: 1 } }),
      noticeEntry("d5", { text: longText, details: longDetails }),
      noticeEntry("d6", { text: exactText }),
    ];
    const { service } = await onlineService(() => branch);

    const page = await service.messages(sessionRef("session-1"));

    expect(page.messages.slice(0, 4)).toEqual([
      { role: "notice", customType: "llm-retry", level: "info", text: "string details", details: "{\n  \"a\": 1\n}", entryId: "d1", timestamp: TIME },
      { role: "notice", customType: "llm-retry", level: "info", text: "empty details", entryId: "d2", timestamp: TIME },
      { role: "notice", customType: "llm-retry", level: "info", text: "number details", entryId: "d3", timestamp: TIME },
      { role: "notice", customType: "llm-retry", level: "info", text: "object details", entryId: "d4", timestamp: TIME },
    ]);
    expect(page.messages[4]).toEqual({
      role: "notice",
      customType: "llm-retry",
      level: "info",
      text: "€".repeat(2730),
      textTruncated: true,
      details: "€".repeat(21_845),
      detailsTruncated: true,
      entryId: "d5",
      timestamp: TIME,
    });
    expect(page.messages[5]).toEqual({ role: "notice", customType: "llm-retry", level: "info", text: exactText, entryId: "d6", timestamp: TIME });
    await service.dispose();
  });

  it("cuts details of about a megabyte at the same boundary as a short string", async () => {
    const euros = "€".repeat(350_000);
    const emoji = `a${"😀".repeat(300_000)}`;
    const branch = [
      noticeEntry("m1", { text: "euros", details: euros }),
      noticeEntry("m2", { text: "emoji", details: emoji }),
      noticeEntry("m3", { text: "short euros", details: "€".repeat(22_000) }),
    ];
    const { service } = await onlineService(() => branch);

    const messages = (await service.messages(sessionRef("session-1"))).messages.map((message) => ({
      details: isRecord(message) && typeof message["details"] === "string" ? message["details"] : undefined,
      detailsTruncated: isRecord(message) ? message["detailsTruncated"] : undefined,
    }));

    expect(messages[0]?.details).toBe("€".repeat(21_845));
    expect(messages[0]?.details).toBe(messages[2]?.details);
    expect(messages[0]?.detailsTruncated).toBe(true);
    expect(messages[1]?.details).toBe(`a${"😀".repeat(16_383)}`);
    expect(Buffer.byteLength(messages[1]?.details ?? "")).toBe(65_533);
    expect(messages[1]?.detailsTruncated).toBe(true);
    await service.dispose();
  });

  it("publishes an appended notice as message.append placed before the streaming answer", async () => {
    const { fake, service, published } = await onlineService(() => []);

    fake.emit({ type: "entry_appended", entry: noticeEntry("live-1", { text: "idle notice" }) });
    fake.emit({ type: "message_start", message: { role: "assistant", provider: "fake", model: "fake-model", content: [] } });
    fake.emit({ type: "entry_appended", entry: noticeEntry("live-2", { text: "during answer", level: "warning" }) });
    fake.emit({ type: "entry_appended", entry: { type: "custom", id: "plain", customType: "state", data: { notice: { text: "" } } } });
    fake.emit({ type: "entry_appended", entry: noticeEntry("live-3", { text: "€".repeat(3000), details: "€".repeat(22_000) }) });

    const events = published();
    const streamId = streamIdOf(events);
    expect(events.filter((event) => event.type === "message.append")).toEqual([
      { type: "message.append", message: { role: "notice", customType: "llm-retry", level: "info", text: "idle notice", entryId: "live-1", timestamp: TIME } },
      { type: "message.append", message: { role: "notice", customType: "llm-retry", level: "warning", text: "during answer", entryId: "live-2", timestamp: TIME, beforeStreamId: streamId } },
      {
        type: "message.append",
        message: {
          role: "notice",
          customType: "llm-retry",
          level: "info",
          text: "€".repeat(2730),
          textTruncated: true,
          details: "€".repeat(21_845),
          detailsTruncated: true,
          entryId: "live-3",
          timestamp: TIME,
          beforeStreamId: streamId,
        },
      },
    ]);
    expect(events).toContainEqual({ type: "pi.event", eventType: "entry_appended" });
    await service.dispose();
  });

  it("does not show entry appended in the activity line for a notice", async () => {
    const { fake, service, events } = await onlineService(() => []);
    const labels = () => events.globalEvents.flatMap((event) => event.type === "activity.update" ? [event.activity.label] : []);
    fake.session.isStreaming = true;

    fake.emit({ type: "entry_appended", entry: noticeEntry("a1", { text: "quiet" }) });
    expect(labels()).not.toContain("entry appended");

    fake.emit({ type: "entry_appended", entry: { type: "custom", id: "s1", customType: "state", data: { attempt: 1 } } });
    expect(labels()).toContain("entry appended");
    await service.dispose();
  });

  it("gives a client joining mid-answer the notice in history before the answer partial", async () => {
    const branch: unknown[] = [userEntry("question")];
    const { fake, service } = await onlineService(() => branch);
    fake.session.isStreaming = true;
    fake.emit({ type: "message_start", message: { role: "assistant", provider: "fake", model: "fake-model", content: [] } });
    const entry = noticeEntry("j1", { text: "retrying", level: "warning" });
    branch.push(entry);
    fake.emit({ type: "entry_appended", entry });

    const snapshot = await service.streamSnapshot(sessionRef("session-1"));

    expect(snapshot.messagePage?.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "question" }] },
      { role: "notice", customType: "llm-retry", level: "warning", text: "retrying", entryId: "j1", timestamp: TIME },
    ]);
    expect(snapshot.partial).not.toBeNull();
    await service.dispose();
  });
});
