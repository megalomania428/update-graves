# Cases of step 073: --opencode for sessions the archive does not hold yet, on databases
# opencode writes and archives the earlier import, PI WEB and pi left. Inputs no producer
# writes, and a session the archive holds, are left to the vitest tests of the command.

from __future__ import annotations

import json
from datetime import UTC, datetime

# MegaLinter runs pyright with no search path to the modules of this directory.
from inputs import FAKE_PI_MARKER, FAKE_PI_PATH, fake_pi
from opencode_sql import (  # pyright: ignore[reportMissingImports]
  BASE_MS,
  CWD,
  OTHER_CWD,
  OpencodeSql,
)

DATABASE = 'opencode.db'
IMPORT = ('--data-dir', 'data', '--opencode', f'{{root}}/{DATABASE}')
ENV = {
  'PI_WEB_AGENT_DIR': '{root}/agent',
  'PI_WEB_AGENT_SESSION_DIR': '{root}/sessions-a',
  'PI_WEB_CONFIG': '{root}/config.json',
}
# The month and the day of BASE_MS in the project of CWD.
MONTH = 'data/archived-projects/work-proj-a--/2025/10'
DAY = f'{MONTH}/09'
SUMMARY = f'{MONTH}/summary.json'
SESSIONS = 'sessions-a'
# The title opencode gives a session until it names it.
DEFAULT_TITLE = 'New session - 2025-10-09T08:53:20.000Z'
NAMING = ('--name-unnamed', '--pi', f'{{root}}/{FAKE_PI_PATH}')
# Longer than the fake pi stalls: only the signal ends its call.
PATIENT = ('--name-timeout', '30')
PROJECTS = json.dumps(
  {
    'projects': [{
      'id': 'prj_a',
      'name': 'proj-a',
      'path': CWD,
      'createdAt': '2025-10-09T08:53:20.000Z',
    }],
  },
  indent=2,
) + '\n'


def file_name(session_id: str, offset: int = 0) -> str:
  # The name of a session file of pi: its creation time and its id.
  seconds, millis = divmod(BASE_MS + offset, 1000)
  moment = datetime.fromtimestamp(seconds, tz=UTC)
  return f'{moment:%Y-%m-%dT%H-%M-%S}-{millis:03d}Z_{session_id}.jsonl'


def answered(
  rows: OpencodeSql,
  session_id: str,
  offset: int,
  **fields: object,
) -> None:
  # A session with a user message and its answer ten milliseconds after its start.
  rows.session(session_id, offset, **fields)
  rows.exchange(session_id, offset + 10)


def import_case(
  database: str,
  *extra: str,
  history: list[dict[str, object]] | None = None,
) -> dict[str, object]:
  # --opencode over the database with the SQL given; a history comes after it.
  value: dict[str, object] = {
    'args': [*IMPORT, *extra],
    'dirs': ['data'],
    'env': dict(ENV),
    'files': {},
    'databases': {DATABASE: database},
  }
  if history:
    value['history'] = history
  return value


def naming_case(
  rows: OpencodeSql,
  *extra: str,
  pi: str = 'success',
  history: list[dict[str, object]] | None = None,
) -> dict[str, object]:
  # The import with --name-unnamed and the fake pi of the runner.
  value = import_case(rows.database(), *NAMING, *extra, history=history)
  text, mode = fake_pi(pi)
  value['files'] = {FAKE_PI_PATH: text}
  value['modes'] = {FAKE_PI_PATH: mode}
  return value


def symlinked_case(wal: str | None) -> dict[str, object]:
  # The database behind a symlink, with the journal opencode leaves next to the file.
  rows = OpencodeSql()
  answered(rows, 'ses_a', 0)
  database = rows.database()
  value = import_case(database)
  value['databases'] = {'real/real.db': database}
  value['symlinks'] = {DATABASE: 'real/real.db'}
  if wal is not None:
    value['files'] = {'real/real.db-wal': wal}
  return value


def single() -> dict[str, object]:
  rows = OpencodeSql()
  answered(rows, 'ses_a', 0)
  return import_case(rows.database())


def registered() -> dict[str, object]:
  value = single()
  value['files'] = {'data/projects.json': PROJECTS}
  return value


def parent_later(*extra: str) -> dict[str, object]:
  # T:623: the child row comes first, the parent is written first all the same.
  rows = OpencodeSql()
  answered(rows, 'ses_child', 0, parent='ses_parent')
  answered(rows, 'ses_parent', 100)
  return import_case(rows.database(), *extra)


