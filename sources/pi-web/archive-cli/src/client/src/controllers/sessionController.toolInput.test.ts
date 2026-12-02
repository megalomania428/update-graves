import { describe, expect, it, vi } from "vitest";
import type { ToolInputOperation } from "../../../shared/apiTypes";
import { initialAppState } from "../appState";
import { ChatTranscriptStore } from "../chatTranscriptStore";
import type { SessionUiEvent } from "../sessionSocket";
import { SessionController, type SessionNotificationSessionBridge } from "./sessionController";
import { defaultApi, deferred, EmitSocket, emptyPage, oldSession, replacementSession, runPendingAnimationFrames, sessionLookupId, status, workspace, type AppState, type SessionStreamSnapshot } from "./sessionController.testSupport";

const streamId = "stream-1";
const idle = (): Promise<SessionStreamSnapshot> => Promise.resolve({ seq: 0, partial: null });
const tick = () => new Promise((resolve) => { setTimeout(resolve, 0); });

function input(toolCallId: string, revision: number, operation: ToolInputOperation, seq: number): SessionUiEvent {
  return { type: "tool.input", streamId, toolCallId, toolName: "write", revision, operation, seq };
}

function gap(toolCallId: string, revision: number, seq: number): SessionUiEvent {
  return input(toolCallId, revision, { op: "splice", path: ["content"], offset: 0, text: "x", baseRevision: revision - 1 }, seq);
}

function setup(snapshots: (() => Promise<SessionStreamSnapshot>)[], notifications?: SessionNotificationSessionBridge) {
  const socket = new EmitSocket();
  let state: AppState = { ...initialAppState(), selectedWorkspace: workspace, sessions: [oldSession, replacementSession] };
  let snapshotCalls = 0;
  const controller = new SessionController(
    () => state,
    (patch) => { state = { ...state, ...patch }; },
    () => undefined,
    undefined,
    {
      socket,
      ...(notifications === undefined ? {} : { notifications }),
      transcripts: new ChatTranscriptStore({ read: () => undefined, write: () => undefined }),
      api: {
        ...defaultApi,
        messages: () => Promise.resolve(emptyPage),
        status: (session) => Promise.resolve(status(sessionLookupId(session))),
        streamSnapshot: () => {
          const next = snapshots[Math.min(snapshotCalls, snapshots.length - 1)] ?? idle;
          snapshotCalls += 1;
          return next();
        },
        thinkingLevels: () => Promise.resolve({ levels: [] }),
      },
    },
  );
  return { controller, socket, state: () => state, snapshotCalls: () => snapshotCalls };
}

