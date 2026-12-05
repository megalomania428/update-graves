# Cases of step 046: --repair on archive trees whose session files and month or day
# directories were moved by hand between projects, as the README tells to do before it,
# and on the empty file a killed pi leaves. Inputs no producer writes are left to the
# vitest tests of the command.

from __future__ import annotations

import json
from typing import TYPE_CHECKING

from .common import DATA, case
from .s031_forward import FIRST, THIRD, Session
from .s032_forward_cases import PLAIN, PLAIN_NAME
from .s033_reverse import OTHER, OTHER_CWD, entry, summary

if TYPE_CHECKING:
  from collections.abc import Sequence

REPAIR = ('--repair', *DATA)
TREE = 'data/archived-projects'
PROJECTS = 'data/projects.json'
FLAT_UUID = '3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b'
FLAT_COPY = f'data/archived-sessions/.{FIRST.name}.{FLAT_UUID}.copying'
# The session dirs of pi under the HOME the runner gives the command.
P_SESSIONS = '{root}/home/.pi/agent/sessions/--work-p--'
Q_SESSIONS = '{root}/home/.pi/agent/sessions/--work-q--'
P_MONTH = f'{TREE}/work-p--/2024/01'
Q_MONTH = f'{TREE}/work-q--/2024/01'
P_SUMMARY = f'{P_MONTH}/summary.json'
Q_SUMMARY = f'{Q_MONTH}/summary.json'
Q_STASH = f'{TREE}/work-q--/stash'


def projects(*paths: str) -> str:
  # projects.json of PI WEB with a project per path.
  return json.dumps({
    'projects': [{
      'id': f'c0ffee00-1111-4222-8333-4444555566{number:02d}',
      'name': path.rsplit('/', 1)[-1],
      'path': path,
      'createdAt': '2024-01-01T00:00:00.000Z',
    } for number, path in enumerate(paths)],
  }, indent=2) + '\n'


def forked(session: Session, parent: str) -> str:
  # The file of a session pi forked from the session file at parent.
  header, rest = session.text.split('\n', 1)
  fields = json.loads(header)
  fields['parentSession'] = parent
  return json.dumps(fields, separators=(',', ':')) + '\n' + rest


def repair_case(
  files: dict[str, str],
  *,
  args: Sequence[str] = (),
  root_files: Sequence[str] = (),
) -> dict[str, object]:
  value = case(*REPAIR, *args)
  value['files'] = dict(files)
  if root_files:
    value['root_files'] = list(root_files)
  return value


# FIRST of /work/p as PI WEB archived it into a month, with its summary.
MONTH_OF_FIRST = {
  f'02/{FIRST.name}': FIRST.text,
  'summary.json': summary(entry(FIRST, sessions=P_SESSIONS)),
}
# The month of FIRST moved under the project of /work/q.
MOVED_MONTH = {
  **{f'{Q_MONTH}/{path}': text for path, text in MONTH_OF_FIRST.items()},
  PROJECTS: projects(OTHER_CWD),
}
# FIRST forked into THIRD, both of /work/p, with their records.
CHILD = forked(THIRD, f'{P_SESSIONS}/{FIRST.name}')
FAMILY_SUMMARY = summary(
  entry(FIRST, sessions=P_SESSIONS),
  entry(THIRD, sessions=P_SESSIONS, parentSessionPath=f'{P_SESSIONS}/{FIRST.name}'),
)
# PLAIN, a session pi --session kept as plain.jsonl, forked into THIRD.
PLAIN_CHILD = forked(THIRD, f'{P_SESSIONS}/{PLAIN_NAME}')
PLAIN_SUMMARY = summary(
  entry(PLAIN, PLAIN_NAME, P_SESSIONS),
  entry(THIRD, sessions=P_SESSIONS, parentSessionPath=f'{P_SESSIONS}/{PLAIN_NAME}'),
)

# archived-sessions/ that cannot be listed: Python finds no .copying files in it.
UNLISTED = repair_case({
  **{f'{P_MONTH}/{path}': text for path, text in MONTH_OF_FIRST.items()},
  FLAT_COPY: FIRST.text,
}, root_files=[P_SUMMARY])
UNLISTED['modes'] = {
  'data/archived-sessions': '000',
}
UNLISTED['needs_permissions'] = True

