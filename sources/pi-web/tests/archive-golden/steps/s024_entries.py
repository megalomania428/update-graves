# Fixtures of step 024: archive records, tree slots and the search of record files.
# cspell:ignore cwds jsonl

from __future__ import annotations

import functools
import json
import tempfile
from pathlib import Path
from typing import TYPE_CHECKING, Protocol

if TYPE_CHECKING:
  from collections.abc import Callable, Sequence
  from types import ModuleType


class FileWriter(Protocol):
  # The fixtures writer of fixtures.py: records and slots are classes and the search
  # reads a tree, which a fixture line cannot hold, so the lines are written here.
  script: ModuleType
  lines: list[str]

  def encode(self, value: object) -> object:
    ...


Tree = tuple[tuple[str, bytes | None], ...]

# Records and slots have no mode of their own, so the step adds no golden case.
CASES: dict[str, dict[str, object]] = {}

ROOT = '/data/archived-projects'
# The time of this UUIDv7 is 2025-10-09T08:53:20.123Z, the time of the dated names.
UUID_V7 = '0199c82c-c07b-7123-8456-0123456789ab'
UUID_NAME = f'2025-10-09T08-53-20-123Z_{UUID_V7}.jsonl'
DATED = '2025-10-09T08-53-20-123Z_ses_d.jsonl'
HIDDEN = '.2025-10-09T08-53-20-123Z_ses_h.jsonl'
PLAIN = 'plain.jsonl'
SESSIONS = '/home/u/.pi/agent/sessions/--work-p--'
PROJECT = 'work-p--'
MONTH = f'{PROJECT}/2025/10'
FULL: dict[str, object] = {
  'sessionId': UUID_V7,
  'cwd': '/work/p',
  'archivedAt': '2025-10-09T09:00:00.000Z',
  'originalPath': f'{SESSIONS}/{UUID_NAME}',
  'messageCount': 4,
  'name': 'Fix the build',
  'parentSessionPath': f'{SESSIONS}/parent.jsonl',
}


def without(record: dict[str, object], *keys: str) -> dict[str, object]:
  return {key: value for key, value in record.items() if key not in keys}


BARE = without(FULL, 'name', 'parentSessionPath')
DATED_ENTRY = {**BARE, 'sessionId': 'ses_d', 'originalPath': f'{SESSIONS}/{DATED}'}
HIDDEN_ENTRY = {**BARE, 'sessionId': 'ses_h', 'originalPath': f'{SESSIONS}/{HIDDEN}'}
PLAIN_ENTRY = {**BARE, 'sessionId': 'ses_p', 'originalPath': f'/sessions/{PLAIN}'}

# summary.json records as pi-web and the converter write them, and as a hand edit or a
# cut write leaves them. Booleans and floats in messageCount are environment differences.
RECORDS: tuple[object, ...] = (
  FULL,
  BARE,
  {**FULL, 'name': '', 'parentSessionPath': ''},
  {**FULL, 'name': 5, 'parentSessionPath': None},
  {**FULL, 'cwd': '/work//p/./x/../'},
  {**FULL, 'cwd': 'work/p'},
  {**FULL, 'messageCount': 0, 'extra': 1},
  {**FULL, 'messageCount': -1},
  {**FULL, 'messageCount': 1.5},
  {**FULL, 'originalPath': ''},
  {**FULL, 'originalPath': '/o/p/'},
  [],
  'text',
  None,
  without(FULL, 'messageCount'),
  {**FULL, 'messageCount': '4'},
  {**FULL, 'messageCount': None},
  {**without(FULL, 'sessionId'), 'messageCount': '4'},
  without(FULL, 'sessionId'),
  {**FULL, 'sessionId': 5},
  without(FULL, 'cwd'),
  {**FULL, 'archivedAt': None},
  without(FULL, 'originalPath'),
)
OTHERS: tuple[dict[str, object], ...] = (
  FULL,
  {**FULL, 'name': 'Other', 'messageCount': 9},
  {**FULL, 'cwd': '/work//p'},
  {**FULL, 'cwd': '/work/q'},
  {**FULL, 'sessionId': 'ses_x'},
)
# Moments at the edges of days, months and years, and the cwds of projects.
SLOTS = (
  ('/work/p', 1760000000123),
  ('/work/p', 1767225599999),
  ('/work/p', 1767225600000),
  ('/work/p', 1709164800000),
  ('/work/p', 0),
  ('/work/p', -1),
  ('/work/p', -62135596800000),
  ('/work/p', 253402300799999),
  ('/', 1760000000123),
  ('/work/a:b', 1760000000123),
  ('/home/u/my app', 1760000000123),
)


