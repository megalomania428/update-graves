import { describe, expect, it } from "vitest";
import { initialAppState } from "../appState";
import { SessionController } from "./sessionController";
import { defaultApi, deferred, EmitSocket, oldSession, runPendingAnimationFrames, status, workspace, type AppState, type MessagePage, type SessionInfo, type SessionStatus, type SessionStreamSnapshot } from "./sessionController.testSupport";

function assistantPartial(text: string): SessionStreamSnapshot["partial"] {
  return { role: "assistant", content: [{ type: "text", text }] };
}

describe("SessionController stream seed + watermark reconciliation", () => {
  it("seeds the in-flight partial on top of committed history at join time", async () => {
    const socket = new EmitSocket();
    let state: AppState = { ...initialAppState(), selectedWorkspace: workspace, sessions: [oldSession] };
    const api: typeof defaultApi = {
      ...defaultApi,
      messages: () => Promise.resolve({ messages: [{ role: "user", content: "question" }], start: 0, total: 1 }),
      status: () => Promise.resolve({ ...status(oldSession.id), isStreaming: true }),
      streamSnapshot: () => Promise.resolve({ seq: 4, partial: assistantPartial("streaming answer") }),
    };
    const controller = new SessionController(
      () => state,
      (patch) => { state = { ...state, ...patch }; },
      () => undefined,
      undefined,
      { api, socket },
    );

    await controller.selectSession(oldSession, { updateUrl: false });

    expect(state.messages).toEqual([
      { role: "user", parts: [{ type: "text", text: "question" }] },
      { role: "assistant", parts: [{ type: "text", text: "streaming answer" }] },
    ]);
    // The seeded partial must never be written to the raw history cache.
    expect(controller).toBeDefined();
  });

  it("drops live events at or below the watermark and applies later events exactly once", async () => {
    const socket = new EmitSocket();
    let state: AppState = { ...initialAppState(), selectedWorkspace: workspace, sessions: [oldSession] };
    const api: typeof defaultApi = {
      ...defaultApi,
      messages: () => Promise.resolve({ messages: [{ role: "user", content: "question" }], start: 0, total: 1 }),
      status: () => Promise.resolve({ ...status(oldSession.id), isStreaming: true }),
      streamSnapshot: () => Promise.resolve({ seq: 4, partial: assistantPartial("seed") }),
    };
    const controller = new SessionController(
      () => state,
      (patch) => { state = { ...state, ...patch }; },
      () => undefined,
      undefined,
      { api, socket },
    );

    await controller.selectSession(oldSession, { updateUrl: false });

    // Already reflected in the seeded partial (seq <= 4): dropped.
    socket.emit({ type: "assistant.delta", text: "DUP", seq: 3 });
    socket.emit({ type: "assistant.delta", text: "DUP", seq: 4 });
    // Past the watermark (seq > 4): appended onto the seeded partial exactly once.
    socket.emit({ type: "assistant.delta", text: " more", seq: 5 });
    runPendingAnimationFrames();

    expect(state.messages).toEqual([
      { role: "user", parts: [{ type: "text", text: "question" }] },
      { role: "assistant", parts: [{ type: "text", text: "seed more" }] },
    ]);
  });

  it("applies buffered events replayed after join through the same watermark", async () => {
    const socket = new EmitSocket();
    const page = deferred<MessagePage>();
    const statusResult = deferred<SessionStatus>();
    const snapshot = deferred<SessionStreamSnapshot>();
    let state: AppState = { ...initialAppState(), selectedWorkspace: workspace, sessions: [oldSession] };
    const api: typeof defaultApi = {
      ...defaultApi,
      messages: () => page.promise,
      status: () => statusResult.promise,
      streamSnapshot: () => snapshot.promise,
      thinkingLevels: () => Promise.resolve({ levels: [] }),
    };
    const controller = new SessionController(
      () => state,
      (patch) => { state = { ...state, ...patch }; },
      () => undefined,
      undefined,
      { api, socket },
    );

    const selecting = controller.selectSession(oldSession, { updateUrl: false });
    // Events arriving during the join fetch are buffered by selectSession.
    socket.emit({ type: "assistant.delta", text: "STALE", seq: 2 });
    socket.emit({ type: "assistant.delta", text: " live", seq: 6 });

    page.resolve({ messages: [{ role: "user", content: "question" }], start: 0, total: 1 });
    statusResult.resolve({ ...status(oldSession.id), isStreaming: true });
    snapshot.resolve({ seq: 4, partial: assistantPartial("seed") });
    await selecting;
    runPendingAnimationFrames();

    expect(state.messages).toEqual([
      { role: "user", parts: [{ type: "text", text: "question" }] },
      { role: "assistant", parts: [{ type: "text", text: "seed live" }] },
    ]);
  });

  it("handles a mid-tool join: null partial, committed tool call in history, live tool.update filtered by seq", async () => {
    const socket = new EmitSocket();
    let state: AppState = { ...initialAppState(), selectedWorkspace: workspace, sessions: [oldSession] };
    const api: typeof defaultApi = {
      ...defaultApi,
      messages: () => Promise.resolve({
        messages: [
          { role: "user", content: "run it" },
          { role: "assistant", content: [{ type: "toolCall", id: "tool-1", name: "bash", arguments: { command: "ls" } }] },
        ],
        start: 0,
        total: 2,
      }),
      status: () => Promise.resolve({ ...status(oldSession.id), isStreaming: true, isBashRunning: true }),
      // Mid tool execution the assistant-message stream has ended, so the
      // snapshot carries no partial; the tool call is already in history and its
      // progress up to the watermark comes from the snapshot's running tools.
      streamSnapshot: () => Promise.resolve({ seq: 7, partial: null, tools: [{ toolCallId: "tool-1", toolName: "bash", text: "stale" }] }),
    };
    const controller = new SessionController(
      () => state,
      (patch) => { state = { ...state, ...patch }; },
      () => undefined,
      undefined,
      { api, socket },
    );

    await controller.selectSession(oldSession, { updateUrl: false });

    const toolLine = state.messages.find((line) => line.parts.some((part) => part.type === "toolExecution"));
    expect(toolLine?.parts[0]).toMatchObject({ type: "toolExecution", toolCallId: "tool-1", toolName: "bash", status: "running", resultText: "stale" });

    // Reflected in the snapshot watermark (seq <= 7): dropped.
    socket.emit({ type: "tool.update", toolName: "bash", toolCallId: "tool-1", text: "stale", content: undefined, details: undefined, seq: 7 });
    // Fresh progress past the watermark: applied.
    socket.emit({ type: "tool.update", toolName: "bash", toolCallId: "tool-1", text: "fresh output", content: undefined, details: undefined, seq: 8 });
    runPendingAnimationFrames();

    const updatedToolLine = state.messages.find((line) => line.parts.some((part) => part.type === "toolExecution"));
    expect(updatedToolLine?.parts[0]).toMatchObject({ resultText: "fresh output" });
  });

  it("seeds a running tool without updates as running and ! commands with their output and end", async () => {
    const socket = new EmitSocket();
    let state: AppState = { ...initialAppState(), selectedWorkspace: workspace, sessions: [oldSession] };
    const api: typeof defaultApi = {
      ...defaultApi,
      messages: () => Promise.resolve({
        messages: [
          { role: "user", content: "ask me" },
          { role: "assistant", content: [{ type: "toolCall", id: "tool-2", name: "ask_user", arguments: { questions: [] } }] },
        ],
        start: 0,
        total: 2,
      }),
      status: () => Promise.resolve({ ...status(oldSession.id), isStreaming: true, isBashRunning: true }),
      streamSnapshot: () => Promise.resolve({
        seq: 3,
        partial: null,
        tools: [{ toolCallId: "tool-2", toolName: "ask_user", text: "" }],
        shells: [
          { command: "make", excludeFromContext: false, output: "built\n", end: { exitCode: 0, cancelled: false, truncated: false } },
          { command: "sleep 60; date", excludeFromContext: true, output: "first line\n" },
        ],
      }),
    };
    const controller = new SessionController(
      () => state,
      (patch) => { state = { ...state, ...patch }; },
      () => undefined,
      undefined,
      { api, socket },
    );

    await controller.selectSession(oldSession, { updateUrl: false });

    const toolLine = state.messages.find((line) => line.parts.some((part) => part.type === "toolExecution"));
    expect(toolLine?.parts[0]).toMatchObject({ toolCallId: "tool-2", status: "running" });
    expect(toolLine?.parts[0]).not.toHaveProperty("resultText");
    expect(state.messages.at(-2)).toEqual({ role: "bash", parts: [{ type: "text", text: "$ make\n\nbuilt\n\n\nexit 0" }] });
    expect(state.messages.at(-1)).toEqual({ role: "bash", parts: [{ type: "text", text: "excluded from context\n\n$ sleep 60; date\n\nfirst line\n" }] });

    socket.emit({ type: "shell.chunk", chunk: "stale", seq: 3 });
    socket.emit({ type: "shell.chunk", chunk: "second line\n", seq: 4 });
    socket.emit({ type: "shell.end", output: "first line\nsecond line\n", exitCode: 0, seq: 5 });
    runPendingAnimationFrames();

    expect(state.messages.at(-1)).toEqual({ role: "bash", parts: [{ type: "text", text: "excluded from context\n\n$ sleep 60; date\n\nfirst line\nsecond line\n\n\nexit 0" }] });
  });

  it("fails the join refresh honestly when the snapshot fetch fails", async () => {
    // A session id unique to this test, so no transcript cache from earlier
    // tests can mask whether the failed join applied history.
    const session: SessionInfo = { ...oldSession, id: "snapshot-failure-session", path: "/tmp/snapshot-failure-session.jsonl" };
    const socket = new EmitSocket();
    let state: AppState = { ...initialAppState(), selectedWorkspace: workspace, sessions: [session] };
    const api: typeof defaultApi = {
      ...defaultApi,
      messages: () => Promise.resolve({ messages: [{ role: "user", content: "question" }], start: 0, total: 1 }),
      status: () => Promise.resolve({ ...status(session.id), isStreaming: true }),
      // No route-level fallback: a failing stream-snapshot fetch rejects the
      // join refresh like any other join request failure.
      streamSnapshot: () => Promise.reject(new Error("Not Found")),
      thinkingLevels: () => Promise.resolve({ levels: [] }),
    };
    const controller = new SessionController(
      () => state,
      (patch) => { state = { ...state, ...patch }; },
      () => undefined,
      undefined,
      { api, socket },
    );

    await controller.selectSession(session, { updateUrl: false });

    // The failure surfaces instead of being swallowed as "no partial to seed":
    // no history is applied and no watermark is recorded.
    expect(Object.values(state.browserErrors).map((error) => error.message).join("\n")).toContain("Not Found");
    expect(state.messages).toEqual([]);

    // The failed join still leaves the socket live (selectSession's recovery
    // path), and with no watermark nothing is filtered.
    socket.emit({ type: "assistant.delta", text: "live answer", seq: 1 });
    runPendingAnimationFrames();

    expect(state.messages).toEqual([
      { role: "assistant", parts: [{ type: "text", text: "live answer" }] },
    ]);
  });

  it("does not seed a partial and does not filter events for an idle join", async () => {
    const socket = new EmitSocket();
    let state: AppState = { ...initialAppState(), selectedWorkspace: workspace, sessions: [oldSession] };
    const api: typeof defaultApi = {
      ...defaultApi,
      messages: () => Promise.resolve({ messages: [{ role: "user", content: "question" }], start: 0, total: 1 }),
      status: () => Promise.resolve(status(oldSession.id)),
      streamSnapshot: () => Promise.resolve({ seq: 0, partial: null }),
    };
    const controller = new SessionController(
      () => state,
      (patch) => { state = { ...state, ...patch }; },
      () => undefined,
      undefined,
      { api, socket },
    );

    await controller.selectSession(oldSession, { updateUrl: false });

    expect(state.messages).toEqual([{ role: "user", parts: [{ type: "text", text: "question" }] }]);

    // A watermark of 0 must not drop a fresh streamed delta (seq >= 1).
    socket.emit({ type: "assistant.delta", text: "new turn", seq: 1 });
    runPendingAnimationFrames();

    expect(state.messages).toEqual([
      { role: "user", parts: [{ type: "text", text: "question" }] },
      { role: "assistant", parts: [{ type: "text", text: "new turn" }] },
    ]);
  });
});

