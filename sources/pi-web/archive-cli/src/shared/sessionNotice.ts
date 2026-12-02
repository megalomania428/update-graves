/** UTF-8 byte caps of a notice entry's text and details in the chat, cut at a code point boundary. */
export const SESSION_NOTICE_TEXT_BYTES = 8 * 1024;
export const SESSION_NOTICE_DETAILS_BYTES = 64 * 1024;

export type SessionNoticeLevel = "info" | "warning" | "error";

/**
 * A pi `custom` session entry with a valid `data.notice`, as history pages and
 * live `message.append` events carry it. The flags mark a cut text or details.
 */
export interface SessionNoticeMessage {
  role: "notice";
  customType: string;
  level: SessionNoticeLevel;
  text: string;
  textTruncated?: boolean;
  details?: string;
  detailsTruncated?: boolean;
  entryId?: string;
  timestamp?: string;
  /** Live only: the answer streaming when the entry was appended; the session file stores the entry before it. */
  beforeStreamId?: string;
}