def three_generations() -> dict[str, object]:
  # T:633: the rows of a grandchild, its parent and the root in reverse order.
  rows = OpencodeSql()
  answered(rows, 'ses_grand', 0, parent='ses_child')
  answered(rows, 'ses_child', 100, parent='ses_root')
  answered(rows, 'ses_root', 200)
  return import_case(rows.database())


def empty_parent() -> dict[str, object]:
  # T:658: opencode stores a session before its first message.
  rows = OpencodeSql()
  rows.session('ses_parent', 0)
  answered(rows, 'ses_child', 100, parent='ses_parent')
  return import_case(rows.database())


def child_directory() -> dict[str, object]:
  # A subagent working in another directory goes into the project of its root.
  rows = OpencodeSql()
  answered(rows, 'ses_parent', 0)
  answered(rows, 'ses_child', 100, parent='ses_parent', directory=OTHER_CWD)
  return import_case(rows.database())


def root_directory() -> dict[str, object]:
  # opencode started in / has no project directory to place the session in.
  rows = OpencodeSql()
  answered(rows, 'ses_root', 0, directory='/')
  answered(rows, 'ses_a', 100)
  return import_case(rows.database())


def no_messages() -> dict[str, object]:
  rows = OpencodeSql()
  rows.session('ses_a', 0)
  return import_case(rows.database())


def restored_parent() -> dict[str, object]:
  # T:668: PI WEB restored the imported parent into its session dir and dropped its
  # record; opencode has started a child of it since.
  rows = OpencodeSql()
  answered(rows, 'ses_parent', 0)
  database = rows.database()
  answered(rows, 'ses_child', 100, parent='ses_parent')
  parent = file_name('ses_parent')
  return import_case(database, history=[
    {'run': {'args': list(IMPORT)}},
    {'move': {'from': f'{DAY}/{parent}', 'to': f'{SESSIONS}/{parent}'}},
    {'remove': SUMMARY},
    {'sql': {'database': DATABASE, 'text': rows.take()}},
  ])


def unreadable_other() -> dict[str, object]:
  # T:1796: the file of an earlier import cannot be read, a new session comes.
  rows = OpencodeSql()
  answered(rows, 'ses_a', 0)
  database = rows.database()
  answered(rows, 'ses_b', 100)
  value = import_case(database, history=[
    {'run': {'args': list(IMPORT)}},
    {'modes': {f'{DAY}/{file_name("ses_a")}': '000'}},
    {'sql': {'database': DATABASE, 'text': rows.take()}},
  ])
  value['needs_permissions'] = True
  return value


def dry_run_naming() -> dict[str, object]:
  # The dry run counts the unnamed session and starts no pi: no marker.
  rows = OpencodeSql()
  answered(rows, 'ses_a', 0, title=DEFAULT_TITLE)
  return naming_case(rows, '--dry-run')


def named() -> dict[str, object]:
  # T:1556: the history imports the session without a name and keeps its file as the
  # preimage the runner compares the named file with; the compared call imports it
  # again and names it.
  rows = OpencodeSql()
  answered(rows, 'ses_a', 0, title=DEFAULT_TITLE)
  name = file_name('ses_a')
  history: list[dict[str, object]] = [
    {'run': {'args': list(IMPORT)}},
    {'move': {'from': f'{DAY}/{name}', 'to': f'preimage/{name}'}},
    {'remove': SUMMARY},
  ]
  value = naming_case(rows, history=history)
  value['named_sessions'] = {f'{DAY}/{name}': f'preimage/{name}'}
  return value


def interrupted() -> dict[str, object]:
  # SIGINT to the process group once the fake pi has read the prompt of the first
  # session: its file and summary stay, the second session is not imported.
  rows = OpencodeSql()
  answered(rows, 'ses_a', 0, title=DEFAULT_TITLE)
  answered(rows, 'ses_b', 100, title=DEFAULT_TITLE)
  value = naming_case(rows, *PATIENT, pi='timeout')
  value['interrupt'] = FAKE_PI_MARKER
  return value


CASES = {
  'import-new': single(),
  'import-registered': registered(),
  'import-parent-later': parent_later(),
  'import-three-generations': three_generations(),
  'import-dry-run': parent_later('--dry-run'),
  'import-empty-parent': empty_parent(),
  'import-child-directory': child_directory(),
  'import-root-directory': root_directory(),
  'import-no-messages': no_messages(),
  'import-restored-parent': restored_parent(),
  'import-wal-not-empty': symlinked_case('x'),
  'import-symlinked-database': symlinked_case(None),
  'import-empty-wal': symlinked_case(''),
  'import-unreadable-other': unreadable_other(),
  'import-dry-run-naming': dry_run_naming(),
  'import-named': named(),
  'import-interrupt-naming': interrupted(),
}

FIXTURES: dict[str, object] = {}
