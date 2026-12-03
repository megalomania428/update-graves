# Fixtures of step 053: the records of moved values, the blocks and results of pi tool
# calls, the stored opencode parts and the tables of links.

# cspell:ignore QUJD
from __future__ import annotations

import json
from typing import TYPE_CHECKING, Protocol

if TYPE_CHECKING:
  from collections.abc import Callable
  from types import ModuleType

  Path = list[str | int]
  Move = tuple[Path, str, Path]

# The parts have no mode of their own until the opencode import, so the step adds no
# golden case.
CASES: dict[str, dict[str, object]] = {}


class ScriptWriter(Protocol):
  # The step uses only script, encode and lines of Writer. Writer.call takes only
  # functions of the script, but the values here are classes and ToolCall takes its
  # fields by name, so the step writes the lines itself.
  script: ModuleType
  lines: list[str]

  def encode(self, value: object) -> object:
    ...


TO_TEXT: Path = ['message', 'content', 0, 'text']
TO_COMMAND: Path = ['message', 'content', 1, 'arguments', 'command']

# Moved values: where a value was in the part, the pi entry and where it is there.
MOVES: tuple[Move, ...] = (
  (['state', 'output'], 'result-1', TO_TEXT),
  (['state', 'input', 'command'], 'assistant-1', TO_COMMAND),
  (['text'], 'user-1', TO_TEXT),
  ([], '', []),
)

TEXT = {
  'type': 'text',
  'text': 'a\nb',
}
IMAGE = {
  'type': 'image',
  'data': 'QUJD',
  'mimeType': 'image/png',
}
EDIT_DETAILS = {
  'diff': '-1 x\n+1 y',
  'patch': '--- a.py\n+++ a.py\n@@ -1,1 +1,1 @@\n-x\n+y\n',
  'firstChangedLine': 1,
}

# The fields of ToolCall by name, with the moment of the result.
CALLS: tuple[tuple[dict[str, object], int], ...] = (
  # A finished call without details.
  (
    {
      'call_id': 'call-1',
      'name': 'bash',
      'arguments': {
        'command': 'ls',
        'timeout': 5,
      },
      'content': [TEXT],
      'is_error': False,
    },
    1767225600000,
  ),
  # Details of an edit and an image after the text.
  (
    {
      'call_id': 'call-2',
      'name': 'edit',
      'arguments': {
        'path': 'a.py',
        'edits': [{
          'oldText': 'x',
          'newText': 'y',
        }],
      },
      'content': [TEXT, IMAGE],
      'is_error': False,
      'details': EDIT_DETAILS,
    },
    1767225600001,
  ),
  # Empty details stay, None leaves them out.
  (
    {
      'call_id': 'call-3',
      'name': 'write',
      'arguments': {},
      'content': [],
      'is_error': False,
      'details': {},
    },
    0,
  ),
  (
    {
      'call_id': 'call-4',
      'name': 'read',
      'arguments': {
        'path': 'a.py',
      },
      'content': [TEXT],
      'is_error': False,
      'details': None,
    },
    2,
  ),
  # A call that did not finish.
  (
    {
      'call_id': '',
      'name': 'mcp_x',
      'arguments': {
        'q': None,
      },
      'content': [{
        'type': 'text',
        'text': '[no result: the tool call did not finish]',
      }],
      'is_error': True,
    },
    3,
  ),
)

TOOL: dict[str, object] = {
  'type': 'tool',
  'callID': 'call-1',
  'tool': 'bash',
  'state': {
    'status': 'completed',
    'input': {
      'command': 'ls',
      'description': 'list',
    },
    'output': 'a\nb',
    'title': 'ls',
    'metadata': {
      'output': 'a\nb',
      'files': [{
        'patch': 'p0',
      }, {
        'patch': 'p1',
      }],
    },
    'time': {
      'start': 1,
      'end': 2,
    },
  },
}
COLUMNS: dict[str, object] = {
  'time_created': 1,
  'time_updated': 2,
}
# A key of the tool input named like the prototype of a JavaScript object.
PROTO: dict[str, object] = {
  'type': 'tool',
  'state': {
    'input': {
      '__proto__': {
        'x': 1,
      },
      'command': 'ls',
    },
  },
}

