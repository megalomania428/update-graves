# Fixtures of step 021: session times from names and headers, and header lines.
# cspell:ignore jsonl

from __future__ import annotations

import json
import tempfile
from pathlib import Path
from typing import TYPE_CHECKING, Protocol

if TYPE_CHECKING:
  from types import ModuleType


class FileWriter(Protocol):
  # The fixtures writer of fixtures.py: header_ms reads a file, which a fixture line
  # cannot hold, so its lines are written here from the bytes of the file.
  script: ModuleType
  lines: list[str]

  def call(self, name: str, *given: object) -> None:
    ...

  def encode(self, value: object) -> object:
    ...


# The functions have no mode of their own, so the step adds no golden case.
CASES: dict[str, dict[str, object]] = {}

UUID_V7 = '019a1b2c-3d4e-7f60-8a7b-9c0d1e2f3a4b'
UUID_V4 = '5f0c2d1e-3b4a-4c5d-8e6f-7a8b9c0d1e2f'
NAME = '2025-10-09T08-53-20-123Z_ses_a.jsonl'
# Session ids and file names as pi, pi-web and opencode write them, and dates that do
# not exist.
CREATED = (
  (UUID_V7, NAME),
  (UUID_V7.upper(), ''),
  (UUID_V4, NAME),
  ('ses_a', NAME),
  ('ses_a', f'.{NAME}'),
  ('ses_a', f'...{NAME}'),
  ('ses_a', '2024-02-29T23-59-59-999Z_ses_a.jsonl'),
  ('ses_a', '1969-12-31T23-59-59-999Z_ses_a.jsonl'),
  ('ses_a', '2025-13-09T08-53-20-123Z_ses_a.jsonl'),
  ('ses_a', '2025-02-29T08-53-20-123Z_ses_a.jsonl'),
  ('ses_a', '2025-10-09T24-00-00-000Z_ses_a.jsonl'),
  ('ses_a', '2025-10-09T08-53-60-000Z_ses_a.jsonl'),
  ('ses_a', '0000-01-01T00-00-00-000Z_ses_a.jsonl'),
  ('ses_a', '2025-10-09T08-53-20-123Z.jsonl'),
  ('ses_a', 'ses_a.jsonl'),
  ('', ''),
)
FILE_KEYS = ('a.jsonl', '.a.jsonl', '...a.jsonl', 'a.b.', '', '.')
STAMP = b'"timestamp":"2025-10-09T08:53:20.123Z"'
# First lines of session files: what the producers write, and what a cut or broken
# file holds.
LINES = (
  b'{"type":"session",' + STAMP + b'}\n',
  b'{' + STAMP + b'}',
  b'',
  b'\n',
  b'\r\n',
  b'  {"a":1}  \r\n',
  b'{"a":1,"a":2}\n',
  b'{"a":"\\ud800"}\n',
  b'{"a":"\xd1\x84"}\n',
  b'\xef\xbb\xbf{"a":1}\n',
  b'{"a":"\xff"}\n',
  b'{"a":\n',
  b'{"a":1} {"b":2}\n',
  b'[{"a":1}]\n',
  b'1\n',
  b'"text"\n',
  b'null\n',
)
# Whole files for header_ms: only the first line counts.
HEADERS = (
  b'{"type":"session",' + STAMP + b'}\n{"type":"message"}\n',
  b'{' + STAMP + b'}',
  b'',
  b'\n{' + STAMP + b'}\n',
  b'\xef\xbb\xbf{' + STAMP + b'}\n',
  b'[{' + STAMP + b'}]\n',
  b'{"timestamp":"2025-02-29T08:53:20.123Z"}\n',
  b'{"timestamp":"yesterday"}\n',
  b'{"timestamp":""}\n',
  b'{"timestamp":1760000000123}\n',
  b'{"timestamp":null}\n',
  b'{"type":"session"}\n',
)


def header_ms_lines(writer: FileWriter) -> None:
  with tempfile.TemporaryDirectory() as temp:
    path = Path(temp) / 'session.jsonl'
    for raw in HEADERS:
      path.write_bytes(raw)
      line = {
        'fn': 'header_ms',
        'args': writer.encode([raw]),
        'result': writer.script.header_ms(path),
      }
      writer.lines.append(json.dumps(line, sort_keys=True))


def files_fixtures(writer: FileWriter) -> None:
  for session_id, name in CREATED:
    writer.call('created_ms', session_id, name)
  for name in FILE_KEYS:
    writer.call('file_key', name)
  for raw in LINES:
    writer.call('parse_json_line', raw)
  header_ms_lines(writer)


# File name in the fixtures directory -> function that fills it.
FIXTURES = {
  'files.jsonl': files_fixtures,
}
