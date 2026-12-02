import { SESSION_NOTICE_DETAILS_BYTES, SESSION_NOTICE_TEXT_BYTES } from "../../shared/sessionNotice";
import type { ChatLine, ChatPart } from "./components/shared";

type NoticePart = Extract<ChatPart, { type: "notice" }>;

export const NOTICE_TEXT_TRUNCATED_LABEL = `Text truncated at ${String(SESSION_NOTICE_TEXT_BYTES / 1024)} KiB.`;
export const NOTICE_DETAILS_TRUNCATED_LABEL = `Details truncated at ${String(SESSION_NOTICE_DETAILS_BYTES / 1024)} KiB.`;

/** The card class; a notice card is styled by its level. */
export function chatMessageClassName(message: ChatLine): string {
  const notice = noticePart(message);
  return notice === undefined ? `msg ${message.role}` : `msg notice notice-${notice.level}`;
}

/** The card label; a notice card shows the `customType` of its entry. */
export function chatMessageLabel(message: ChatLine): string {
  const notice = noticePart(message);
  if (notice === undefined) return message.role;
  return notice.customType === "" ? "notice" : notice.customType;
}

function noticePart(message: ChatLine): NoticePart | undefined {
  if (message.role !== "notice") return undefined;
  return message.parts.find((part): part is NoticePart => part.type === "notice");
}