# The part id, data and other columns of a part with its moved values.
PARTS: tuple[tuple[str, dict[str, object], dict[str, object], list[Move]], ...] = (
  # Nothing moved: no moved key and the data whole.
  ('prt_1', TOOL, COLUMNS, []),
  # Values in the result and in the arguments, one through a list and one twice.
  (
    'prt_2',
    TOOL,
    COLUMNS,
    [
      (['state', 'output'], 'result-1', TO_TEXT),
      (['state', 'input', 'command'], 'assistant-1', TO_COMMAND),
      (
        ['state', 'metadata', 'files', 1, 'patch'],
        'result-1',
        ['message', 'details', 'patch'],
      ),
      (['state', 'output'], 'result-1', TO_TEXT),
    ],
  ),
  # A path missing in the data and one that ends in a list index drop nothing.
  (
    'prt_3',
    TOOL,
    {},
    [
      (['state', 'error'], 'result-1', TO_TEXT),
      (['state', 'metadata', 'files', 0], 'result-1', ['message', 'details']),
    ],
  ),
  (
    'prt_4',
    PROTO,
    COLUMNS,
    [
      (
        ['state', 'input', '__proto__'],
        'assistant-1',
        ['message', 'content', 0, 'arguments', '__proto__'],
      ),
    ],
  ),
  # A text part of a message.
  (
    'prt_5',
    {
      'type': 'text',
      'text': 'hi',
      'time': {
        'start': 1,
      },
    },
    {},
    [(['text'], 'user-1', TO_TEXT)],
  ),
)


def links(script: ModuleType) -> object:
  return {
    'UNFINISHED_TOOL': script.UNFINISHED_TOOL,
    'RESULT_LINKS': script.RESULT_LINKS,
    'CALL_LINKS': script.CALL_LINKS,
  }


def moved_record(script: ModuleType, source: Path, entry: str, target: Path) -> object:
  return script.Moved(tuple(source), entry, tuple(target)).record()


def tool_call_block(script: ModuleType, fields: dict[str, object]) -> object:
  return script.ToolCall(**fields).block()


def tool_call_result(
  script: ModuleType,
  fields: dict[str, object],
  moment_ms: int,
) -> object:
  return script.ToolCall(**fields).result(moment_ms)


def stored_part(
  script: ModuleType,
  part_id: str,
  data: dict[str, object],
  columns: dict[str, object],
  moves: list[Move],
) -> object:
  moved = [
    script.Moved(tuple(source), entry, tuple(target)) for source, entry, target in moves
  ]
  return script.stored_part(script.OpencodePart(part_id, data, columns), moved)


def record(
  writer: ScriptWriter,
  name: str,
  adapter: Callable[..., object],
  *given: object,
) -> None:
  # The line Writer.call writes; no input here raises.
  args = writer.encode(given)
  result = writer.encode(adapter(writer.script, *given))
  line = json.dumps({
    'fn': name,
    'args': args,
    'result': result,
  }, sort_keys=True)
  writer.lines.append(line)


def tool_parts_fixtures(writer: ScriptWriter) -> None:
  record(writer, 'links', links)
  for move in MOVES:
    record(writer, 'moved_record', moved_record, *move)
  for fields, _ in CALLS:
    record(writer, 'tool_call_block', tool_call_block, fields)
  for fields, moment_ms in CALLS:
    record(writer, 'tool_call_result', tool_call_result, fields, moment_ms)
  for part in PARTS:
    record(writer, 'stored_part', stored_part, *part)


# File name in the fixtures directory -> function that fills it.
FIXTURES = {
  'tool-parts.jsonl': tool_parts_fixtures,
}
