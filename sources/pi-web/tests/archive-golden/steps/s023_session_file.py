# Fixtures of step 023: what SessionFile reads from a session file.
# cspell:ignore jsonl ufeff ufeffhi

from __future__ import annotations

import json
import tempfile
from pathlib import Path
from typing import TYPE_CHECKING, Protocol

if TYPE_CHECKING:
  from types import ModuleType


class FileWriter(Protocol):
  # The fixtures writer of fixtures.py: SessionFile reads a file, which a fixture line
  # cannot hold, so its lines are written here from the bytes of the file.
  script: ModuleType
  lines: list[str]

  def encode(self, value: object) -> object:
    ...


# SessionFile has no mode of its own, so the step adds no golden case.
CASES: dict[str, dict[str, object]] = {}

HEADER = (
  b'{"type":"session","version":3,"id":"019a1b2c-3d4e-7f60-8a7b-9c0d1e2f3a4b",'
  b'"timestamp":"2025-10-09T08:53:20.123Z","cwd":"/work/app"}\n'
)
USER = (
  b'{"type":"message","id":"a1","parentId":null,"timestamp":"2025-10-09T08:53:21.000Z",'
  b'"message":{"role":"user","content":[{"type":"text","text":"  Fix the build "}]}}\n'
)
OPENCODE = (
  b'{"type":"message","id":"a2","parentId":"a1","timestamp":"2025-10-09T08:53:22.000Z",'
  b'"message":{"role":"assistant","api":"opencode","content":[]}}\n'
)
RESULT = (
  b'{"type":"message","id":"a3","parentId":"a2","timestamp":"2025-10-09T08:53:23.000Z",'
  b'"message":{"role":"toolResult","toolCallId":"c1","content":[]}}\n'
)
RECORD = (
  b'{"type":"custom","id":"a4","parentId":"a3","timestamp":"2025-10-09T08:53:23.000Z",'
  b'"customType":"opencode-import.message","data":{}}\n'
)
IMPORT_NAME = (
  b'{"type":"session_info","id":"a5","parentId":"a4",'
  b'"timestamp":"2025-10-09T08:53:20.123Z","name":"Imported title"}\n'
)
MODEL = (
  b'{"type":"model_change","id":"a6","parentId":"a5",'
  b'"timestamp":"2025-10-09T08:53:24.000Z","provider":"anthropic","modelId":"claude"}\n'
)
COMPACTION = (
  b'{"type":"compaction","id":"a7","parentId":"a6",'
  b'"timestamp":"2025-10-09T08:53:25.000Z","summary":"s","firstKeptEntryId":"a1",'
  b'"tokensBefore":1}\n'
)
PI_ANSWER = (
  b'{"type":"message","id":"b1","parentId":"a7","timestamp":"2025-10-10T09:00:00.000Z",'
  b'"message":{"role":"assistant","api":"anthropic-messages","content":[]}}\n'
)
PI_NAME = (
  b'{"type":"session_info","id":"b2","parentId":"b1",'
  b'"timestamp":"2025-10-10T09:00:01.000Z","name":"\\u0085 Renamed \\u001c"}\n'
)
THINKING = (
  b'{"type":"thinking_level_change","id":"b3","parentId":"b2",'
  b'"timestamp":"2025-10-10T09:00:02.000Z","thinkingLevel":"high"}\n'
)
LABEL = b'{"type":"label","id":"b4","parentId":"b3","targetId":"a1","label":"x"}\n'
OTHER_CUSTOM = (
  b'{"type":"custom","id":"b5","parentId":"b4","timestamp":"2025-10-10T09:00:03.000Z",'
  b'"customType":"todo","data":{}}\n'
)
# Messages keep to the roles the import writes: other roles are an agreed deviation the
# vitest tests check.
TOOL = b'"message":{"role":"toolResult","content":[]}'


def message(role: bytes, content: bytes, entry_id: bytes = b'm1') -> bytes:
  return (
    b'{"type":"message","id":"' + entry_id + b'","timestamp":"2025-10-09T08:53:21.000Z",'
    b'"message":{"role":"' + role + b'","content":' + content + b'}}\n'
  )


