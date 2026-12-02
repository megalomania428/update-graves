import { describe, expect, it } from "vitest";
import { groupChatMessages } from "./chatGroups";
import { normalizeMessages } from "./chatMessages";
import { applyTranscriptEvent } from "./chatTranscript";
import type { ChatLine } from "./components/shared";
import type { SessionUiEvent } from "./sessionSocket";

const TIME = "2026-11-29T12:00:00.000Z";

function notice(entryId: string, text: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { role: "notice", customType: "llm-retry", level: "warning", text, entryId, timestamp: TIME, ...extra };
}

function apply(messages: ChatLine[], event: SessionUiEvent): ChatLine[] {
  return applyTranscriptEvent(messages, event) ?? messages;
}

describe("chat notice lines", () => {
  it("normalizes a notice into its own line with its level, type, text, details and time", () => {
    expect(normalizeMessages([notice("n1", "retry", { details: "a\n  b", textTruncated: true, detailsTruncated: true })])).toEqual([
      {
        role: "notice",
        parts: [{ type: "notice", customType: "llm-retry", level: "warning", text: "retry", textTruncated: true, details: "a\n  b", detailsTruncated: true, entryId: "n1" }],
        meta: { timestamp: TIME },
      },
    ]);
    expect(normalizeMessages([notice("n2", "odd", { level: "fatal", details: "" })])[0]?.parts).toEqual([
      { type: "notice", customType: "llm-retry", level: "info", text: "odd", entryId: "n2" },
    ]);
    expect(normalizeMessages([notice("n3", "")])).toEqual([]);
  });

  it("keeps a notice out of event groups as a card of its own", () => {
    const messages = normalizeMessages([
      { role: "system", source: "compaction", content: "Compacted history:\n\none" },
      notice("n1", "between"),
      { role: "system", source: "compaction", content: "Compacted history:\n\ntwo" },
    ]);

    const groups = groupChatMessages(messages);

    expect(groups.map((group) => group.kind)).toEqual(["group", "message", "group"]);
    expect(groups[1]).toMatchObject({ kind: "message", index: 1, message: { role: "notice" } });
  });

  it("inserts a live notice before the streaming answer and keeps the answer one card", () => {
    let lines = normalizeMessages([{ role: "user", content: "question", timestamp: TIME }]);
    lines = apply(lines, { type: "assistant.delta", text: "partial", streamId: "s1" });
    lines = apply(lines, { type: "message.append", message: notice("n1", "retrying", { beforeStreamId: "s1" }) });

    expect(lines.map((line) => line.role)).toEqual(["user", "notice", "assistant"]);

    lines = apply(lines, { type: "assistant.delta", text: " answer", streamId: "s1" });
    lines = apply(lines, { type: "message.end", message: { role: "assistant", provider: "fake", model: "fake-model", content: [{ type: "text", text: "partial answer" }], streamId: "s1" } });

    expect(lines.map((line) => line.role)).toEqual(["user", "notice", "assistant"]);
    expect(lines[2]?.parts).toEqual([{ type: "text", text: "partial answer" }]);
  });

  it("appends a live notice without a known streaming answer at the end", () => {
    const history = normalizeMessages([{ role: "user", content: "question" }, { role: "assistant", content: "answer" }]);

    const lines = apply(apply(history, { type: "message.append", message: notice("n1", "gone", { beforeStreamId: "s-old" }) }), { type: "message.append", message: notice("n2", "idle") });

    expect(lines.map((line) => line.role)).toEqual(["user", "assistant", "notice", "notice"]);
  });

  it("puts the final prompt after notices appended after its echo, without a duplicate", () => {
    let lines = apply([], { type: "message.append", message: { role: "user", content: "question", echo: true, timestamp: TIME } });
    lines = apply(lines, { type: "message.append", message: notice("n1", "context loaded") });
    lines = apply(lines, { type: "message.end", message: { role: "user", content: [{ type: "text", text: "question" }], timestamp: TIME } });

    expect(lines.map((line) => line.role)).toEqual(["notice", "user"]);
    expect(lines.map((line) => line.role)).toEqual(normalizeMessages([notice("n1", "context loaded"), { role: "user", content: "question" }]).map((line) => line.role));
  });

  it("removes the echo of a snapshot joined in the middle of an input hook", () => {
    let lines = normalizeMessages([{ role: "user", content: "question", echo: true }]);
    lines = apply(lines, { type: "message.append", message: notice("n1", "context loaded") });
    lines = apply(lines, { type: "message.end", message: { role: "user", content: "question", timestamp: TIME } });

    expect(lines.map((line) => line.role)).toEqual(["notice", "user"]);
    expect(lines[1]?.promptEcho).toBeUndefined();
  });

  it("keeps an earlier prompt of the same text when the new prompt has no echo", () => {
    const history = normalizeMessages([{ role: "user", content: "go" }]);
    let lines = apply(history, { type: "message.append", message: notice("n1", "one") });
    lines = apply(lines, { type: "message.append", message: notice("n2", "two") });
    lines = apply(lines, { type: "message.end", message: { role: "user", content: "go", timestamp: TIME } });
    const expected = normalizeMessages([{ role: "user", content: "go" }, notice("n1", "one"), notice("n2", "two"), { role: "user", content: "go" }]);

    expect(lines.map((line) => line.role)).toEqual(["user", "notice", "notice", "user"]);
    expect(lines.map((line) => line.role)).toEqual(expected.map((line) => line.role));
    expect(lines.map((line) => line.parts)).toEqual(expected.map((line) => line.parts));
  });

  it("removes only the marked echo when an earlier prompt has the same text", () => {
    let lines = normalizeMessages([{ role: "user", content: "go" }, { role: "assistant", content: "done" }]);
    lines = apply(lines, { type: "message.append", message: { role: "user", content: "go", echo: true } });
    lines = apply(lines, { type: "message.append", message: notice("n1", "context loaded") });
    lines = apply(lines, { type: "message.end", message: { role: "user", content: "go", timestamp: TIME } });

    expect(lines.map((line) => line.role)).toEqual(["user", "assistant", "notice", "user"]);
  });

  it("does not duplicate a notice already shown from history", () => {
    const history = normalizeMessages([{ role: "user", content: "question" }, notice("n1", "retrying")]);

    expect(apply(history, { type: "message.append", message: notice("n1", "retrying") })).toBe(history);
    const live = apply(apply([], { type: "message.append", message: notice("n2", "once") }), { type: "message.append", message: notice("n2", "once") });
    expect(live).toHaveLength(1);
  });
  describe("a notice written while a `!` command runs", () => {
    const bash = (exclude = false) => ({ role: "bashExecution", command: "echo hi", output: "hi\n", exitCode: 0, cancelled: false, truncated: false, timestamp: TIME, ...(exclude ? { excludeFromContext: true } : {}) });
    const textOf = (lines: ChatLine[]) => lines.map((line) => ({ role: line.role, parts: line.parts }));
    const started = (exclude = false) => apply([], { type: "shell.start", command: "echo hi", excludeFromContext: exclude, at: TIME });
    const finish = (lines: ChatLine[]) => apply(lines, { type: "shell.end", output: "hi\n", exitCode: 0, cancelled: false, truncated: false, at: TIME });

    it.each([false, true])("keeps one command card with all its output and exit code (excluded: %s)", (exclude) => {
      let lines = apply(started(exclude), { type: "message.append", message: notice("n1", "while it runs") });
      lines = apply(lines, { type: "shell.chunk", chunk: "hi\n" });
      lines = finish(lines);

      expect(lines.map((line) => line.role)).toEqual(["notice", "bash"]);
      expect(textOf(lines)).toEqual(textOf(normalizeMessages([notice("n1", "while it runs"), bash(exclude)])));
    });

    it("keeps the order of two notices written while it runs", () => {
      let lines = apply(started(), { type: "message.append", message: notice("n1", "one") });
      lines = apply(lines, { type: "message.append", message: notice("n2", "two") });
      lines = finish(apply(lines, { type: "shell.chunk", chunk: "hi\n" }));

      expect(textOf(lines)).toEqual(textOf(normalizeMessages([notice("n1", "one"), notice("n2", "two"), bash()])));
    });

    it("puts a notice written after the command ended behind it", () => {
      let lines = finish(apply(started(), { type: "shell.chunk", chunk: "hi\n" }));
      lines = apply(lines, { type: "message.append", message: notice("n1", "after") });

      expect(lines.map((line) => line.role)).toEqual(["bash", "notice"]);
      expect(textOf(lines)).toEqual(textOf(normalizeMessages([bash(), notice("n1", "after")])));
    });

    it("puts a notice behind a command that history already holds", () => {
      const lines = apply(normalizeMessages([bash()]), { type: "message.append", message: notice("n1", "after") });

      expect(lines.map((line) => line.role)).toEqual(["bash", "notice"]);
    });
  });

  describe("tool-result images behind a notice", () => {
    const image = { type: "image" as const, mimeType: "image/png", data: "RklOQUw=" };
    const otherImage = { type: "image" as const, mimeType: "image/png", data: "T1RIRVI=" };
    const call = (id: string, path: string) => ({ type: "toolCall", id, name: "read", arguments: { path } });
    const result = (id: string, img: typeof image, stamp: string) => ({
      role: "toolResult",
      toolCallId: id,
      toolName: "read",
      content: [{ type: "text", text: `Read ${id}` }, img],
      isError: false,
      timestamp: stamp,
    });
    const answer = (calls: ReturnType<typeof call>[]) => ({ role: "assistant", provider: "fake", model: "fake-model", content: calls, stopReason: "toolUse", timestamp: TIME, streamId: "s1" });
    // Times of execution differ between live and history; the rest of a line has to match.
    const shape = (lines: ChatLine[]) => lines.map((line) => ({
      role: line.role,
      parts: line.parts.map((part) => part.type === "toolExecution" ? { ...part, startedAt: undefined, endedAt: undefined } : part),
    }));
    const live = (calls: ReturnType<typeof call>[], finish: (lines: ChatLine[]) => ChatLine[]): ChatLine[] => {
      let lines = apply([], { type: "assistant.delta", text: "", streamId: "s1" });
      lines = apply(lines, { type: "message.end", message: answer(calls) });
      for (const item of calls) lines = apply(lines, { type: "tool.start", toolName: "read", toolCallId: item.id, summary: item.arguments.path, args: item.arguments });
      return finish(lines);
    };
    const end = (lines: ChatLine[], id: string, img: typeof image, stamp: string): ChatLine[] => {
      const message = result(id, img, stamp);
      const ended = apply(lines, { type: "tool.end", toolName: "read", toolCallId: id, text: `Read ${id}\n[image]`, isError: false, content: message.content });
      return apply(ended, { type: "message.end", message });
    };

    it("puts the images of one call after a notice written while it ran, as history does", () => {
      const calls = [call("c1", "a.png")];
      const lines = live(calls, (started) => end(apply(started, { type: "message.append", message: notice("n1", "running") }), "c1", image, TIME));
      const history = normalizeMessages([answer(calls), notice("n1", "running"), result("c1", image, TIME)]);

      expect(lines.map((line) => line.role)).toEqual(["tool", "notice", "tool"]);
      expect(lines[0]?.parts.some((part) => part.type === "image")).toBe(false);
      expect(lines[2]?.parts).toEqual([image]);
      expect(lines[2]?.meta).toEqual({ timestamp: TIME });
      expect(shape(lines)).toEqual(shape(history));
    });

    it("puts the images of the first of two calls after a notice that follows both cards", () => {
      const calls = [call("c1", "a.png"), call("c2", "b.txt")];
      const lines = live(calls, (started) => {
        const noted = apply(started, { type: "message.append", message: notice("n1", "running") });
        const first = end(noted, "c1", image, TIME);
        return apply(first, { type: "message.end", message: { role: "toolResult", toolCallId: "c2", toolName: "read", content: [{ type: "text", text: "plain" }], isError: false, timestamp: TIME } });
      });
      const history = normalizeMessages([
        answer(calls),
        notice("n1", "running"),
        result("c1", image, TIME),
        { role: "toolResult", toolCallId: "c2", toolName: "read", content: [{ type: "text", text: "plain" }], isError: false, timestamp: TIME },
      ]);

      expect(lines.map((line) => line.role)).toEqual(["tool", "tool", "notice", "tool"]);
      expect(shape(lines)).toEqual(shape(history));
    });

    it("keeps the images of two calls in the order of their results behind a notice", () => {
      const calls = [call("c1", "a.png"), call("c2", "b.png")];
      const lines = live(calls, (started) => {
        const noted = apply(started, { type: "message.append", message: notice("n1", "running") });
        return end(end(noted, "c1", image, TIME), "c2", otherImage, TIME);
      });
      const history = normalizeMessages([answer(calls), notice("n1", "running"), result("c1", image, TIME), result("c2", otherImage, TIME)]);

      expect(lines.map((line) => line.role)).toEqual(["tool", "tool", "notice", "tool", "tool"]);
      expect(shape(lines)).toEqual(shape(history));
    });

    it("keeps the images in the card without a notice after it", () => {
      const calls = [call("c1", "a.png"), call("c2", "b.png")];
      const lines = live(calls, (started) => end(end(started, "c1", image, TIME), "c2", otherImage, TIME));

      expect(lines.map((line) => line.role)).toEqual(["tool", "tool"]);
      expect(lines[0]?.parts.filter((part) => part.type === "image")).toEqual([image]);
      expect(lines[1]?.parts.filter((part) => part.type === "image")).toEqual([otherImage]);
    });

    it("keeps a notice written before the cards from moving the images", () => {
      const calls = [call("c1", "a.png")];
      const lines = apply([], { type: "message.append", message: notice("n0", "before") });
      const done = end(live(calls, (started) => [...lines, ...started]), "c1", image, TIME);

      expect(done.map((line) => line.role)).toEqual(["notice", "tool"]);
      expect(done[1]?.parts.filter((part) => part.type === "image")).toEqual([image]);
    });

    it("does not add a second image line when a result ends again", () => {
      const calls = [call("c1", "a.png")];
      const once = live(calls, (started) => end(apply(started, { type: "message.append", message: notice("n1", "running") }), "c1", image, TIME));
      const twice = apply(once, { type: "message.end", message: result("c1", image, TIME) });

      expect(twice.map((line) => line.role)).toEqual(["tool", "notice", "tool"]);
      expect(twice).toEqual(once);
    });

    it("replaces the provisional image line with the final one", () => {
      const calls = [call("c1", "a.png")];
      const started = live(calls, (lines) => apply(lines, { type: "message.append", message: notice("n1", "running") }));
      const provisional = apply(started, { type: "tool.end", toolName: "read", toolCallId: "c1", text: "Read c1\n[image]", isError: false, content: [{ type: "text", text: "Read c1" }, otherImage] });
      const final = apply(provisional, { type: "message.end", message: result("c1", image, TIME) });

      expect(provisional.at(-1)?.parts).toEqual([otherImage]);
      expect(final.map((line) => line.role)).toEqual(["tool", "notice", "tool"]);
      expect(final.at(-1)?.parts).toEqual([image]);
    });

    describe("with several results of one answer", () => {
      const startOf = (lines: ChatLine[], id: string) => apply(lines, { type: "tool.start", toolName: "read", toolCallId: id, summary: `${id}.png`, args: { path: `${id}.png` } });
      const toolEnd = (lines: ChatLine[], id: string, img: typeof image) => apply(lines, { type: "tool.end", toolName: "read", toolCallId: id, text: `Read ${id}\n[image]`, isError: false, content: result(id, img, TIME).content });
      const messageEnd = (lines: ChatLine[], id: string, img: typeof image) => apply(lines, { type: "message.end", message: result(id, img, TIME) });
      const withNotice = (lines: ChatLine[]) => apply(lines, { type: "message.append", message: notice("n1", "running") });
      const answered = (ids: string[]) => apply(apply([], { type: "assistant.delta", text: "", streamId: "s1" }), { type: "message.end", message: answer(ids.map((id) => call(id, `${id}.png`))) });
      const imageRows = (lines: ChatLine[]) => lines.filter((line) => line.role === "tool" && line.parts.every((part) => part.type === "image")).map((line) => line.parts.map((part) => part.type === "image" ? part.data : ""));
      const same = { ...image, data: "U0FNRQ==" };
      const first = { ...image, data: "QUFB" };
      const second = { ...image, data: "QkJC" };

      it("keeps one line for each of two results with equal images (parallel, notice during the tools)", () => {
        let lines = startOf(startOf(answered(["c1", "c2"]), "c1"), "c2");
        lines = toolEnd(lines, "c1", same);
        lines = withNotice(lines);
        lines = toolEnd(lines, "c2", same);
        lines = messageEnd(lines, "c1", same);

        expect(imageRows(lines)).toHaveLength(2);

        lines = messageEnd(lines, "c2", same);
        const history = normalizeMessages([answer([call("c1", "c1.png"), call("c2", "c2.png")]), notice("n1", "running"), result("c1", same, TIME), result("c2", same, TIME)]);

        expect(imageRows(lines)).toHaveLength(2);
        expect(shape(lines)).toEqual(shape(history));
      });

      it("puts the lines of different images in the order of the results (parallel)", () => {
        let lines = startOf(startOf(answered(["c1", "c2"]), "c1"), "c2");
        lines = toolEnd(lines, "c1", first);
        lines = withNotice(lines);
        lines = toolEnd(lines, "c2", second);
        lines = messageEnd(lines, "c1", first);

        expect(imageRows(lines)).toEqual([[second.data], [first.data]]);

        lines = messageEnd(lines, "c2", second);
        const history = normalizeMessages([answer([call("c1", "c1.png"), call("c2", "c2.png")]), notice("n1", "running"), result("c1", first, TIME), result("c2", second, TIME)]);

        expect(imageRows(lines)).toEqual([[first.data], [second.data]]);
        expect(shape(lines)).toEqual(shape(history));
      });

      it("matches history for sequential calls with equal images and a notice between the ends", () => {
        let lines = startOf(answered(["c1", "c2"]), "c1");
        lines = toolEnd(lines, "c1", same);
        lines = withNotice(lines);
        lines = messageEnd(lines, "c1", same);
        lines = toolEnd(startOf(lines, "c2"), "c2", same);
        lines = messageEnd(lines, "c2", same);
        const history = normalizeMessages([answer([call("c1", "c1.png"), call("c2", "c2.png")]), notice("n1", "running"), result("c1", same, TIME), result("c2", same, TIME)]);

        expect(imageRows(lines)).toHaveLength(2);
        expect(shape(lines)).toEqual(shape(history));
      });

      it("loses no line at any result of a parallel run in pi order and ends as history", () => {
        const ids = ["c1", "c2", "c3"];
        const images: Record<string, typeof image> = { c1: same, c2: second, c3: same };
        let lines = ids.reduce((next, id) => startOf(next, id), answered(ids));
        lines = withNotice(lines);
        lines = toolEnd(lines, "c2", second);
        lines = toolEnd(lines, "c1", same);
        lines = toolEnd(lines, "c3", same);

        expect(imageRows(lines)).toHaveLength(3);

        for (const id of ids) {
          lines = messageEnd(lines, id, images[id] ?? same);
          expect(imageRows(lines)).toHaveLength(3);
          expect(lines.filter((line) => line.role === "notice")).toHaveLength(1);
        }
        const history = normalizeMessages([
          answer(ids.map((id) => call(id, `${id}.png`))),
          notice("n1", "running"),
          ...ids.map((id) => result(id, images[id] ?? same, TIME)),
        ]);

        expect(shape(lines)).toEqual(shape(history));
        expect(imageRows(lines)).toEqual([[same.data], [second.data], [same.data]]);
      });

      it("lets history rows be replaced by a repeated result of the same call", () => {
        const calls = [call("c1", "c1.png"), call("c2", "c2.png")];
        const history = normalizeMessages([answer(calls), notice("n1", "running"), result("c1", same, TIME), result("c2", same, TIME)]);
        const repeated = messageEnd(history, "c2", same);

        expect(imageRows(repeated)).toHaveLength(2);
        expect(shape(repeated)).toEqual(shape(history));
      });
    });

    describe("with a call id repeated by the next answer", () => {
      const calls = [call("call_1", "a.png")];
      const earlier = [answer(calls), result("call_1", image, TIME)];
      const next = { ...answer(calls), streamId: "s2" };
      const run = (later: ReturnType<typeof result>) => {
        let lines = normalizeMessages(earlier);
        lines = apply(lines, { type: "assistant.delta", text: "", streamId: "s2" });
        lines = apply(lines, { type: "message.end", message: next });
        lines = apply(lines, { type: "tool.start", toolName: "read", toolCallId: "call_1", summary: "a.png", args: { path: "a.png" } });
        lines = apply(lines, { type: "message.append", message: notice("n1", "running") });
        const ended = apply(lines, { type: "tool.end", toolName: "read", toolCallId: "call_1", text: "Read call_1", isError: false, content: later.content });
        return { ended, done: apply(ended, { type: "message.end", message: later }) };
      };
      const imageRows = (lines: ChatLine[]) => lines.filter((line) => line.parts.length > 0 && line.parts.every((part) => part.type === "image")).map((line) => line.parts.map((part) => part.type === "image" ? part.data : ""));

      it("keeps the images of the earlier answer and adds those of the new one", () => {
        const later = result("call_1", otherImage, TIME);
        const { ended, done } = run(later);
        const history = normalizeMessages([...earlier, next, notice("n1", "running"), later]);

        expect(imageRows(ended)).toEqual([[image.data], [otherImage.data]]);
        expect(imageRows(done)).toEqual([[image.data], [otherImage.data]]);
        expect(done.map((line) => line.role)).toEqual(["tool", "tool", "tool", "notice", "tool"]);
        expect(shape(done)).toEqual(shape(history));
      });

      it("keeps the images of the earlier answer when the new result has none", () => {
        const later = { ...result("call_1", otherImage, TIME), content: [{ type: "text", text: "Read call_1" }] };
        const { ended, done } = run(later);
        const history = normalizeMessages([...earlier, next, notice("n1", "running"), later]);

        expect(imageRows(ended)).toEqual([[image.data]]);
        expect(imageRows(done)).toEqual([[image.data]]);
        expect(shape(done)).toEqual(shape(history));
      });
    });
  });
});
