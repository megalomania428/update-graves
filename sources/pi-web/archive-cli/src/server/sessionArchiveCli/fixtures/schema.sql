/* tsqllint-disable set-ansi set-quoted-identifier set-transaction-isolation-level */
/* tsqllint-disable data-compression schema-qualify */
-- The T-SQL rules above do not apply to SQLite: it has no schemas, compression, SET.

-- The tables of opencode 1.15.13 that convert-session-archive.py reads, exactly as
-- OpencodeDb of tests/test_convert_session_archive.py creates them.

-- Unlike opencode, without indexes, foreign keys and NOT NULL.

-- cspell:ignore opencode sandboxes tsqllint vcs worktree
CREATE TABLE project (
  id TEXT PRIMARY KEY,
  worktree TEXT,
  vcs TEXT,
  name TEXT,
  time_created INTEGER,
  time_updated INTEGER,
  sandboxes TEXT
);
CREATE TABLE session (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  parent_id TEXT,
  slug TEXT,
  directory TEXT,
  title TEXT,
  version TEXT,
  share_url TEXT,
  time_created INTEGER,
  time_updated INTEGER,
  time_archived INTEGER
);
CREATE TABLE message (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  time_created INTEGER,
  time_updated INTEGER,
  data TEXT
);
CREATE TABLE part (
  id TEXT PRIMARY KEY,
  message_id TEXT,
  session_id TEXT,
  time_created INTEGER,
  time_updated INTEGER,
  data TEXT
);
CREATE TABLE todo (
  session_id TEXT,
  content TEXT,
  status TEXT,
  priority TEXT,
  position INTEGER,
  time_created INTEGER,
  time_updated INTEGER
);
CREATE TABLE session_message (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  type TEXT,
  time_created INTEGER,
  time_updated INTEGER,
  data TEXT
);
CREATE TABLE session_share (
  session_id TEXT PRIMARY KEY,
  id TEXT,
  secret TEXT,
  url TEXT,
  time_created INTEGER,
  time_updated INTEGER
);
