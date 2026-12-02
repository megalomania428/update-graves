import { describe, expect, it } from "vitest";
import { chatGroupPartLabel, groupChatMessages, summarizeChatGroup } from "./chatGroups";
import type { ChatLine } from "./components/shared";

const text = (role: ChatLine["role"], value: string): ChatLine => ({ role, parts: [{ type: "text", text: value }] });
const toolEvent = (n: number): ChatLine => ({ role: "tool", parts: [{ type: "toolResult", toolName: "read", text: `event ${String(n)}`, isError: false }] });

describe("groupChatMessages", () => {
  it("groups technical parts until a readable message is encountered", () => {
    const messages: ChatLine[] = [
      { role: "assistant", parts: [{ type: "thinking", text: "plan" }, { type: "toolCall", toolName: "read", summary: "file" }] },
      text("assistant", "visible answer"),
      { role: "tool", parts: [{ type: "toolResult", toolName: "read", text: "ok", isError: false }] },
    ];

    expect(groupChatMessages(messages, 10)).toEqual([
      { kind: "group", startIndex: 10, endIndex: 10, messages: [messages[0]] },
      { kind: "message", index: 11, message: text("assistant", "visible answer") },
      { kind: "group", startIndex: 12, endIndex: 12, messages: [messages[2]] },
    ]);
  });

  it("splits mixed readable and technical parts from a single message", () => {
    const messages: ChatLine[] = [
      { role: "assistant", parts: [{ type: "thinking", text: "hidden" }, { type: "text", text: "shown" }] },
    ];

    expect(groupChatMessages(messages)).toEqual([
      { kind: "group", startIndex: 0, endIndex: 0, messages: [{ role: "assistant", parts: [{ type: "thinking", text: "hidden" }] }] },
      { kind: "message", index: 0, message: { role: "assistant", parts: [{ type: "text", text: "shown" }] } },
    ]);
  });

  it("keeps skill reads out of event groups", () => {
    const messages: ChatLine[] = [
      { role: "assistant", parts: [{ type: "thinking", text: "plan" }, { type: "skillRead", name: "playwright", path: "/skills/playwright/SKILL.md" }] },
    ];

    expect(groupChatMessages(messages)).toEqual([
      { kind: "group", startIndex: 0, endIndex: 0, messages: [{ role: "assistant", parts: [{ type: "thinking", text: "plan" }] }] },
      { kind: "message", index: 0, message: { role: "skill", parts: [{ type: "skillRead", name: "playwright", path: "/skills/playwright/SKILL.md" }] } },
    ]);
  });

  it("keeps image content visible outside collapsed event groups", () => {
    const image = { type: "image" as const, mimeType: "image/png", data: "QUJD" };
    const messages: ChatLine[] = [
      { role: "tool", parts: [{ type: "toolResult", toolName: "read", text: "Read image file [image/png]", isError: false }, image] },
    ];

    expect(groupChatMessages(messages)).toEqual([
      {
        kind: "group",
        startIndex: 0,
        endIndex: 0,
        messages: [{ role: "tool", parts: [{ type: "toolResult", toolName: "read", text: "Read image file [image/png]", isError: false }] }],
      },
      { kind: "tool-image", index: 0, message: { role: "tool", parts: [image] }, toolName: "read" },
    ]);
  });

  it("preserves image metadata when splitting technical and readable parts", () => {
    const meta = { timestamp: "2026-07-13T22:00:00.000Z" };
    const image = { type: "image" as const, mimeType: "image/webp", data: "QUJD" };
    const message: ChatLine = { role: "tool", parts: [{ type: "toolResult", toolName: "read", text: "ok", isError: false }, image], meta };

    expect(groupChatMessages([message])).toEqual([
      { kind: "group", startIndex: 0, endIndex: 0, messages: [{ role: "tool", parts: [message.parts[0]], meta }] },
      { kind: "tool-image", index: 0, message: { role: "tool", parts: [image], meta }, toolName: "read" },
    ]);
  });

  it("gives a live call's result image the call's end time instead of the answer's metadata", () => {
    const meta = { timestamp: "2026-07-13T22:00:00.000Z", completedAt: "2026-07-13T22:00:02.000Z", model: { provider: "test", id: "model" } };
    const image = { type: "image" as const, mimeType: "image/webp", data: "QUJD" };
    const call = { type: "toolExecution" as const, toolName: "read", summary: "a.webp", status: "success" as const, endedAt: "2026-07-13T22:00:05.000Z" };
    const message: ChatLine = { role: "tool", parts: [call, image], meta };

    expect(groupChatMessages([message])).toEqual([
      { kind: "group", startIndex: 0, endIndex: 0, messages: [{ role: "tool", parts: [call], meta }] },
      { kind: "tool-image", index: 0, message: { role: "tool", parts: [image], meta: { timestamp: "2026-07-13T22:00:05.000Z" } }, toolName: "read" },
    ]);
  });

  it("keeps user images as ordinary messages", () => {
    const image = { type: "image" as const, mimeType: "image/png", data: "QUJD" };
    const message: ChatLine = { role: "user", parts: [image] };

    expect(groupChatMessages([message])).toEqual([
      { kind: "message", index: 0, message },
    ]);
  });

  it("preserves message metadata when grouping", () => {
    const message: ChatLine = { role: "assistant", parts: [{ type: "thinking", text: "hidden" }, { type: "text", text: "shown" }], meta: { timestamp: "2026-05-09T12:00:00.000Z", model: { provider: "test", id: "model" } } };

    expect(groupChatMessages([message])).toEqual([
      { kind: "group", startIndex: 0, endIndex: 0, messages: [{ role: "assistant", parts: [{ type: "thinking", text: "hidden" }], meta: message.meta }] },
      { kind: "message", index: 0, message: { role: "assistant", parts: [{ type: "text", text: "shown" }], meta: message.meta } },
    ]);
  });

  it("treats compaction and branch summaries as grouped events", () => {
    const messages: ChatLine[] = [
      { ...text("assistant", "summary"), source: "compaction" },
      { ...text("assistant", "branch"), source: "branch_summary" },
    ];

    const groups = groupChatMessages(messages);

    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ kind: "group", startIndex: 0, endIndex: 1 });
  });

  it("keeps a stable group end index when older events are prepended into a group", () => {
    expect(groupChatMessages([
      { role: "tool", parts: [{ type: "toolResult", toolName: "read", text: "older", isError: false }] },
      { role: "assistant", parts: [{ type: "toolCall", toolName: "read", summary: "newer" }] },
      text("assistant", "answer"),
    ], 8)[0]).toMatchObject({ kind: "group", startIndex: 8, endIndex: 9 });
  });
});

