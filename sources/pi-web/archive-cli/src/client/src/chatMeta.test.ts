import { describe, expect, it } from "vitest";
import { chatGroupMetaSegments, chatMessageMetaSegments, chatMetaFirstIndexes, chatSpanSegments, chatTokenSegment, chatToolAnswerHeaderIndexes, chatTurnDurations, formatChatDuration, formatChatTimestamp, formatChatTokens, metaSegmentsText, sumChatUsage } from "./chatMeta";
import type { ChatLine, ChatUsage } from "./components/shared";

const local = (seconds: number) => new Date(2026, 9, 22, 14, 5, seconds).toISOString();
const titles = { duration: "Run time", start: "Started at", end: "Finished at" };
const usage: ChatUsage = { input: 126, output: 66, cacheRead: 63_488, cacheWrite: 1234, reasoning: 15, totalTokens: 64_914 };

describe("formatChatTimestamp", () => {
  it("formats local time as YYYY-MM-DD HH:mm:ss", () => {
    expect(formatChatTimestamp(local(31))).toBe("2026-10-22 14:05:31");
  });

  it("returns undefined for a missing or invalid value", () => {
    expect(formatChatTimestamp(undefined)).toBeUndefined();
    expect(formatChatTimestamp("not a date")).toBeUndefined();
  });
});

describe("formatChatDuration", () => {
  it("uses seconds, minutes and hours without spaces", () => {
    expect(formatChatDuration(0)).toBe("0s");
    expect(formatChatDuration(45_000)).toBe("45s");
    expect(formatChatDuration(59_500)).toBe("1m0s");
    expect(formatChatDuration(65_000)).toBe("1m5s");
    expect(formatChatDuration(3_723_000)).toBe("1h2m3s");
  });

  it("rejects negative spans", () => {
    expect(formatChatDuration(-1)).toBeUndefined();
  });
});

describe("formatChatTokens", () => {
  it("keeps up to two decimals without trailing zeros", () => {
    expect(formatChatTokens(126)).toBe("126");
    expect(formatChatTokens(1234)).toBe("1.23k");
    expect(formatChatTokens(63_488)).toBe("63.49k");
    expect(formatChatTokens(48_000)).toBe("48k");
    expect(formatChatTokens(4200)).toBe("4.2k");
    expect(formatChatTokens(999_999)).toBe("1M");
    expect(formatChatTokens(1_234_567)).toBe("1.23M");
  });
});

describe("chatTokenSegment", () => {
  it("shows the six counters with tooltips", () => {
    expect(metaSegmentsText([chatTokenSegment(usage)])).toBe("↑126 ↓66 ⤴1.23k ⤵63.49k ∴15 Σ64.91k");
    expect(chatTokenSegment(usage).map((piece) => piece.title)).toEqual([
      "Input tokens",
      "Output tokens, reasoning included",
      "Cache write tokens",
      "Cache read tokens",
      "Reasoning tokens, part of the output",
      "Total tokens",
    ]);
  });

  it("marks a missing reasoning breakdown", () => {
    const unreported: ChatUsage = { input: 126, output: 66, cacheRead: 63_488, cacheWrite: 1234, totalTokens: 64_914 };
    const piece = chatTokenSegment(unreported, " (scope)")[4];
    expect(piece).toEqual({ text: "∴∅", title: "Reasoning tokens: not reported by the provider (scope)" });
  });
});

describe("sumChatUsage", () => {
  it("counts a shared usage object once and sums reported reasoning only", () => {
    const other: ChatUsage = { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, totalTokens: 10 };
    const meta = { usage };
    const lines: ChatLine[] = [
      { role: "assistant", parts: [{ type: "text", text: "a" }], meta },
      { role: "tool", parts: [{ type: "toolExecution", toolName: "bash", summary: "ls", status: "success", usage: other }], meta },
    ];
    expect(sumChatUsage(lines)).toEqual({ input: 127, output: 68, cacheRead: 63_491, cacheWrite: 1238, totalTokens: 64_924, reasoning: 15 });
    expect(sumChatUsage([{ role: "tool", parts: [{ type: "toolExecution", toolName: "bash", summary: "ls", status: "success", usage: other }] }])?.reasoning).toBeUndefined();
    expect(sumChatUsage([{ role: "user", parts: [{ type: "text", text: "hi" }] }])).toBeUndefined();
  });
});

