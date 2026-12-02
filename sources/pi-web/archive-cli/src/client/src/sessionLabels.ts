import type { SessionInfo } from "./api";
import { formatChatTimestamp } from "./chatMeta";

/** Label of an unnamed session whose creation time cannot be parsed. */
const UNNAMED_SESSION_LABEL = "Unnamed session";

/** A session's display label: its name, else its local `YYYY-MM-DD HH:mm:ss` creation time. */
export function sessionLabel(session: Pick<SessionInfo, "name" | "created">): string {
  const name = session.name?.trim();
  if (name !== undefined && name !== "") return name;
  return formatChatTimestamp(session.created) ?? UNNAMED_SESSION_LABEL;
}
