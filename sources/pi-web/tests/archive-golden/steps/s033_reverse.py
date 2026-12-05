# Cases of step 033: --reverse on the archive trees PI WEB writes and on those a run of
# the command or of PI WEB killed by SIGKILL or a power loss leaves behind. Inputs no
# producer writes are left to the vitest tests of the command.

from __future__ import annotations

import json
from typing import TYPE_CHECKING

from .common import DATA, case
from .s031_forward import (
  ARCHIVED_AT,
  FIRST,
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
from .s032_forward_cases import DAY, HIDDEN_NAME, PLAIN, PLAIN_NAME, SUMMARY

if TYPE_CHECKING:
  from collections.abc import Sequence

REVERSE = ('--reverse', *DATA)
TREE = 'data/archived-projects'
YEAR = f'{TREE}/work-p--/2024'
FEB_DAY = f'{YEAR}/02/03'
FEB_SUMMARY = f'{YEAR}/02/summary.json'
# A second project, whose session pi --session kept under the same name as PLAIN.
OTHER_CWD = '/work/q'
OTHER_SESSIONS = '/home/user/.pi/agent/sessions/--work-q--'
OTHER_ID = '6d1e2f3a-4b5c-4d6e-8f7a-8b9c0d1e2f3a'
OTHER = Session(OTHER_ID, FIRST.stamp, FIRST.moment_ms, OTHER_CWD)
OTHER_DAY = f'{TREE}/work-q--/2024/01/02'
OTHER_SUMMARY = f'{TREE}/work-q--/2024/01/summary.json'
# Where --repair puts a session back before it drops the copy in the tree.
RESTORED = 'home/.pi/agent/sessions/--work-p--'


def entry(
  session: Session,
  file: str | None = None,
  sessions: str = SESSIONS,
  **extra: object,
) -> dict[str, object]:
  # A record of summary.json as PI WEB writes it when it archives the session. Optional
  # fields of the record, such as name, go to extra.
  return {
    'sessionId': session.session_id,
    'cwd': session.cwd,
    'archivedAt': ARCHIVED_AT,
    'originalPath': f'{sessions}/{file or session.name}',
    'messageCount': 1,
    **extra,
  }


def summary(*entries: dict[str, object]) -> str:
  return json.dumps({'version': 1, 'sessions': list(entries)}, indent=2) + '\n'


def reverse_case(
  files: dict[str, str],
  *,
  args: Sequence[str] = (),
  root_files: Sequence[str] = (),
) -> dict[str, object]:
  value = case(*REVERSE, *args)
  value['files'] = dict(files)
  rooted = [*([INDEX] if INDEX in files else []), *root_files]
  if rooted:
    value['root_files'] = rooted
  return value


# FIRST archived by PI WEB into the tree.
ARCHIVED = {
  f'{DAY}/{FIRST.name}': FIRST.text,
  SUMMARY: summary(entry(FIRST)),
}

# A year directory that cannot be listed: Python stops with code 2 before any move.
UNLISTED = reverse_case({
  **ARCHIVED,
  f'{TREE}/work-q--/2024/01/summary.json': summary(entry(OTHER, sessions=OTHER_SESSIONS)),
})
UNLISTED['modes'] = {
  f'{TREE}/work-q--/2024': '000',
}
UNLISTED['needs_permissions'] = True

# --reverse killed after it linked the file into the flat directory and before it removed
# the name in the tree.
LINKED = reverse_case(ARCHIVED)
LINKED['hardlinks'] = {
  flat(FIRST): f'{DAY}/{FIRST.name}',
}

# The archive of a second --reverse, and of a forward run after it.
TWICE = reverse_case(ARCHIVED)
TWICE['history'] = [{'run': {'args': list(REVERSE)}}]
BACK = forward_case(dict(ARCHIVED), migrated=True)
BACK['history'] = [{'run': {'args': list(REVERSE)}}]

CASES = {
  'reverse-record': reverse_case(ARCHIVED),
  'reverse-two-months': reverse_case({
    **ARCHIVED,
    f'{FEB_DAY}/{SECOND.name}': SECOND.text,
    FEB_SUMMARY: summary(entry(SECOND)),
  }),
  # A forward run killed after it wrote the summary and before it renamed the index: the
  # record of FIRST is in both, the file in the tree.
  'reverse-kept-record': reverse_case({
    **ARCHIVED,
    INDEX: index(record(FIRST)),
  }),
  'reverse-linked-before': LINKED,
  # Two sessions of pi --session with one file name in two projects: the flat directory
  # holds one of them.
  'reverse-same-name': reverse_case({
    f'{DAY}/{PLAIN_NAME}': PLAIN.text,
    SUMMARY: summary(entry(PLAIN, PLAIN_NAME)),
    f'{OTHER_DAY}/{PLAIN_NAME}': OTHER.text,
    OTHER_SUMMARY: summary(entry(OTHER, PLAIN_NAME, OTHER_SESSIONS)),
  }),
  # --repair killed after it put FIRST back where it came from and dropped the copy in
  # the tree, before it wrote the summary.
  'reverse-missing-file': reverse_case({
    f'{RESTORED}/{FIRST.name}': FIRST.text,
    SUMMARY: summary(entry(FIRST, sessions=f'{{root}}/{RESTORED}')),
  }, root_files=[SUMMARY]),
  # The same for THIRD, while FIRST still converts.
  'reverse-partial': reverse_case({
    f'{DAY}/{FIRST.name}': FIRST.text,
    f'{RESTORED}/{THIRD.name}': THIRD.text,
    SUMMARY: summary(entry(FIRST), entry(THIRD, sessions=f'{{root}}/{RESTORED}')),
  }, root_files=[SUMMARY]),
  # --reverse killed after it moved the file and before it wrote the index.
  'reverse-placed-before': reverse_case({
    flat(FIRST): FIRST.text,
    SUMMARY: summary(entry(FIRST)),
  }),
  # pi before UUIDv7 with a file name it was given: the header dates the session.
  'reverse-explicit-name': reverse_case({
    f'{DAY}/{PLAIN_NAME}': PLAIN.text,
    SUMMARY: summary(entry(PLAIN, PLAIN_NAME)),
  }),
  'reverse-dry-run': reverse_case(ARCHIVED, args=['--dry-run']),
  # --reverse killed after it wrote the index and before it wrote the summary.
  'reverse-recorded-before': reverse_case({
    flat(FIRST): FIRST.text,
    SUMMARY: summary(entry(FIRST)),
    INDEX: index(record(FIRST)),
  }),
  # The flat archive of an older PI WEB beside the tree of a newer one.
  'reverse-merge-index': reverse_case({
    **ARCHIVED,
    INDEX: index(record(SECOND)),
    flat(SECOND): SECOND.text,
  }),
  'reverse-twice': TWICE,
  'reverse-then-forward': BACK,
  'reverse-name-parent': reverse_case({
    f'{DAY}/{FIRST.name}': FIRST.text,
    SUMMARY: summary(entry(
      FIRST,
      name='First',
      parentSessionPath=f'{SESSIONS}/{THIRD.name}',
    )),
  }),
  # pi --session with a hidden file name.
  'reverse-hidden': reverse_case({
    f'{DAY}/{HIDDEN_NAME}': PLAIN.text,
    SUMMARY: summary(entry(PLAIN, HIDDEN_NAME)),
  }),
  'reverse-unlisted-year': UNLISTED,
}

FIXTURES: dict[str, object] = {}