describe("chatSpanSegments", () => {
  it("puts the duration before the start date and the zone into the date tooltip", () => {
    const segments = chatSpanSegments(local(0), local(65), titles);
    expect(metaSegmentsText(segments)).toBe("1m5s · 2026-10-22 14:05:00");
    expect(segments[0]?.[0]?.title).toBe("Run time");
    expect(segments[1]?.[0]?.title).toMatch(/^Started at: 2026-10-22 14:05:00 GMT[+-]\d\d:\d\d/);
  });

  it("shows only the start while running and only the end when the start is unknown", () => {
    expect(metaSegmentsText(chatSpanSegments(local(0), undefined, titles))).toBe("2026-10-22 14:05:00");
    const endOnly = chatSpanSegments(undefined, local(9), titles);
    expect(metaSegmentsText(endOnly)).toBe("2026-10-22 14:05:09");
    expect(endOnly[0]?.[0]?.title).toMatch(/^Finished at: /);
    expect(chatSpanSegments(undefined, undefined, titles)).toEqual([]);
  });
});

describe("chatMessageMetaSegments", () => {
  it("orders tokens, durations, date and model:level", () => {
    const line: ChatLine = {
      role: "assistant",
      parts: [],
      meta: { timestamp: local(0), completedAt: local(12), usage, model: { provider: "p", id: "vendor/model" }, thinkingLevel: "high" },
    };
    const segments = chatMessageMetaSegments(line, 185_000);
    expect(metaSegmentsText(segments)).toBe("↑126 ↓66 ⤴1.23k ⤵63.49k ∴15 Σ64.91k · 12s Σ 3m5s · 2026-10-22 14:05:00 · model:high");
    expect(segments[1]?.map((piece) => piece.title)).toEqual(["Generation time of this message", "Whole turn time: from the user message to the end of this answer"]);
    expect(segments[3]?.[0]?.title).toBe("Model and reasoning level");
  });

  it("returns no segments without metadata", () => {
    expect(chatMessageMetaSegments({ role: "user", parts: [] })).toEqual([]);
  });

  it("titles the duration of an answer shown on its tool card as generation time", () => {
    const line: ChatLine = { role: "tool", parts: [], meta: { timestamp: local(0), completedAt: local(2) } };
    expect(chatMessageMetaSegments(line)[0]?.[0]?.title).toBe(chatMessageMetaSegments({ ...line, role: "assistant" })[0]?.[0]?.title);
    expect(chatMessageMetaSegments({ ...line, role: "bash" })[0]?.[0]?.title).toBe("Run time");
  });
});

