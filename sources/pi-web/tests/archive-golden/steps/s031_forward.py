# Cases of step 031: the default mode on the forms of the old archive that PI WEB and pi
# wrote. Inputs no producer writes are left to the vitest tests of the command.

from __future__ import annotations

import json
from typing import TYPE_CHECKING, NamedTuple

from .common import DATA, case

if TYPE_CHECKING:
  from collections.abc import Sequence

CWD = '/work/p'
# The session directories of pi for /work/p and for /, where PI WEB took the files from.
SESSIONS = '/home/user/.pi/agent/sessions/--work-p--'
ROOT_SESSIONS = '/home/user/.pi/agent/sessions/----'
INDEX = 'data/archived-sessions.json'
FLAT = 'data/archived-sessions'
ARCHIVED_AT = '2024-06-01T00:00:00.000Z'
EMPTY_INDEX = '{"sessions": []}\n'


class Session(NamedTuple):
  # A session file of pi: its header and one user message, named by its time and id.
  session_id: str
  stamp: str
  moment_ms: int
  cwd: str = CWD

  @property
  def name(self) -> str:
    return f'{self.stamp.replace(":", "-").replace(".", "-")}_{self.session_id}.jsonl'

  @property
  def text(self) -> str:
    header = {
      'type': 'session',
      'version': 3,
      'id': self.session_id,
      'timestamp': self.stamp,
      'cwd': self.cwd,
    }
    message = {
      'type': 'message',
      'id': 'a1b2c3d4',
      'parentId': None,
      'timestamp': self.stamp,
      'message': {
        'role': 'user',
        'content': [{
          'type': 'text',
          'text': 'Hello',
        }],
        'timestamp': self.moment_ms,
      },
    }
    lines = (json.dumps(line, separators=(',', ':')) for line in (header, message))
    return ''.join(f'{line}\n' for line in lines)


def v7_id(moment_ms: int, tail: str) -> str:
  # A UUIDv7 as pi makes it: the time of its creation in the first 48 bits.
  digits = f'{moment_ms:012x}'
  return f'{digits[:8]}-{digits[8:]}-7000-8000-{tail}'


def flat(session: Session) -> str:
  return f'{FLAT}/{session.name}'


def record(session: Session, sessions: str = SESSIONS) -> dict[str, object]:
  # A record of the flat index as PI WEB wrote it before the archive tree.
  return {
    'sessionId': session.session_id,
    'cwd': session.cwd,
    'archivedAt': ARCHIVED_AT,
    'originalPath': f'{sessions}/{session.name}',
    'archivePath': f'{{root}}/{flat(session)}',
    'created': session.stamp,
    'modified': session.stamp,
    'messageCount': 1,
    'firstMessage': 'Hello',
  }


def index(*records: dict[str, object]) -> str:
  return json.dumps({'sessions': list(records)}, indent=2) + '\n'


def forward_case(
  files: dict[str, str],
  *,
  dirs: Sequence[str] = (),
  migrated: bool = False,
) -> dict[str, object]:
  value = case(*DATA, dirs=dirs)
  value['files'] = files
  if INDEX in files:
    value['root_files'] = [INDEX]
  if migrated:
    value['migrated_indexes'] = [INDEX]
  return value


FIRST_MS = 1_704_164_645_000
SECOND_MS = 1_706_933_106_000
THIRD_MS = 1_704_434_828_000
IMPORTED_MS = 1_709_528_767_000
FIRST = Session(v7_id(FIRST_MS, '000000000001'), '2024-01-02T03:04:05.000Z', FIRST_MS)
SECOND = Session(v7_id(SECOND_MS, '000000000002'), '2024-02-03T04:05:06.000Z', SECOND_MS)
THIRD = Session(v7_id(THIRD_MS, '000000000003'), '2024-01-05T06:07:08.000Z', THIRD_MS)
ROOTED = Session(v7_id(FIRST_MS, '000000000004'), FIRST.stamp, FIRST_MS, '/')
# A session opencode made and the script imported: its id is no UUIDv7.
IMPORTED_ID = 'ses_0a1b2c3d4ffeAbCdEfGhIjKl'
IMPORTED = Session(IMPORTED_ID, '2024-03-04T05:06:07.000Z', IMPORTED_MS)
# The first archiving of PI WEB kept only these fields and left the file where it was.
FIRST_DAEMON_RECORD = {
  'sessionId': FIRST.session_id,
  'cwd': CWD,
  'archivedAt': ARCHIVED_AT,
}

# A directory of old session files that cannot be listed: Python sees no files in it.
UNLISTED = forward_case({
  INDEX: EMPTY_INDEX,
  flat(FIRST): FIRST.text,
}, migrated=True)
UNLISTED['modes'] = {
  FLAT: '000',
}
UNLISTED['needs_permissions'] = True

CASES = {
  'forward-record': forward_case({
    INDEX: index(record(FIRST)),
    flat(FIRST): FIRST.text,
  }, migrated=True),
  'forward-two-months': forward_case({
    INDEX: index(record(FIRST), record(SECOND)),
    flat(FIRST): FIRST.text,
    flat(SECOND): SECOND.text,
  }, migrated=True),
  'forward-empty-index': forward_case({
    INDEX: EMPTY_INDEX,
  }, dirs=[FLAT], migrated=True),
  'forward-orphan': forward_case({
    flat(FIRST): FIRST.text,
  }),
  'forward-orphan-known-dir': forward_case({
    INDEX: index(record(FIRST)),
    flat(FIRST): FIRST.text,
    flat(THIRD): THIRD.text,
  }, migrated=True),
  'forward-first-daemon-record': forward_case({
    INDEX: index(FIRST_DAEMON_RECORD),
  }),
  'forward-record-of-root': forward_case({
    INDEX: index(record(ROOTED, ROOT_SESSIONS)),
    flat(ROOTED): ROOTED.text,
  }),
  'forward-orphan-of-root': forward_case({
    flat(ROOTED): ROOTED.text,
  }),
  'forward-opencode-id': forward_case({
    INDEX: index(record(IMPORTED)),
    flat(IMPORTED): IMPORTED.text,
  }, migrated=True),
  'forward-unlisted-flat': UNLISTED,
}

FIXTURES: dict[str, object] = {}