def header(session_id: object, stamp: str = '2025-10-10T00:00:00.000Z') -> bytes:
  fields = {
    'type': 'session',
    'version': 3,
    'id': session_id,
    'timestamp': stamp,
    'cwd': '/work/p',
  }
  return json.dumps(fields).encode() + b'\n'


# A session id, the name of its file now and the file, None for a missing one.
MOMENTS = (
  (UUID_V7, 'renamed.jsonl', header(UUID_V7)),
  ('ses_d', DATED, header('ses_d')),
  ('ses_d', f'.{DATED}', None),
  ('ses_d', PLAIN, header('ses_d')),
  ('ses_d', PLAIN, b'{"type":"session","id":"ses_d"}\n'),
  ('ses_d', PLAIN, b''),
  ('ses_d', PLAIN, None),
  ('ses_d', '2025-02-30T00-00-00-000Z_ses_d.jsonl', header('ses_d')),
)
# A tree under the tree root, a cwd, a session id and a file name.
PROJECT_FILES: tuple[tuple[Tree, str, str, str], ...] = (
  (((f'{MONTH}/09/{DATED}', header('ses_d')),), '/work/p', 'ses_d', DATED),
  (
    (
      (f'{PROJECT}/2025/01/03/{DATED}', header('ses_d')),
      (f'{PROJECT}/2024/12/30/{DATED}', header('ses_d')),
    ),
    '/work/p',
    'ses_d',
    DATED,
  ),
  (((f'{MONTH}/09/{DATED}', header('ses_x')),), '/work/p', 'ses_d', DATED),
  (
    (
      (f'{PROJECT}/20x5/10/09/{DATED}', header('ses_d')),
      (f'{PROJECT}/2025/1x/09/{DATED}', header('ses_d')),
    ),
    '/work/p',
    'ses_d',
    DATED,
  ),
  (((f'{MONTH}/misc/{DATED}', header('ses_d')),), '/work/p', 'ses_d', DATED),
  ((), '/work/p', 'ses_d', DATED),
  (
    ((f'{MONTH}/09/{DATED}', None), (f'{MONTH}/10/{DATED}', header('ses_d'))),
    '/work/p',
    'ses_d',
    DATED,
  ),
  (((f'work-q--/2025/10/09/{DATED}', header('ses_d')),), '/work/p', 'ses_d', DATED),
  (((f'{MONTH}/{DATED}', header('ses_d')),), '/work/p', 'ses_d', DATED),
  (((f'{MONTH}/09/.{DATED}', header('ses_d')),), '/work/p', 'ses_d', DATED),
  (((f'{MONTH}/09/{DATED}', b''),), '/work/p', 'ses_d', DATED),
)
# A tree under the tree root and a record of the month MONTH.
ENTRY_FILES: tuple[tuple[Tree, dict[str, object]], ...] = (
  (((f'{MONTH}/09/{UUID_NAME}', header(UUID_V7)),), FULL),
  (((f'{MONTH}/12/{UUID_NAME}', header(UUID_V7)),), FULL),
  (
    (
      (f'{MONTH}/09/{UUID_NAME}', header('ses_x')),
      (f'{MONTH}/12/{UUID_NAME}', header(UUID_V7)),
    ),
    FULL,
  ),
  (((f'{MONTH}/09/{UUID_NAME}', header('ses_x')),), FULL),
  (
    (
      (f'{MONTH}/03/{UUID_NAME}', header(UUID_V7)),
      (f'{MONTH}/09/{UUID_NAME}', header(UUID_V7)),
    ),
    FULL,
  ),
  ((), FULL),
  (((f'{MONTH}/03/{DATED}', b''),), DATED_ENTRY),
  (((f'{MONTH}/03/{DATED}', b''), (f'{MONTH}/09/{DATED}', b'')), DATED_ENTRY),
  (((f'{MONTH}/02/{DATED}', header('ses_d')), (f'{MONTH}/09/{DATED}', b'')), DATED_ENTRY),
  (((f'{MONTH}/09/{DATED}', header(None)),), DATED_ENTRY),
  (((f'{MONTH}/09/{DATED}', header(5)),), DATED_ENTRY),
  (((f'{MONTH}/09/{DATED}', None),), DATED_ENTRY),
  (
    ((f'{MONTH}/12/{PLAIN}', header('ses_p')), (f'{MONTH}/03/{PLAIN}', header('ses_p'))),
    PLAIN_ENTRY,
  ),
  ((), PLAIN_ENTRY),
  (((f'{MONTH}/{PLAIN}', header('ses_p')),), PLAIN_ENTRY),
  (((f'{MONTH}/09/{HIDDEN}', header('ses_h')),), HIDDEN_ENTRY),
  (((f'{MONTH}/05/{PLAIN}', b'not json\n'),), PLAIN_ENTRY),
  (((f'{MONTH}/misc/{PLAIN}', header('ses_p')),), PLAIN_ENTRY),
)