describe("SessionController streamed tool input", () => {
  it("applies tool input once per animation frame", async () => {
    const h = setup([idle]);
    await h.controller.selectSession(oldSession, { updateUrl: false });
    const before = h.state().messages;
    h.socket.emit(input("call-1", 1, { op: "set", args: {} }, 1));
    h.socket.emit(input("call-1", 2, { op: "set", args: { path: "a.txt", content: "one\n" } }, 2));
    h.socket.emit(input("call-1", 3, { op: "splice", path: ["content"], offset: 4, text: "two", baseRevision: 2 }, 3));
    expect(h.state().messages).toBe(before);
    runPendingAnimationFrames();
    expect(h.state().messages).toEqual([{ role: "tool", streamId, parts: [{ type: "toolExecution", toolCallId: "call-1", toolName: "write", summary: "a.txt", args: { path: "a.txt", content: "one\ntwo" }, status: "pending", inputRevision: 3 }] }]);
  });

  it("applies queued input before a message.end of the same frame", async () => {
    const h = setup([idle]);
    await h.controller.selectSession(oldSession, { updateUrl: false });
    h.socket.emit(input("call-1", 1, { op: "set", args: { path: "a.txt", content: "one\n" } }, 1));
    h.socket.emit(input("call-1", 2, { op: "splice", path: ["content"], offset: 4, text: "two", baseRevision: 1 }, 2));
    const final = { role: "assistant", content: [{ type: "toolCall", id: "call-1", name: "write", arguments: { path: "a.txt", content: "one\ntwo\n" } }], streamId };
    h.socket.emit({ type: "message.end", message: final, seq: 3 });
    expect(h.state().messages).toEqual([{ role: "tool", streamId, parts: [{ type: "toolExecution", toolCallId: "call-1", toolName: "write", summary: "a.txt", args: { path: "a.txt", content: "one\ntwo\n" }, status: "pending" }] }]);
  });

  it("asks once for the gaps of a frame and again for a gap after that snapshot finished", async () => {
    const pending = deferred<SessionStreamSnapshot>();
    const h = setup([idle, () => pending.promise, idle]);
    await h.controller.selectSession(oldSession, { updateUrl: false });
    expect(h.snapshotCalls()).toBe(1);
    h.socket.emit(gap("call-1", 3, 1));
    h.socket.emit(gap("call-2", 3, 2));
    runPendingAnimationFrames();
    await vi.waitFor(() => { expect(h.snapshotCalls()).toBe(2); });
    h.socket.emit(gap("call-1", 4, 3));
    runPendingAnimationFrames();
    await tick();
    expect(h.snapshotCalls()).toBe(2);
    pending.resolve({ seq: 0, partial: null });
    await tick();
    h.socket.emit(gap("call-1", 5, 4));
    runPendingAnimationFrames();
    await vi.waitFor(() => { expect(h.snapshotCalls()).toBe(3); });
  });

  it("asks again after a failed gap snapshot only once a second passed, and the call's final set rebuilds its card", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const h = setup([idle, () => Promise.reject(new Error("offline")), idle]);
      await h.controller.selectSession(oldSession, { updateUrl: false });
      h.socket.emit(gap("call-1", 3, 1));
      runPendingAnimationFrames();
      await vi.advanceTimersByTimeAsync(0);
      expect(warn).toHaveBeenCalled();
      expect(h.snapshotCalls()).toBe(2);
      await vi.advanceTimersByTimeAsync(900);
      h.socket.emit(gap("call-1", 4, 2));
      h.socket.emit(gap("call-2", 4, 3));
      runPendingAnimationFrames();
      await vi.advanceTimersByTimeAsync(0);
      expect(h.snapshotCalls()).toBe(2);
      await vi.advanceTimersByTimeAsync(100);
      h.socket.emit(gap("call-1", 5, 4));
      runPendingAnimationFrames();
      await vi.advanceTimersByTimeAsync(0);
      expect(h.snapshotCalls()).toBe(3);
      h.socket.emit(input("call-1", 9, { op: "set", args: { path: "a.txt" } }, 5));
      runPendingAnimationFrames();
      expect(h.state().messages).toEqual([{ role: "tool", streamId, parts: [{ type: "toolExecution", toolCallId: "call-1", toolName: "write", summary: "a.txt", args: { path: "a.txt" }, status: "pending", inputRevision: 9 }] }]);
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("ignores a gap snapshot that resolves after another session was selected", async () => {
    const late = deferred<SessionStreamSnapshot>();
    const h = setup([idle, () => late.promise, idle]);
    await h.controller.selectSession(oldSession, { updateUrl: false });
    h.socket.emit(gap("call-1", 3, 1));
    runPendingAnimationFrames();
    await vi.waitFor(() => { expect(h.snapshotCalls()).toBe(2); });
    await h.controller.selectSession(replacementSession, { updateUrl: false });
    late.resolve({ seq: 5, partial: { role: "assistant", content: [{ type: "text", text: "stale" }], streamId } });
    await tick();
    expect(h.state().selectedSession?.id).toBe(replacementSession.id);
    expect(h.state().messages).toEqual([]);
    h.socket.emit(gap("call-1", 3, 1));
    runPendingAnimationFrames();
    await vi.waitFor(() => { expect(h.snapshotCalls()).toBe(4); });
  });

  it("seeds a mid-stream snapshot and continues with newer input only", async () => {
    const partial = {
      role: "assistant",
      content: [
        { type: "text", text: "Before" },
        { type: "toolCall", id: "call-1", name: "write", arguments: { path: "a.txt", content: "one\n" }, inputRevision: 2 },
      ],
      streamId,
    };
    const h = setup([() => Promise.resolve({ seq: 10, partial })]);
    await h.controller.selectSession(oldSession, { updateUrl: false });
    h.socket.emit(input("call-1", 2, { op: "set", args: { path: "a.txt", content: "stale" } }, 9));
    h.socket.emit(input("call-1", 3, { op: "splice", path: ["content"], offset: 4, text: "two", baseRevision: 2 }, 11));
    h.socket.emit({ type: "assistant.delta", text: "After", streamId, seq: 12 });
    runPendingAnimationFrames();
    expect(h.state().messages).toEqual([
      { role: "assistant", streamId, parts: [{ type: "text", text: "Before" }] },
      { role: "tool", streamId, parts: [{ type: "toolExecution", toolCallId: "call-1", toolName: "write", summary: "a.txt", args: { path: "a.txt", content: "one\ntwo" }, status: "pending", inputRevision: 3 }] },
      { role: "assistant", streamId, parts: [{ type: "text", text: "After" }] },
    ]);
    expect(h.snapshotCalls()).toBe(1);
  });

  it("applies a lower-seq snapshot of a restarted daemon and accepts its new events", async () => {
    const h = setup([
      () => Promise.resolve({ seq: 50, partial: null }),
      () => Promise.resolve({ seq: 3, partial: null }),
    ]);
    await h.controller.selectSession(oldSession, { updateUrl: false });
    await h.controller.refreshSelectedSession();
    h.socket.emit(input("call-1", 1, { op: "set", args: { path: "a.txt" } }, 4));
    runPendingAnimationFrames();
    expect(h.state().messages).toHaveLength(1);
  });

  it("applies the snapshot without waiting for notifications", async () => {
    const notificationsDone = deferred<undefined>();
    const bridge: SessionNotificationSessionBridge = {
      prepareSelectedSession: vi.fn(),
      clearSelectedSession: vi.fn(),
      refreshSelectedSession: () => notificationsDone.promise,
      applyInboxEvent: vi.fn(),
    };
    const partial = { role: "assistant", content: [{ type: "text", text: "Live" }], streamId };
    const h = setup([() => Promise.resolve({ seq: 1, partial })], bridge);
    const selecting = h.controller.selectSession(oldSession, { updateUrl: false });
    await vi.waitFor(() => {
      expect(h.state().messages).toEqual([{ role: "assistant", streamId, parts: [{ type: "text", text: "Live" }] }]);
    });
    notificationsDone.resolve(undefined);
    await selecting;
  });
});
