# Fixtures of step 025: the file name, the message count and the flat record of the old
# archive index.
# cspell:ignore jsonl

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
  # The fixtures writer of fixtures.py: the count and the flat record read a session
  # file, which a fixture line cannot hold, so the lines are written here.
  script: ModuleType
  lines: list[str]

  def call(self, name: str, *given: object) -> None:
    ...

  def encode(self, value: object) -> object:
    ...


# The summaries have no mode of their own, so the step adds no golden case.
CASES: dict[str, dict[str, object]] = {}

# The time of this UUIDv7 is 2025-10-09T08:53:20.123Z.
UUID_V7 = '0199c82c-c07b-7123-8456-0123456789ab'
STAMP = '2025-10-10T00:00:00.000Z'
DATED = '2025-10-09T08-53-20-123Z_ses_d.jsonl'
TARGET = '/data/archived-sessions/session.jsonl'
SESSIONS = '/home/u/.pi/agent/sessions/--work-p--'
RECORD: dict[str, object] = {
  'sessionId': UUID_V7,
  'cwd': '/work/p',
  'archivedAt': '2025-10-11T09:00:00.000Z',
  'originalPath': f'{SESSIONS}/{UUID_V7}.jsonl',
  'messageCount': 4,
  'name': 'Fix the build',
  'parentSessionPath': f'{SESSIONS}/parent.jsonl',
}
BARE = {
  key: value for key, value in RECORD.items() if key not in {'name', 'parentSessionPath'}
}


def line(value: object) -> bytes:
  return json.dumps(value).encode() + b'\n'


def header(session_id: object, stamp: str | None = STAMP) -> bytes:
  fields: dict[str, object] = {'type': 'session', 'version': 3, 'id': session_id}
  if stamp is not None:
    fields['timestamp'] = stamp
  return line({**fields, 'cwd': '/work/p'})


def message(role: str, content: object) -> bytes:
  data = {'role': role, 'content': content, 'timestamp': 1760000000123}
  return line({'type': 'message', 'id': 'm1', 'timestamp': STAMP, 'message': data})


PARTS = [
  {'type': 'text', 'text': ' a '},
  {'type': 'image'},
  {'type': 'text', 'text': 'b '},
]
TALK = (
  header(UUID_V7)
  + message('user', '  Hello there  ')
  + message('assistant', [{'type': 'text', 'text': 'Hi'}])
)
# Index records as pi-web and the converter wrote them, and as a cut write leaves them.
NAMED: tuple[dict[str, object], ...] = (
  {'archivePath': '/data/archived-sessions/a.jsonl', 'originalPath': '/s/b.jsonl'},
  {'archivePath': '', 'originalPath': '/s/b.jsonl'},
  {'archivePath': 5, 'originalPath': '/s/b.jsonl'},
  {'archivePath': None, 'originalPath': '/s/b.jsonl'},
  {'originalPath': '/s/b.jsonl'},
  {'archivePath': 'archived-sessions/c.jsonl'},
  {'archivePath': '/s/dir/'},
  {'archivePath': '/s/my session.jsonl'},
  {'originalPath': ''},
  {},
)
# A record and the session file it names, None for a missing one.
COUNTED: tuple[tuple[dict[str, object], bytes | None], ...] = (
  ({'messageCount': 3}, None),
  ({'messageCount': 0}, None),
  ({'messageCount': -1}, None),
  ({}, TALK),
  ({'messageCount': '3'}, TALK),
  ({'messageCount': None}, TALK),
  ({}, TALK + b'not json\n' + line({'type': 'custom', 'customType': 'x'})),
  ({}, header(UUID_V7)),
  ({}, b''),
  ({}, None),
)
# A summary record, the name of the readable file now and its contents.
FLAT: tuple[tuple[dict[str, object], str, bytes | None], ...] = (
  (RECORD, f'{UUID_V7}.jsonl', TALK),
  (BARE, 'renamed.jsonl', TALK),
  ({**BARE, 'sessionId': 'ses_d'}, DATED, header('ses_d') + message('user', 'Dated')),
  ({**BARE, 'sessionId': 'ses_p'}, 'plain.jsonl', header('ses_p') + message('user', 'x')),
  ({**BARE, 'sessionId': 'ses_p'}, 'plain.jsonl', header('ses_p', None)),
  ({**RECORD, 'name': '', 'parentSessionPath': ''}, f'{UUID_V7}.jsonl', TALK),
  (
    BARE,
    f'{UUID_V7}.jsonl',
    header(UUID_V7)
    + message('assistant', 'First')
    + message('user', PARTS)
    + message('user', 'Later'),
  ),
  (BARE, f'{UUID_V7}.jsonl', header(UUID_V7) + message('user', 'cut \ud800')),
  (BARE, f'{UUID_V7}.jsonl', header(UUID_V7)),
  (BARE, f'{UUID_V7}.jsonl', None),
)


def add(
  writer: FileWriter,
  fn: str,
  args: Sequence[object],
  fields: dict[str, object],
) -> None:
  item = {'fn': fn, 'args': writer.encode(list(args)), **fields}
  writer.lines.append(json.dumps(item, sort_keys=True))


def outcome(writer: FileWriter, action: Callable[[], object]) -> dict[str, object]:
  # A file that cannot be read is the ReadError of the script, which the tests expect.
  try:
    result = action()
  except writer.script.ReadError:
    return {'error': 'ReadError'}
  return {'result': writer.encode(result)}


def session_file(directory: str, name: str, raw: bytes | None) -> Path:
  path = Path(directory) / name
  if raw is not None:
    path.write_bytes(raw)
  return path


def summaries_lines(writer: FileWriter) -> None:
  script = writer.script
  for record in NAMED:
    writer.call('record_file_name', record)
  for record, raw in COUNTED:
    with tempfile.TemporaryDirectory() as temp:
      path = session_file(temp, 'count.jsonl', raw)
      count = functools.partial(script.record_count, record, path)
      counted = outcome(writer, count)
    add(writer, 'record_count', [record, raw], counted)
  for data, name, raw in FLAT:
    entry = script.ArchiveEntry.from_summary(data)
    with tempfile.TemporaryDirectory() as temp:
      path = session_file(temp, name, raw)
      build = functools.partial(script.flat_record, entry, path, Path(TARGET))
      flat = outcome(writer, build)
    add(writer, 'flat_record', [data, name, raw, TARGET], flat)


# File name in the fixtures directory -> function that fills it.
FIXTURES = {
  'summaries.jsonl': summaries_lines,
}