describe("groupChatMessages with an eventLimit", () => {
  it("splits a long series into consecutive chunks of eventLimit events", () => {
    const events = Array.from({ length: 250 }, (_, index) => toolEvent(index));
    const groups = groupChatMessages(events, 0, 111);

    expect(groups).toHaveLength(3);
    expect(groups[0]).toMatchObject({ kind: "group", startIndex: 0, endIndex: 110, part: 1, partCount: 3 });
    expect(groups[1]).toMatchObject({ kind: "group", startIndex: 111, endIndex: 221, part: 2, partCount: 3 });
    expect(groups[2]).toMatchObject({ kind: "group", startIndex: 222, endIndex: 249, part: 3, partCount: 3 });
    expect(groups.map((group) => group.kind === "group" ? group.messages.length : -1)).toEqual([111, 111, 28]);
  });

  it("keeps a series exactly at the limit as one unsplit group without part/partCount", () => {
    const events = Array.from({ length: 111 }, (_, index) => toolEvent(index));

    expect(groupChatMessages(events, 0, 111)).toEqual([
      { kind: "group", startIndex: 0, endIndex: 110, messages: events },
    ]);
  });

  it("does not split when eventLimit is 0", () => {
    const events = Array.from({ length: 250 }, (_, index) => toolEvent(index));

    expect(groupChatMessages(events, 0, 0)).toEqual(groupChatMessages(events));
  });

  it("resets the split at a readable message that ends the series", () => {
    const messages: ChatLine[] = [
      ...Array.from({ length: 5 }, (_, index) => toolEvent(index)),
      text("assistant", "checkpoint"),
      ...Array.from({ length: 5 }, (_, index) => toolEvent(index + 5)),
    ];

    const groups = groupChatMessages(messages, 0, 3);

    expect(groups).toHaveLength(5);
    expect(groups[0]).toMatchObject({ kind: "group", startIndex: 0, endIndex: 2, part: 1, partCount: 2 });
    expect(groups[1]).toMatchObject({ kind: "group", startIndex: 3, endIndex: 4, part: 2, partCount: 2 });
    expect(groups[2]).toMatchObject({ kind: "message", index: 5 });
    expect(groups[3]).toMatchObject({ kind: "group", startIndex: 6, endIndex: 8, part: 1, partCount: 2 });
    expect(groups[4]).toMatchObject({ kind: "group", startIndex: 9, endIndex: 10, part: 2, partCount: 2 });
  });

  it("splits identically regardless of indexOffset", () => {
    const events = Array.from({ length: 25 }, (_, index) => toolEvent(index));
    const shapeOf = (groups: ReturnType<typeof groupChatMessages>) => groups.map((group) => group.kind === "group" ? { part: group.part, partCount: group.partCount, length: group.messages.length } : group);

    expect(shapeOf(groupChatMessages(events, 100, 10))).toEqual(shapeOf(groupChatMessages(events, 0, 10)));
  });
});

describe("chatGroupPartLabel", () => {
  it("formats a part label from the chunk position and total chunk count", () => {
    expect(chatGroupPartLabel(2, 4)).toBe("part 2/4");
    expect(chatGroupPartLabel(1, 3)).toBe("part 1/3");
  });
});

describe("summarizeChatGroup", () => {
  it("summarizes special event groups", () => {
    expect(summarizeChatGroup([{ ...text("assistant", "a"), source: "compaction" }])).toBe("1 history compaction summary");
    expect(summarizeChatGroup([
      { ...text("assistant", "a"), source: "branch_summary" },
      { ...text("assistant", "b"), source: "branch_summary" },
    ])).toBe("2 branch summaries");
  });

  it("summarizes mixed groups by role counts", () => {
    expect(summarizeChatGroup([text("tool", "a"), text("system", "b"), text("tool", "c")])).toBe("3 events · 2 tool · 1 system");
  });
});