describe("chatTurnDurations", () => {
  const user: ChatLine = { role: "user", parts: [{ type: "text", text: "go" }], meta: { timestamp: local(0) } };
  const step: ChatLine = { role: "assistant", parts: [{ type: "text", text: "step" }], meta: { timestamp: local(1), completedAt: local(2), stopReason: "toolUse" } };
  const tool: ChatLine = { role: "tool", parts: [{ type: "toolExecution", toolName: "bash", summary: "ls", status: "success" }] };
  const final: ChatLine = { role: "assistant", parts: [{ type: "text", text: "done" }], meta: { timestamp: local(3), completedAt: local(5), stopReason: "stop" } };

  it("measures a turn from the user line to the final answer", () => {
    expect(chatTurnDurations([user, step, tool, final], 10)).toEqual(new Map([[13, 5000]]));
  });

  it("skips a turn made of a single answer", () => {
    expect(chatTurnDurations([user, final]).size).toBe(0);
  });

  it("skips answers without a user line before them", () => {
    expect(chatTurnDurations([step, final]).size).toBe(0);
  });

  it("moves the total from a retried error answer to the final answer", () => {
    const failed: ChatLine = { role: "assistant", parts: [{ type: "text", text: "oops" }], meta: { timestamp: local(1), completedAt: local(2), stopReason: "error" } };
    expect(chatTurnDurations([user, failed, final])).toEqual(new Map([[2, 5000]]));
  });

  it("keeps the start for a steer and starts a follow-up after the previous turn", () => {
    const steer: ChatLine = { role: "user", parts: [{ type: "text", text: "also" }], meta: { timestamp: local(2) } };
    expect(chatTurnDurations([user, step, tool, steer, final])).toEqual(new Map([[4, 5000]]));
    const followUp: ChatLine = { role: "user", parts: [{ type: "text", text: "next" }], meta: { timestamp: local(1) } };
    const nextFinal: ChatLine = { role: "assistant", parts: [{ type: "text", text: "ok" }], meta: { timestamp: local(6), completedAt: local(9), stopReason: "stop" } };
    expect(chatTurnDurations([user, step, tool, final, followUp, step, nextFinal]).get(6)).toBe(4000);
  });

  it("ignores a user line without a time", () => {
    const optimistic: ChatLine = { role: "user", parts: [{ type: "text", text: "!ls" }] };
    expect(chatTurnDurations([user, step, optimistic, tool, final])).toEqual(new Map([[4, 5000]]));
  });

  it("treats a system error line as the answer and skips the repeat of an answer", () => {
    const errorMeta = { timestamp: local(3), completedAt: local(4), stopReason: "error" };
    const failedText: ChatLine = { role: "assistant", parts: [{ type: "text", text: "partial" }], meta: errorMeta };
    const failedCall: ChatLine = { role: "tool", parts: [{ type: "toolExecution", toolName: "bash", summary: "ls", status: "pending" }], meta: errorMeta };
    const failure: ChatLine = { role: "system", parts: [{ type: "text", text: "Model response failed" }], meta: errorMeta };
    const failureCopy: ChatLine = { ...failure, meta: { ...errorMeta } };
    const later: ChatLine = { role: "user", parts: [{ type: "text", text: "again" }], meta: { timestamp: local(50) } };
    expect(chatTurnDurations([user, step, tool, failure, later, final])).toEqual(new Map([[3, 4000]]));
    expect(chatTurnDurations([user, step, tool, failedText, failureCopy])).toEqual(new Map([[3, 4000]]));
    expect(chatTurnDurations([user, failedText, failedCall, failure, later, final])).toEqual(new Map([[1, 4000]]));
    expect(chatTurnDurations([user, failure, later, final]).size).toBe(0);
  });

  it("gives no second total to answers after a closed turn", () => {
    const later: ChatLine = { role: "assistant", parts: [{ type: "text", text: "later" }], meta: { timestamp: local(20), completedAt: local(30), stopReason: "stop" } };
    expect(chatTurnDurations([user, step, tool, final, step, later])).toEqual(new Map([[3, 5000]]));
  });

  it("starts a new turn after a turn that ended without an answer", () => {
    const stopped: ChatLine = { role: "tool", parts: [{ type: "toolExecution", toolName: "bash", summary: "ls", status: "error", startedAt: local(2), endedAt: local(4) }] };
    const later: ChatLine = { role: "user", parts: [{ type: "text", text: "next" }], meta: { timestamp: local(40) } };
    const nextStep: ChatLine = { role: "assistant", parts: [{ type: "text", text: "step" }], meta: { timestamp: local(41), completedAt: local(42), stopReason: "toolUse" } };
    const nextFinal: ChatLine = { role: "assistant", parts: [{ type: "text", text: "ok" }], meta: { timestamp: local(50), completedAt: local(55), stopReason: "stop" } };
    expect(chatTurnDurations([user, step, stopped, later, nextStep, tool, nextFinal])).toEqual(new Map([[6, 15000]]));
  });

  it("starts a new turn at a custom message after a turn ended by a tool", () => {
    const asked: ChatLine = { role: "tool", parts: [{ type: "toolExecution", toolName: "ask_user", summary: "ask", status: "success", startedAt: local(2), endedAt: local(4) }] };
    const answers: ChatLine = { role: "system", parts: [{ type: "text", text: "answers" }], meta: { timestamp: local(40) } };
    const nextStep: ChatLine = { role: "assistant", parts: [{ type: "text", text: "step" }], meta: { timestamp: local(41), completedAt: local(42), stopReason: "toolUse" } };
    const nextFinal: ChatLine = { role: "assistant", parts: [{ type: "text", text: "ok" }], meta: { timestamp: local(50), completedAt: local(55), stopReason: "stop" } };
    expect(chatTurnDurations([user, step, asked, answers, nextStep, tool, nextFinal])).toEqual(new Map([[6, 15000]]));
  });

  it("keeps the turn at a custom message during its work", () => {
    const running: ChatLine = { role: "tool", parts: [{ type: "toolExecution", toolName: "bash", summary: "ls", status: "success", startedAt: local(2), endedAt: local(4) }] };
    const notice: ChatLine = { role: "system", parts: [{ type: "text", text: "notice" }], meta: { timestamp: local(3) } };
    const done: ChatLine = { role: "assistant", parts: [{ type: "text", text: "done" }], meta: { timestamp: local(5), completedAt: local(10), stopReason: "stop" } };
    expect(chatTurnDurations([user, step, running, notice, done])).toEqual(new Map([[4, 10000]]));
  });

  it("keeps the turn at a custom message stored right after the calls it follows", () => {
    const running: ChatLine = { role: "tool", parts: [{ type: "toolExecution", toolName: "bash", summary: "ls", status: "success", startedAt: local(2), endedAt: local(4) }] };
    const notice: ChatLine = { role: "system", parts: [{ type: "text", text: "notice" }], meta: { timestamp: new Date(new Date(local(4)).getTime() + 2).toISOString() } };
    const done: ChatLine = { role: "assistant", parts: [{ type: "text", text: "done" }], meta: { timestamp: local(5), completedAt: local(10), stopReason: "stop" } };
    expect(chatTurnDurations([user, step, running, notice, done])).toEqual(new Map([[4, 10000]]));
  });

  it("keeps a steer after a call of unknown time", () => {
    const steer: ChatLine = { role: "user", parts: [{ type: "text", text: "also" }], meta: { timestamp: local(5) } };
    const done: ChatLine = { role: "assistant", parts: [{ type: "text", text: "done" }], meta: { timestamp: local(6), completedAt: local(15), stopReason: "stop" } };
    expect(chatTurnDurations([user, step, tool, steer, done])).toEqual(new Map([[4, 15000]]));
  });

  it("starts a new turn at a prompt after a call that never ended", () => {
    const call: ChatLine = { role: "tool", parts: [{ type: "toolExecution", toolName: "bash", summary: "ls", status: "running" }], ...(step.meta === undefined ? {} : { meta: step.meta }) };
    const later: ChatLine = { role: "user", parts: [{ type: "text", text: "next" }], meta: { timestamp: local(600) } };
    const nextStep: ChatLine = { role: "assistant", parts: [{ type: "text", text: "step" }], meta: { timestamp: local(601), completedAt: local(602), stopReason: "toolUse" } };
    const nextFinal: ChatLine = { role: "assistant", parts: [{ type: "text", text: "ok" }], meta: { timestamp: local(603), completedAt: local(605), stopReason: "stop" } };
    expect(chatTurnDurations([user, step, call, later, nextStep, tool, nextFinal])).toEqual(new Map([[6, 5000]]));
  });

  it("keeps the turn at a custom message stored after a compaction between its steps", () => {
    const running: ChatLine = { role: "tool", parts: [{ type: "toolExecution", toolName: "bash", summary: "ls", status: "success", startedAt: local(2), endedAt: local(4) }] };
    const compaction: ChatLine = { role: "system", source: "compaction", parts: [{ type: "text", text: "Compacted history" }], meta: { timestamp: local(30) } };
    const notice: ChatLine = { role: "system", parts: [{ type: "text", text: "notice" }], meta: { timestamp: new Date(new Date(local(30)).getTime() + 2).toISOString() } };
    const done: ChatLine = { role: "assistant", parts: [{ type: "text", text: "done" }], meta: { timestamp: local(31), completedAt: local(40), stopReason: "stop" } };
    expect(chatTurnDurations([user, step, running, compaction, notice, done])).toEqual(new Map([[5, 40000]]));
  });
});