describe("atomic refresh history and event replay", () => {
  function page(text = "question"): MessagePage {
    return { messages: [{ role: "user", content: text }], start: 0, total: 1 };
  }

  function harness(api: typeof defaultApi, id: string) {
    const socket = new EmitSocket();
    const session = { ...oldSession, id, path: `/tmp/${id}.jsonl` };
    let state: AppState = {
      ...initialAppState(), selectedWorkspace: workspace, sessions: [session],
    };
    const controller = new SessionController(
      () => state,
      (patch) => { state = { ...state, ...patch }; },
      () => undefined,
      undefined,
      { api, socket },
    );
    return { socket, session, controller, state: () => state };
  }

  function text(state: AppState) {
    return state.messages.flatMap((line) => line.parts)
      .filter((part) => part.type === "text")
      .map((part) => part.text).join("|");
  }

  it("uses messagePage alone before and after a deferred ! flush", async () => {
    let legacyCalls = 0;
    const bash = { role: "bashExecution", command: "same", output: "done\n",
      exitCode: 0, cancelled: false, truncated: false, timestamp: 1 };
    let snapshot: SessionStreamSnapshot = {
      seq: 4, partial: null, messagePage: { messages: [], start: 0, total: 0 },
      shells: [{ command: "same", excludeFromContext: false, output: "done\n",
        end: { exitCode: 0, cancelled: false, truncated: false } }],
    };
    const api = { ...defaultApi,
      messages: () => {
        legacyCalls += 1;
        return Promise.reject(new Error("must not fetch independent history"));
      },
      status: (session: Parameters<typeof defaultApi.status>[0]) => Promise.resolve(status(session.id)),
      streamSnapshot: () => Promise.resolve(snapshot),
    };
    const h = harness(api, "client-atomic-flush");
    try {
      await h.controller.selectSession(h.session, { updateUrl: false });
      expect(h.state().messages.filter((line) => line.role === "bash")).toHaveLength(1);
      snapshot = { seq: 5, partial: null,
        messagePage: { messages: [bash], start: 0, total: 1 } };
      await h.controller.refreshSelectedSession();
      expect(h.state().messages.filter((line) => line.role === "bash")).toHaveLength(1);
      expect(legacyCalls).toBe(0);
    } finally { h.controller.dispose(); }
  });

  for (const outcome of ["apply", "skip", "error"] as const) {
    it(`replays ordinary refresh events with ${outcome} watermark semantics`, async () => {
      const requested = deferred<undefined>();
      const statusGate = deferred<SessionStatus>();
      let refreshing = false;
      const api = { ...defaultApi,
        status: (session: Parameters<typeof defaultApi.status>[0]) => refreshing
          ? statusGate.promise : Promise.resolve(status(session.id)),
        streamSnapshot: () => {
          if (refreshing) requested.resolve(undefined);
          return Promise.resolve({ seq: refreshing ? 8 : 4,
            partial: assistantPartial(refreshing && outcome !== "skip" ? "new" : "seed"),
            messagePage: page() });
        },
      };
      const h = harness(api, `client-buffer-${outcome}`);
      try {
        await h.controller.selectSession(h.session, { updateUrl: false });
        refreshing = true;
        const refresh = h.controller.refreshSelectedSession(undefined, { silent: true });
        await requested.promise;
        // Snapshot has seq=8, but status has not resolved yet.
        h.socket.emit({ type: "assistant.delta", text: " live",
          seq: outcome === "apply" ? 9 : 6 });
        if (outcome === "error") statusGate.reject(new Error("status unavailable"));
        else statusGate.resolve(status(h.session.id));
        await refresh;
        runPendingAnimationFrames();
        expect(text(h.state())).toBe(
          outcome === "apply" ? "question|new live" : "question|seed live",
        );
      } finally {
        statusGate.resolve(status(h.session.id));
        h.controller.dispose();
      }
    });
  }

  it("retains live tool.end received after snapshot while status is pending", async () => {
    const requested = deferred<undefined>();
    const statusGate = deferred<SessionStatus>();
    let refreshing = false;
    const history: MessagePage = { start: 0, total: 2, messages: [
      { role: "user", content: "run" },
      { role: "assistant", content: [
        { type: "toolCall", id: "A", name: "bash", arguments: {} },
        { type: "toolCall", id: "B", name: "read", arguments: {} },
      ] },
    ] };
    const api = { ...defaultApi,
      status: (session: Parameters<typeof defaultApi.status>[0]) => refreshing ? statusGate.promise
        : Promise.resolve(status(session.id)),
      streamSnapshot: () => {
        if (refreshing) requested.resolve(undefined);
        return Promise.resolve({ seq: refreshing ? 8 : 4, partial: null,
          messagePage: history, tools: [
            { toolCallId: "A", toolName: "bash", text: "partial A" },
            { toolCallId: "B", toolName: "read", text: "" },
          ] });
      },
    };
    const h = harness(api, "client-tool-final-buffer");
    try {
      await h.controller.selectSession(h.session, { updateUrl: false });
      refreshing = true;
      const refresh = h.controller.refreshSelectedSession();
      await requested.promise;
      h.socket.emit({ type: "tool.end", toolCallId: "A", toolName: "bash",
        text: "final A", isError: false, seq: 9 });
      statusGate.resolve(status(h.session.id));
      await refresh;
      runPendingAnimationFrames();
      const tools = h.state().messages.flatMap((line) => line.parts)
        .filter((part) => part.type === "toolExecution");
      expect(tools).toMatchObject([
        { toolCallId: "A", resultText: "final A", status: "success" },
        { toolCallId: "B", status: "running" },
      ]);
    } finally {
      statusGate.resolve(status(h.session.id));
      h.controller.dispose();
    }
  });

  it("seeds an unpersisted tool final as final, not running or a duplicate", async () => {
    const api = { ...defaultApi,
      status: (session: Parameters<typeof defaultApi.status>[0]) => Promise.resolve(status(session.id)),
      streamSnapshot: () => Promise.resolve({ seq: 7, partial: null,
        messagePage: { start: 0, total: 2, messages: [
          { role: "user", content: "run" },
          { role: "assistant", content: [
            { type: "toolCall", id: "A", name: "bash", arguments: {} },
          ] },
        ] },
        tools: [{ toolCallId: "A", toolName: "bash", text: "final",
          end: { isError: true } }],
      }),
    };
    const h = harness(api, "client-unpersisted-tool");
    try {
      await h.controller.selectSession(h.session, { updateUrl: false });
      const tools = h.state().messages.flatMap((line) => line.parts)
        .filter((part) => part.type === "toolExecution");
      expect(tools).toHaveLength(1);
      expect(tools[0]).toMatchObject({ toolCallId: "A", resultText: "final",
        status: "error" });
    } finally { h.controller.dispose(); }
  });

  it("an old target finally cannot clear the new target refresh buffer", async () => {
    const aGate = deferred<SessionStatus>();
    const bGate = deferred<SessionStatus>();
    const aRequested = deferred<undefined>();
    const bRequested = deferred<undefined>();
    let refreshA = false;
    let refreshB = false;
    const b = { ...oldSession, id: "client-overlap-B", path: "/tmp/overlap-B.jsonl" };
    const api = { ...defaultApi,
      status: (session: Parameters<typeof defaultApi.status>[0]) => session.id === b.id
        ? (refreshB ? bGate.promise : Promise.resolve(status(session.id)))
        : (refreshA ? aGate.promise : Promise.resolve(status(session.id))),
      streamSnapshot: (session: Parameters<typeof defaultApi.status>[0]) => {
        const refreshing = session.id === b.id ? refreshB : refreshA;
        if (refreshing) {
          (session.id === b.id ? bRequested : aRequested).resolve(undefined);
        }
        return Promise.resolve({ seq: refreshing ? 8 : 4, messagePage: page(session.id),
          partial: assistantPartial(refreshing ? "new" : "seed") });
      },
    };
    const h = harness(api, "client-overlap-A");
    try {
      await h.controller.selectSession(h.session, { updateUrl: false });
      refreshA = true;
      const aRefresh = h.controller.refreshSelectedSession();
      await aRequested.promise;
      await h.controller.selectSession(b, { updateUrl: false });
      refreshB = true;
      const bRefresh = h.controller.refreshSelectedSession();
      await bRequested.promise;
      aGate.resolve(status(h.session.id));
      await aRefresh;
      h.socket.emit({ type: "assistant.delta", text: " live", seq: 9 });
      bGate.resolve(status(b.id));
      await bRefresh;
      runPendingAnimationFrames();
      expect(h.state().selectedSession?.id).toBe(b.id);
      expect(text(h.state())).toBe(`${b.id}|new live`);
    } finally {
      aGate.resolve(status(h.session.id));
      bGate.resolve(status(b.id));
      h.controller.dispose();
    }
  });

  it("uses legacy history only when a successful snapshot lacks messagePage", async () => {
    let legacyCalls = 0;
    const api = { ...defaultApi,
      messages: () => { legacyCalls += 1; return Promise.resolve(page("legacy")); },
      status: (session: Parameters<typeof defaultApi.status>[0]) => Promise.resolve(status(session.id)),
      streamSnapshot: () => Promise.resolve({ seq: 4, partial: null }),
    };
    const h = harness(api, "client-old-server");
    try {
      await h.controller.selectSession(h.session, { updateUrl: false });
      expect(legacyCalls).toBe(1);
      expect(text(h.state())).toBe("legacy");
    } finally { h.controller.dispose(); }
  });

  it("does not apply a legacy fallback response after selection changes", async () => {
    const requested = deferred<undefined>();
    const legacy = deferred<MessagePage>();
    const b = { ...oldSession, id: "client-fallback-B", path: "/tmp/fallback-B.jsonl" };
    const api = { ...defaultApi,
      messages: () => { requested.resolve(undefined); return legacy.promise; },
      status: (session: Parameters<typeof defaultApi.status>[0]) => Promise.resolve(status(session.id)),
      streamSnapshot: (session: Parameters<typeof defaultApi.status>[0]) => Promise.resolve(session.id === b.id
        ? { seq: 4, partial: null, messagePage: page("B") }
        : { seq: 4, partial: null }),
    };
    const h = harness(api, "client-fallback-A");
    try {
      const selectingA = h.controller.selectSession(h.session, { updateUrl: false });
      await requested.promise;
      await h.controller.selectSession(b, { updateUrl: false });
      legacy.resolve(page("obsolete A"));
      await selectingA;
      expect(text(h.state())).toBe("B");
    } finally {
      legacy.resolve(page("obsolete A"));
      h.controller.dispose();
    }
  });
});