CASES = {
  # FIRST without its summary, moved into a folder of the project of /work/q.
  'repair-new-project': repair_case({
    f'{Q_STASH}/{FIRST.name}': FIRST.text,
    PROJECTS: projects(OTHER_CWD),
  }),
  'repair-moved-month-dry-run': repair_case(
    MOVED_MONTH,
    args=['--dry-run'],
    root_files=[Q_SUMMARY],
  ),
  'repair-moved-month': repair_case(MOVED_MONTH, root_files=[Q_SUMMARY]),
  # The day of FIRST moved under /work/q, its summary left under /work/p.
  'repair-moved-day': repair_case({
    f'{Q_MONTH}/02/{FIRST.name}': FIRST.text,
    P_SUMMARY: summary(entry(FIRST, sessions=P_SESSIONS)),
    PROJECTS: projects(OTHER_CWD),
  }, root_files=[P_SUMMARY]),
  'repair-deep-file': repair_case({
    f'{TREE}/work-p--/one/two/{FIRST.name}': FIRST.text,
    P_SUMMARY: summary(entry(FIRST, sessions=P_SESSIONS)),
  }, root_files=[P_SUMMARY]),
  # A project directory no cwd fits.
  'repair-stray-project': repair_case({
    f'{TREE}/stray--/x/{FIRST.name}': FIRST.text,
    P_SUMMARY: summary(entry(FIRST, sessions=P_SESSIONS)),
  }, root_files=[P_SUMMARY]),
  # Two registered project paths give one project directory name.
  'repair-shared-project-dir': repair_case({
    PROJECTS: projects('/a/b-c', '/a-b/c'),
    f'{TREE}/a-b-c--/x/{FIRST.name}': FIRST.text,
    P_SUMMARY: summary(entry(FIRST, sessions=P_SESSIONS)),
  }, root_files=[P_SUMMARY]),
  # pi creates the file before it writes the first entries, a kill between leaves it
  # empty.
  'repair-empty-file': repair_case({
    PROJECTS: projects(OTHER_CWD),
    f'{TREE}/work-q--/x/empty.jsonl': '',
  }),
  'repair-hidden-file': repair_case({
    f'{Q_STASH}/.{FIRST.name}': FIRST.text,
    PROJECTS: projects(OTHER_CWD),
  }),
  'repair-moved-parent': repair_case({
    f'{Q_MONTH}/02/{FIRST.name}': FIRST.text,
    f'{P_MONTH}/05/{THIRD.name}': CHILD,
    P_SUMMARY: FAMILY_SUMMARY,
    PROJECTS: projects(OTHER_CWD),
  }, root_files=[P_SUMMARY, f'{P_MONTH}/05/{THIRD.name}']),
  'repair-moved-child': repair_case({
    f'{P_MONTH}/02/{FIRST.name}': FIRST.text,
    f'{Q_MONTH}/05/{THIRD.name}': CHILD,
    P_SUMMARY: FAMILY_SUMMARY,
    PROJECTS: projects(OTHER_CWD),
  }, root_files=[P_SUMMARY, f'{Q_MONTH}/05/{THIRD.name}']),
  # The parent moved into a folder of /work/q, whose day already has another session
  # that pi --session kept under the same name.
  'repair-taken-place': repair_case({
    f'{Q_STASH}/{PLAIN_NAME}': PLAIN.text,
    f'{P_MONTH}/05/{THIRD.name}': PLAIN_CHILD,
    P_SUMMARY: PLAIN_SUMMARY,
    f'{Q_MONTH}/02/{PLAIN_NAME}': OTHER.text,
    Q_SUMMARY: summary(entry(OTHER, PLAIN_NAME, Q_SESSIONS)),
    PROJECTS: projects(OTHER_CWD),
  }, root_files=[P_SUMMARY, Q_SUMMARY, f'{P_MONTH}/05/{THIRD.name}']),
  'repair-unlisted-flat': UNLISTED,
}

FIXTURES: dict[str, object] = {}