def add(
  writer: FileWriter,
  fn: str,
  args: Sequence[object],
  fields: dict[str, object],
) -> None:
  line = {'fn': fn, 'args': writer.encode(list(args)), **fields}
  writer.lines.append(json.dumps(line, sort_keys=True))


def outcome(writer: FileWriter, action: Callable[[], object]) -> dict[str, object]:
  # The class and the text of the error, which the tests compare with the command's.
  try:
    result = action()
  except TypeError as error:
    return {'error': f'{type(error).__name__}: {error}'}
  return {'result': writer.encode(result)}


def recorded(script: ModuleType, data: object) -> dict[str, object]:
  entry = script.ArchiveEntry.from_summary(data)
  return {
    'session_id': entry.session_id,
    'cwd': entry.cwd,
    'archived_at': entry.archived_at,
    'original_path': entry.original_path,
    'message_count': entry.message_count,
    'name': entry.name,
    'parent_session_path': entry.parent_session_path,
    'file_name': entry.file_name,
    'summary': entry.to_summary(),
  }


def build(root: Path, tree: Tree) -> None:
  # A file for bytes, a directory for None.
  for name, raw in tree:
    path = root / name
    if raw is None:
      path.mkdir(parents=True, exist_ok=True)
    else:
      path.parent.mkdir(parents=True, exist_ok=True)
      path.write_bytes(raw)


def relative(found: Path | None, root: Path) -> str | None:
  return None if found is None else str(found.relative_to(root))


def record_lines(writer: FileWriter) -> None:
  script = writer.script
  for data in RECORDS:
    read = functools.partial(recorded, script, data)
    add(writer, 'from_summary', [data], outcome(writer, read))
  for other in OTHERS:
    first = script.ArchiveEntry.from_summary(FULL)
    same = first.same_session(script.ArchiveEntry.from_summary(other))
    add(writer, 'same_session', [FULL, other], {'result': same})


def slot_lines(writer: FileWriter) -> None:
  for cwd, moment in SLOTS:
    slot = writer.script.TreeSlot.at(Path(ROOT), cwd, moment)
    result = {
      'month_dir': str(slot.month_dir),
      'day_dir': str(slot.day_dir),
      'summary': str(slot.summary),
    }
    add(writer, 'tree_slot', [cwd, moment], {'result': result})


def moment_lines(writer: FileWriter) -> None:
  record = {**BARE, 'originalPath': '/old/other.jsonl'}
  for session_id, name, raw in MOMENTS:
    entry = writer.script.ArchiveEntry.from_summary({**record, 'sessionId': session_id})
    with tempfile.TemporaryDirectory() as temp:
      path = Path(temp) / name
      if raw is not None:
        path.write_bytes(raw)
      moment = writer.script.entry_moment(entry, path)
    add(writer, 'entry_moment', [session_id, name, raw], {'result': moment})


def search_lines(writer: FileWriter) -> None:
  script = writer.script
  for tree, cwd, session_id, name in PROJECT_FILES:
    with tempfile.TemporaryDirectory() as temp:
      root = Path(temp)
      build(root, tree)
      found = relative(script.find_project_file(root, cwd, session_id, name), root)
    add(writer, 'find_project_file', [tree, cwd, session_id, name], {'result': found})
  for tree, data in ENTRY_FILES:
    entry = script.ArchiveEntry.from_summary(data)
    with tempfile.TemporaryDirectory() as temp:
      root = Path(temp)
      build(root, tree)
      found = relative(script.entry_file(root / MONTH, entry), root)
    add(writer, 'entry_file', [tree, MONTH, data], {'result': found})


def entries_lines(writer: FileWriter) -> None:
  record_lines(writer)
  slot_lines(writer)
  moment_lines(writer)
  search_lines(writer)


# File name in the fixtures directory -> function that fills it.
FIXTURES = {
  'entries.jsonl': entries_lines,
}