describe("chatGroupMetaSegments", () => {
  const lines: ChatLine[] = [
    { role: "assistant", parts: [{ type: "thinking", text: "hm" }], meta: { timestamp: local(0), completedAt: local(3), usage } },
    { role: "tool", parts: [{ type: "toolExecution", toolName: "bash", summary: "ls", status: "success", startedAt: local(4), endedAt: local(65) }] },
  ];

  it("shows the tokens, the span and the first date", () => {
    const segments = chatGroupMetaSegments(lines, false);
    expect(metaSegmentsText(segments)).toBe("↑126 ↓66 ⤴1.23k ⤵63.49k ∴15 Σ64.91k · 1m5s · 2026-10-22 14:05:00");
    expect(segments[0]?.[0]?.title).toBe("Input tokens (sum in this group)");
  });

  it("shows no span for a live group", () => {
    expect(metaSegmentsText(chatGroupMetaSegments(lines, true))).toBe("↑126 ↓66 ⤴1.23k ⤵63.49k ∴15 Σ64.91k · 2026-10-22 14:05:00");
  });

  it("returns nothing without any time or usage", () => {
    expect(chatGroupMetaSegments([{ role: "tool", parts: [{ type: "toolExecution", toolName: "bash", summary: "ls", status: "running" }] }], false)).toEqual([]);
  });

  it("counts an answer split around its text only in the group of its first line", () => {
    const meta = { timestamp: local(0), completedAt: local(1), usage };
    const answer: ChatLine = { role: "assistant", parts: [{ type: "thinking", text: "hm" }], meta };
    const call: ChatLine = { role: "tool", parts: [{ type: "toolExecution", toolName: "bash", summary: "ls", status: "success", startedAt: local(2), endedAt: local(4) }], meta };
    const next: ChatLine = { role: "assistant", parts: [{ type: "thinking", text: "next" }], meta: { timestamp: local(5), completedAt: local(6) } };
    const firstIndexes = chatMetaFirstIndexes([answer, call, next], 10);
    expect(metaSegmentsText(chatGroupMetaSegments([call, next], false, 11, firstIndexes))).toBe("5s · 2026-10-22 14:05:01");
    expect(metaSegmentsText(chatGroupMetaSegments([answer], false, 10, firstIndexes))).toBe("↑126 ↓66 ⤴1.23k ⤵63.49k ∴15 Σ64.91k · 1s · 2026-10-22 14:05:00");
  });

  it("shows no span while a call of the group runs", () => {
    const done: ChatLine = { role: "tool", parts: [{ type: "toolExecution", toolName: "bash", summary: "ls", status: "success", startedAt: local(1), endedAt: local(3) }] };
    const runningCall: ChatLine = { role: "tool", parts: [{ type: "toolExecution", toolName: "bash", summary: "ls", status: "running", startedAt: local(2) }] };
    expect(metaSegmentsText(chatGroupMetaSegments([done, runningCall], false))).toBe("2026-10-22 14:05:01");
  });
});

