import { SESSION_NOTICE_DETAILS_BYTES, SESSION_NOTICE_TEXT_BYTES, type SessionNoticeLevel, type SessionNoticeMessage } from "../../shared/sessionNotice.js";

const NOTICE_LEVELS: readonly SessionNoticeLevel[] = ["info", "warning", "error"];

/**
 * The chat line of a `custom` session entry that an extension marked as a notice
 * with `data.notice.text`, or undefined for any other entry. Only the browser
 * transcript uses it: pi keeps `custom` entries out of the model context, and
 * subsession tools must not see them either.
 */
export function sessionNoticeMessage(entry: unknown): SessionNoticeMessage | undefined {
  if (!isRecord(entry) || entry["type"] !== "custom") return undefined;
  const data = entry["data"];
  const notice = isRecord(data) ? data["notice"] : undefined;
  if (!isRecord(notice)) return undefined;
  const rawText = notice["text"];
  if (typeof rawText !== "string" || rawText === "") return undefined;
  const rawLevel = notice["level"];
  const rawDetails = notice["details"];
  const text = truncateNoticeString(rawText, SESSION_NOTICE_TEXT_BYTES);
  const details = typeof rawDetails === "string" && rawDetails !== ""
    ? truncateNoticeString(rawDetails, SESSION_NOTICE_DETAILS_BYTES)
    : undefined;
  const entryId = nonEmptyString(entry["id"]);
  const timestamp = nonEmptyString(entry["timestamp"]);
  return {
    role: "notice",
    customType: nonEmptyString(entry["customType"]) ?? "",
    level: NOTICE_LEVELS.find((level) => level === rawLevel) ?? "info",
    text: text.message,
    ...(text.truncated ? { textTruncated: true } : {}),
    ...(details === undefined ? {} : { details: details.message }),
    ...(details?.truncated === true ? { detailsTruncated: true } : {}),
    ...(entryId === undefined ? {} : { entryId }),
    ...(timestamp === undefined ? {} : { timestamp }),
  };
}

/**
 * Cuts a string to `maxBytes` of UTF-8 on a code point boundary, like the tray
 * does. This runs on every history build, so the work is bounded by the limit
 * and not by the length of the string: nothing is encoded per code point and a
 * string that cannot exceed the limit is not encoded at all.
 */
function truncateNoticeString(message: string, maxBytes: number): { message: string; truncated: boolean } {
  // A UTF-16 unit takes at most three bytes in UTF-8.
  if (message.length * 3 <= maxBytes) return { message, truncated: false };
  const { read } = new TextEncoder().encodeInto(message, new Uint8Array(maxBytes));
  return read === message.length ? { message, truncated: false } : { message: message.slice(0, read), truncated: true };
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