# Whole session files as pi, pi-web and opencode write them, and as a cut or broken
# file holds them.
FILES = (
  b'',
  HEADER,
  HEADER.rstrip(b'\n'),
  HEADER + USER + OPENCODE + RESULT + RECORD + IMPORT_NAME + MODEL + COMPACTION,
  HEADER + USER + OPENCODE + IMPORT_NAME + PI_ANSWER + PI_NAME + THINKING + LABEL,
  HEADER + USER + OTHER_CUSTOM,
  HEADER + USER + PI_NAME.rstrip(b'\n'),
  HEADER.replace(b'\n', b'\r\n') + USER.replace(b'\n', b'\r\n'),
  b'\xef\xbb\xbf' + HEADER + USER,
  b'\n\n' + USER + HEADER + HEADER.replace(b'08:53:20', b'07:00:00') + OPENCODE,
  HEADER + b'not json\n[1]\n"text"\nnull\n{"a":\n{"type":"message","x":"\xff"}\n' + USER,
  HEADER + b'{"id":"n1","timestamp":"2025-10-11T00:00:00.000Z"}\n',
  HEADER
  + b'{"type":"message","id":7,' + TOOL + b'}\n'
  + b'{"type":"message","id":"",' + TOOL + b'}\n'
  + RESULT,
  HEADER
  + message(b'user', b'"   "')
  + message(b'user', b'7', b'm2')
  + message(b'user', b'[{"type":"image","data":"x"},{"type":"text","text":""}]', b'm3')
  + message(b'user', b'["hi",{"type":"text","text":7},{"text":"no type"}]', b'm4')
  + message(
    b'user',
    b'[{"type":"text","text":"  hi "},{"type":"text","text":"there "}]',
    b'm5',
  )
  + message(b'user', b'"later"', b'm6'),
  HEADER
  + message(b'assistant', b'"answer"')
  + message(b'user', b'"\\u3000 ask\\t"', b'm2'),
  HEADER
  + b'{"type":"session_info","id":"s1","timestamp":"2025-10-12T00:00:00.000Z",'
  + b'"name":"A"}\n'
  + b'{"type":"session_info","id":"s2","timestamp":"2025-10-11T00:00:00.000Z",'
  + b'"name":" "}\n'
  + b'{"type":"session_info","id":"s3","name":5}\n'
  + b'{"type":"message","id":"t1","timestamp":"2025-10-13T00:00:00.000Z",' + TOOL + b'}\n'
  + b'{"type":"message","id":"t2","timestamp":"yesterday",' + TOOL + b'}\n'
  + b'{"type":"message","id":"t3","timestamp":1760000000123,' + TOOL + b'}\n',
  b'{"type":"session","id":"x"}\n{"type":"session_info","id":"s1","name":"Bare"}\n',
  # strip() of Python removes U+001C and U+0085 and keeps U+FEFF, trim() does the reverse.
  HEADER + message(b'user', b'"\\u001c\\u0085\\ufeffhi\\ufeff\\u0085\\u001c"'),
  # The import prefix counts at the start of customType only.
  HEADER
  + b'{"type":"custom","id":"c1","customType":"x.opencode-import.message","data":{}}\n'
  + b'{"type":"custom","id":"c2","customType":"opencode-import.message","data":{}}\n',
  # A header without a time: a name without a time and a name with one.
  (
    b'{"type":"session","id":"x"}\n'
    b'{"type":"session_info","id":"s1","name":"No time"}\n'
    b'{"type":"session_info","id":"s2","timestamp":"2025-10-12T00:00:00.000Z",'
    b'"name":"With time"}\n'
  ),
)


def session_file_lines(writer: FileWriter) -> None:
  with tempfile.TemporaryDirectory() as temp:
    path = Path(temp) / 'session.jsonl'
    for raw in FILES:
      path.write_bytes(raw)
      stored = writer.script.SessionFile(path)
      result = {
        'header': stored.header,
        'message_count': stored.message_count,
        'name': stored.name,
        'has_name_entry': stored.has_name_entry,
        'first_user_text': stored.first_user_text,
        'entry_ids': sorted(stored.entry_ids),
        'last_id': stored.last_id,
        'latest_timestamp': stored.latest_timestamp,
        'names': stored.names,
        'foreign': sorted(stored.foreign),
        'carried': stored.carried(),
      }
      line = {
        'fn': 'session_file',
        'args': writer.encode([raw]),
        'result': writer.encode(result),
      }
      writer.lines.append(json.dumps(line, sort_keys=True))


# File name in the fixtures directory -> function that fills it.
FIXTURES = {
  'sessionFile.jsonl': session_file_lines,
}