describe("chatToolAnswerHeaderIndexes", () => {
  const card = (meta: ChatLine["meta"]): ChatLine => ({ role: "tool", parts: [{ type: "toolExecution", toolName: "bash", summary: "ls", status: "success" }], ...(meta === undefined ? {} : { meta }) });

  it("marks the first card of an answer made only of calls", () => {
    const meta = { timestamp: local(0), completedAt: local(2) };
    expect(chatToolAnswerHeaderIndexes([{ role: "user", parts: [], meta: { timestamp: local(0) } }, card(meta), card(meta)], 10)).toEqual(new Set([11]));
  });

  it("leaves the header of an answer with text on its text line", () => {
    const meta = { timestamp: local(0), completedAt: local(2) };
    expect(chatToolAnswerHeaderIndexes([{ role: "assistant", parts: [{ type: "text", text: "Checking" }], meta }, card(meta)], 0)).toEqual(new Set());
  });

  it("marks the first card of an answer still streaming", () => {
    const meta = { timestamp: local(0), model: { provider: "test", id: "model" } };
    expect(chatToolAnswerHeaderIndexes([card(meta), card(meta)], 4)).toEqual(new Set([4]));
  });

  it("leaves the header of a streaming answer to its text streamed after the calls", () => {
    const meta = { timestamp: local(0), model: { provider: "test", id: "model" } };
    expect(chatToolAnswerHeaderIndexes([card(meta), { role: "assistant", parts: [{ type: "text", text: "Done" }], meta: { timestamp: local(1) } }], 7)).toEqual(new Set());
  });

  it("keeps the header of a finished answer made only of calls before a later answer", () => {
    const meta = { timestamp: local(0), completedAt: local(2), model: { provider: "test", id: "model" } };
    expect(chatToolAnswerHeaderIndexes([card(meta), { role: "assistant", parts: [{ type: "text", text: "Done" }], meta: { timestamp: local(3) } }], 7)).toEqual(new Set([7]));
  });

  it("ignores cards without an answer's metadata", () => {
    expect(chatToolAnswerHeaderIndexes([card(undefined), card({ timestamp: local(3) })], 0)).toEqual(new Set());
  });

  it("marks a live call card that also holds its result image", () => {
    const meta = { timestamp: local(0), completedAt: local(2) };
    const withImage: ChatLine = { role: "tool", parts: [{ type: "toolExecution", toolName: "read", summary: "a.png", status: "success" }, { type: "image", mimeType: "image/png", data: "AA==" }], meta };
    expect(chatToolAnswerHeaderIndexes([withImage], 3)).toEqual(new Set([3]));
  });
});
