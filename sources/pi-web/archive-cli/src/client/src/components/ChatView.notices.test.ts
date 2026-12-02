// @vitest-environment happy-dom

import { afterEach, describe, expect, it } from "vitest";
import { normalizeMessages } from "../chatMessages";
import { ChatView } from "./ChatView";

afterEach(() => {
  document.body.replaceChildren();
});

const TIME = "2026-11-29T12:00:00.000Z";
const DETAILS = ["{", "  \"error\": {", "    \"type\": \"overloaded_error\",", "    \"message\": \"Overloaded\"", "  }", "}"].join("\n");

function notice(entryId: string, level: string, text: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { role: "notice", customType: "llm-retry", level, text, entryId, timestamp: TIME, ...extra };
}

async function renderView(raw: unknown[]): Promise<ChatView> {
  const view = new ChatView();
  view.sessionId = "session-1";
  view.messages = normalizeMessages(raw);
  document.body.append(view);
  await view.updateComplete;
  return view;
}

function noticeCards(view: ChatView): HTMLElement[] {
  return [...(view.shadowRoot?.querySelectorAll<HTMLElement>("article.msg.notice") ?? [])];
}

describe("ChatView notice cards", () => {
  it("renders each notice as a card of its own with its level, custom type, time and literal text", async () => {
    const view = await renderView([
      { role: "system", source: "compaction", content: "Compacted history:\n\none", timestamp: TIME },
      notice("n1", "info", "**bold** <b>html</b>\n  indented"),
      notice("n2", "warning", "second"),
      notice("n3", "error", "third"),
      { role: "system", source: "compaction", content: "Compacted history:\n\ntwo", timestamp: TIME },
    ]);

    const cards = noticeCards(view);
    expect(cards.map((card) => card.className)).toEqual(["msg notice notice-info", "msg notice notice-warning", "msg notice notice-error"]);
    expect(cards.map((card) => card.querySelector(".notice-level")?.textContent)).toEqual(["info", "warning", "error"]);
    expect(cards.map((card) => card.querySelector(".msg-header .label")?.textContent)).toEqual(["llm-retry", "llm-retry", "llm-retry"]);
    expect(cards[0]?.querySelector(".msg-meta")?.textContent).toMatch(/2026-11-(29|30) \d{2}:\d{2}:\d{2}/);
    const text = cards[0]?.querySelector(".notice-text");
    expect(text?.textContent).toBe("**bold** <b>html</b>\n  indented");
    expect(text?.querySelector("b")).toBeNull();
    expect(cards[0]?.querySelector("formatted-text")).toBeNull();
    expect(cards.every((card) => card.closest("details") === null)).toBe(true);
  });

  it("shows collapsed details only for a notice that has them, keeping line breaks and indents", async () => {
    const view = await renderView([notice("n1", "warning", "with details", { details: DETAILS }), notice("n2", "info", "without details")]);

    const [withDetails, withoutDetails] = noticeCards(view);
    const details = withDetails?.querySelector<HTMLDetailsElement>("details.notice-details");
    expect(details?.open).toBe(false);
    expect(details?.querySelector("pre.notice-details-body")?.textContent).toBe(DETAILS);
    expect(withoutDetails?.querySelector("details")).toBeNull();
  });

  it("notes a cut text and cut details", async () => {
    const view = await renderView([notice("n1", "error", "cut", { textTruncated: true, details: "partial", detailsTruncated: true })]);

    const notes = [...(noticeCards(view)[0]?.querySelectorAll(".notice-truncated") ?? [])].map((note) => note.textContent);
    expect(notes).toEqual(["Text truncated at 8 KiB.", "Details truncated at 64 KiB."]);
  });

  it("keeps opened details open when new events arrive", async () => {
    const view = await renderView([{ role: "user", content: "question", timestamp: TIME }, notice("n1", "warning", "with details", { details: DETAILS })]);
    const details = noticeCards(view)[0]?.querySelector<HTMLDetailsElement>("details.notice-details");
    if (details === null || details === undefined) throw new Error("no notice details");
    details.open = true;

    view.messages = [...view.messages, ...normalizeMessages([{ role: "assistant", content: "later answer", timestamp: TIME }])];
    await view.updateComplete;

    expect(noticeCards(view)[0]?.querySelector("details.notice-details")).toBe(details);
    expect(details.open).toBe(true);
  });
});
