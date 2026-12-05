# Cases of step 032: the rest of the default mode on the forms of the old archive that PI
# WEB and pi wrote and on the trees a run killed by SIGKILL or a power loss leaves behind.
# Inputs no producer writes are left to the vitest tests of the command.

from __future__ import annotations

import json

from .common import DATA
from .s031_forward import (
  ARCHIVED_AT,
  CWD,
  FIRST,
  FLAT,
  INDEX,
  SECOND,
  SESSIONS,
  THIRD,
  Session,
  flat,
  forward_case,
  index,
  record,
)

# The day directory of FIRST and PLAIN in the tree and the summary of their month.
DAY = 'data/archived-projects/work-p--/2024/01/02'
SUMMARY = 'data/archived-projects/work-p--/2024/01/summary.json'
# pi before UUIDv7 made UUIDv4 ids, and pi --session keeps the file name it is given.
PLAIN = Session('0b5c3d2e-1f4a-4b6c-8d7e-9f0a1b2c3d4e', FIRST.stamp, FIRST.moment_ms)
PLAIN_NAME = 'plain.jsonl'
HIDDEN_NAME = '.plain.jsonl'
PROJECTS = {
  'projects': [{
    'id': 'c0ffee00-1111-4222-8333-444455556666',
    'name': 'p',
    'path': CWD,
    'createdAt': '2024-01-01T00:00:00.000Z',
  }],
}


def named_record(session: Session, name: str) -> dict[str, object]:
  # The record PI WEB wrote for a session file pi kept under the name it was given.
  value = record(session)
  value['originalPath'] = f'{SESSIONS}/{name}'
  value['archivePath'] = f'{{root}}/{FLAT}/{name}'
  return value


# A record of summary.json for FIRST, as the archive tree had it before --reverse. The
# file has another message count and no name since then: they come from the file.
KNOWN_ENTRY = {
  'sessionId': FIRST.session_id,
  'cwd': CWD,
  'archivedAt': ARCHIVED_AT,
  'originalPath': f'{SESSIONS}/{FIRST.name}',
  'messageCount': 7,
  'name': 'before',
}

# A run killed after it moved the file and before it wrote the summary: the header of the
# file in the tree dates the session, and the flat directory is left empty.
PLACED = forward_case({
  INDEX: index(named_record(PLAIN, PLAIN_NAME)),
  f'{DAY}/{PLAIN_NAME}': PLAIN.text,
}, dirs=[FLAT], migrated=True)

# A run killed after it linked the file into the tree and before it removed the flat name.
LINKED = forward_case({
  INDEX: index(record(FIRST)),
  flat(FIRST): FIRST.text,
}, migrated=True)
LINKED['hardlinks'] = {
  f'{DAY}/{FIRST.name}': flat(FIRST),
}

# --reverse killed after it moved the file back and before it wrote the index: the summary
# still has the record with the original path and the archive time.
KNOWN = forward_case({
  flat(FIRST): FIRST.text,
  SUMMARY: json.dumps({
    'version': 1,
    'sessions': [KNOWN_ENTRY],
  }, indent=2) + '\n',
})

# The record of FIRST and an orphan file of the same project, only reported.
DRY_RUN = forward_case({
  INDEX: index(record(FIRST)),
  flat(FIRST): FIRST.text,
  flat(THIRD): THIRD.text,
})
DRY_RUN['args'] = [*DATA, '--dry-run']

# An orphan file of a PI WEB that kept the sessions of pi in a directory of its own.
SESSION_DIR = forward_case({
  flat(FIRST): FIRST.text,
})
SESSION_DIR['env'] = {
  'PI_WEB_AGENT_SESSION_DIR': '{root}/chosen',
}

CASES = {
  'forward-explicit-name': forward_case({
    INDEX: index(named_record(PLAIN, PLAIN_NAME)),
    f'{FLAT}/{PLAIN_NAME}': PLAIN.text,
  }, migrated=True),
  'forward-placed-before': PLACED,
  'forward-linked-twice': LINKED,
  'forward-orphan-known': KNOWN,
  # The record of SECOND outlived its file: PI WEB was killed while it deleted or restored
  # the archived session. The record of FIRST still converts.
  'forward-partial': forward_case({
    INDEX: index(record(FIRST), record(SECOND)),
    flat(FIRST): FIRST.text,
  }),
  'forward-dry-run': DRY_RUN,
  'forward-orphan-session-dir': SESSION_DIR,
  # pi --session with a hidden file name, archived by PI WEB without an index record.
  'forward-hidden-orphan': forward_case({
    f'{FLAT}/{HIDDEN_NAME}': PLAIN.text,
  }),
  'forward-projects-only': forward_case({
    'data/projects.json': json.dumps(PROJECTS, indent=2) + '\n',
  }),
}

FIXTURES: dict[str, object] = {}
