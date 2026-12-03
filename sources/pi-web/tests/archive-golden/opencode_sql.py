# SQL text of synthetic opencode databases for golden cases and vitest fixtures.

# `OpencodeSql` collects the rows OpencodeDb of tests/test_convert_session_archive.py
# inserts, with its defaults, offsets from BASE_MS and part ids.

# The rows become INSERT statements with literal values instead of bound ones: case.json
# keeps the text, and both sqlite3 of Python and node:sqlite run it.

# The modules of this directory are scripts, not a package.

# cspell:ignore opencode
# ruff: noqa: INP001
from __future__ import annotations

import json
import math
from pathlib import Path
from typing import TYPE_CHECKING, NamedTuple

if TYPE_CHECKING:
  from collections.abc import Mapping

HERE = Path(__file__).resolve().parent
SCHEMA = HERE / 'schema.sql'
CWD = '/work/proj-a'
OTHER_CWD = '/work/proj-b'
BASE_MS = 1_760_000_000_000
INT64_MIN = -(2**63)
INT64_MAX = 2**63 - 1


class Raw(NamedTuple):
  # An SQL expression taken as is, such as CAST(X'ff' AS TEXT) for invalid UTF-8.
  sql: str


def number_literal(value: float) -> str:
  # sqlite3 binds an integer of int64 and a finite float, nothing else.
  if isinstance(value, int):
    if not INT64_MIN <= value <= INT64_MAX:
      message = f'{value} does not fit an SQLite integer'
      raise ValueError(message)
    return str(value)
  if not math.isfinite(value):
    message = f'{value} has no SQL literal'
    raise ValueError(message)
  return repr(value)


def text_literal(value: str) -> str:
  # A lone surrogate fails here with UnicodeEncodeError, a ValueError.
  data = value.encode('utf-8')
  if '\0' in value:
    # sqlite3 refuses a script with a NUL character, a text may still hold one.
    return f"CAST(X'{data.hex()}' AS TEXT)"
  return "'" + value.replace("'", "''") + "'"


def literal(value: object) -> str:
  # The SQL literal of a value as sqlite3 would bind it, with the same storage class.
  if value is None:
    return 'NULL'
  if isinstance(value, Raw):
    return value.sql
  if isinstance(value, bool):
    return str(int(value))
  if isinstance(value, (int, float)):
    return number_literal(value)
  if isinstance(value, str):
    return text_literal(value)
  if isinstance(value, bytes):
    return f"X'{value.hex()}'"
  message = f'no SQL literal for {type(value).__name__}'
  raise TypeError(message)


# The columns of a session row OpencodeDb.session fills by default.
SESSION_DEFAULTS: dict[str, object] = {
  'project_id': 'prj_a',
  'slug': 'quick-falcon',
  'directory': CWD,
  'title': 'A real title',
  'version': '1.2.16',
  'share_url': None,
  'time_archived': None,
}


class OpencodeSql:
  # The order of statements is the order of rows; the stored values match OpencodeDb,
  # which opencode_selftest.py checks, while the code is not a copy of it.
  def __init__(self) -> None:
    self.parts = 0
    self.statements: list[str] = []

  def session(
    self,
    session_id: str,
    offset: int,
    parent: str | None = None,
    **fields: object,
  ) -> None:
    created = BASE_MS + offset
    row = {'id': session_id, 'parent_id': parent, **SESSION_DEFAULTS}
    row.update(time_created=created, time_updated=created + 1)
    row.update(fields)
    self.insert('session', row)

  def insert(self, table: str, row: dict[str, object]) -> None:
    names = ', '.join(row)
    values = ', '.join(literal(value) for value in row.values())
    sql = f'INSERT INTO {table} ({names}) VALUES ({values});'  # noqa: S608  # nosec B608
    self.statements.append(sql)

  def record(
    self, table: str, ids: Mapping[str, object], moment: tuple[int, int], data: object,
  ) -> None:
    # A message or a part: its ids, the created and updated times and the JSON data.
    created, updated = moment
    self.insert(table, {
      **ids,
      'time_created': created,
      'time_updated': updated,
      'data': json.dumps(data),
    })

  def message(
    self,
    session_id: str,
    message_id: str,
    offset: int,
    data: dict[str, object],
    parts: list[dict[str, object]] | None = None,
  ) -> None:
    created = BASE_MS + offset
    owner = {'id': message_id, 'session_id': session_id}
    self.record('message', owner, (created, created + 2), data)
    for part in parts or []:
      self.parts += 1
      ids = {'id': f'prt_{self.parts:05d}', 'message_id': message_id}
      self.record('part', {**ids, 'session_id': session_id}, (created, created + 1), part)

  def exchange(self, session_id: str, offset: int) -> None:
    # A user message saying hi and the assistant answer one millisecond later.
    for suffix, moment, data, words in (
      ('u', offset, user_data(), 'hi'),
      ('a', offset + 1, assistant_data(), 'hello'),
    ):
      self.message(session_id, f'{session_id}-{suffix}', moment, data, [text(words)])

  def take(self) -> str:
    # The statements so far, one per line; the part counter goes on, so a later delta
    # of the same database gets new part ids.
    script = ''.join(f'{statement}\n' for statement in self.statements)
    self.statements = []
    return script

  def database(self) -> str:
    # The whole SQL of a new database: the tables and the rows so far.
    return schema() + self.take()


def schema() -> str:
  return SCHEMA.read_text(encoding='utf-8')


# Builders of message and part data; the key order is that of the JSON text.
def assistant_data(**fields: object) -> dict[str, object]:
  return {
    'role': 'assistant',
    'providerID': 'p',
    'modelID': 'm1',
    **fields,
  }


def user_data(model: str = 'm1') -> dict[str, object]:
  return {
    'role': 'user',
    'model': {
      'providerID': 'p',
      'modelID': model,
    },
  }


def tool(
  name: str,
  given: dict[str, object],
  output: str | None = 'done',
  **state: object,
) -> dict[str, object]:
  # A completed opencode tool part unless the state says otherwise.
  timing = {'start': BASE_MS + 50, 'end': BASE_MS + 60}
  flags = {'truncated': False}
  body: dict[str, object] = {'status': 'completed', 'input': given, 'title': name}
  body.update(metadata=flags, time=timing)
  body.update(state)
  if output is not None:
    body['output'] = output
  return {'type': 'tool', 'callID': f'call_{name}', 'tool': name, 'state': body}


def text(value: str) -> dict[str, object]:
  return {
    'type': 'text',
    'text': value,
  }
