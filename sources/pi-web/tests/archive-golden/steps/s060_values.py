# Fixtures of step 060: the usage, stop reason, error and texts of opencode messages
# and the values of opencode session and message rows.

from __future__ import annotations

import json
from typing import TYPE_CHECKING, Protocol

if TYPE_CHECKING:
  from collections.abc import Callable
  from types import ModuleType

# The values have no mode of their own until the opencode import, so the step adds no
# golden case.
CASES: dict[str, dict[str, object]] = {}

# 2026-01-01T00:00:00.000Z
NEW_YEAR_MS = 1_767_225_600_000
DEFAULT_TITLE = 'New session - 2025-10-09T08:53:20.000Z'


class ScriptWriter(Protocol):
  # The step uses call, script, encode and lines of Writer. Writer.call takes only
  # functions of the script, but the rows of sessions and messages are dataclasses
  # whose properties the step reads, so it writes those lines itself.
  script: ModuleType
  lines: list[str]

  def call(self, name: str, *given: object) -> None:
    ...

  def encode(self, value: object) -> object:
    ...


def step(
  input_tokens: int,
  output_tokens: int,
  cost: float,
  **counts: int,
) -> dict[str, object]:
  # A step-finish part as opencode writes it; counts are reasoning, read, write and
  # total, the last one is left out of the part when not given.
  tokens: dict[str, object] = {
    'input': input_tokens,
    'output': output_tokens,
    'reasoning': counts.get('reasoning', 0),
    'cache': {
      'read': counts.get('read', 0),
      'write': counts.get('write', 0),
    },
  }
  if 'total' in counts:
    tokens['total'] = counts['total']
  return {
    'type': 'step-finish',
    'reason': 'stop',
    'cost': cost,
    'tokens': tokens,
  }


TEXT_PART: dict[str, object] = {
  'type': 'text',
  'text': 'hi',
}
TOOL_PART: dict[str, object] = {
  'type': 'tool',
  'tool': 'bash',
}
# Data of a message and its parts; the first ones are the usage tests of the script.
USAGES: tuple[tuple[dict[str, object], list[dict[str, object]]], ...] = (
  (
    {
      'tokens': {
        'input': 20,
        'output': 7,
      },
      'cost': 0.75,
    },
    [
      step(10, 5, 0.25, reasoning=2),
      TEXT_PART,
      step(20, 7, 0.5),
    ],
  ),
  (
    {
      'tokens': {
        'input': 5,
        'output': 6,
        'cache': {
          'read': 0,
          'write': 0,
        },
      },
      'cost': 0.5,
    },
    [],
  ),
  (
    {
      'tokens': {
        'input': 0,
        'output': 0,
      },
      'cost': 0.5,
    },
    [],
  ),
  (
    {
      'tokens': {
        'total': 9,
      },
      'cost': 0,
    },
    [],
  ),
  ({}, []),
  ({}, [step(0, 0, 0)]),
  (
    {
      'tokens': {
        'input': 5,
      },
      'cost': 1,
    },
    [step(0, 0, 0)],
  ),
  ({}, [step(7, 3, 0.25, reasoning=2, read=4, write=6, total=90)]),
  ({}, [step(7, 3, 0.25, reasoning=2, read=4, write=6, total=0)]),
  ({}, [step(1, 1, 0.1, total=-5)]),
  ({}, [step(1, 1, 0.1), step(2, 2, 0.2),
        step(3, 3, 0.3)]),
  ({}, [step(1, 1, 0, reasoning=2),
        step(1, 1, 0, reasoning=-2)]),
  (
    {
      'tokens': {
        'cache': {
          'read': 3,
        },
      },
    },
    [TEXT_PART, TOOL_PART],
  ),
  (
    {
      'tokens': {
        'reasoning': 4,
      },
    },
    [],
  ),
  (
    {
      'tokens': {
        'input': True,
        'output': 1.5,
        'reasoning': '2',
        'cache': 'x',
      },
      'cost': True,
    },
    [],
  ),
  (
    {
      'tokens': [],
      'cost': '0.5',
    },
    [],
  ),
  (
    {
      'tokens': {
        'input': 1,
      },
      'cost': None,
    },
    [],
  ),
  (
    {
      'cost': -0.5,
    },
    [],
  ),
)
# The finish values of opencode but content-filter, which the command takes for an
# error unlike the script, and values a message does not hold.
FINISHES: tuple[object, ...] = (
  'tool-calls',
  'length',
  'error',
  'stop',
  'unknown',
  '',
  None,
  5,
  '__proto__',
  'constructor',
)
ERRORS: tuple[object, ...] = (
  {},
  {
    'name': 'MessageAbortedError',
    'data': {
      'message': 'The operation was aborted.',
    },
  },
  {
    'name': 'MessageAbortedError',
  },
  {
    'name': 'APIError',
    'data': {
      'message': 'bad gateway',
      'statusCode': 502,
    },
  },
  {
    'name': 'MessageOutputLengthError',
    'data': {},
  },
  {
    'name': '',
    'data': {
      'message': 'm',
    },
  },
  {
    'name': 5,
  },
  {
    'name': 'UnknownError',
    'data': [],
  },
  {
    'name': 'UnknownError',
    'data': {
      'message': '',
    },
  },
  {
    'name': 'UnknownError',
    'data': {
      'message': 5,
    },
  },
  {
    'name': 'UnknownError',
    'data': {
      'message': '  spaced  ',
    },
  },
  None,
  'boom',
  [],
)
PARTS: tuple[dict[str, object], ...] = (
  TEXT_PART,
  {
    'type': 'reasoning',
    'text': 'why',
  },
  {
    'type': 'text',
    'text': ' \n',
  },
  {
    'type': 'text',
    'text': '',
  },
  {
    'type': 'reasoning',
    'text': '',
  },
  {
    'type': 'text',
  },
  {
    'type': 'text',
    'text': 5,
  },
  {
    'type': 'tool',
    'text': 'hi',
  },
  {
    'text': 'hi',
  },
)


def row(**columns: object) -> dict[str, object]:
  # A session row as opencode stores it, with the given columns changed.
  base: dict[str, object] = {
    'id': 'ses_a',
    'project_id': 'global',
    'parent_id': None,
    'slug': 'quiet-river',
    'directory': '/work',
    'title': 'Fix the build',
    'version': '1.15.13',
    'share_url': None,
    'time_created': NEW_YEAR_MS,
    'time_updated': NEW_YEAR_MS + 1000,
    'time_archived': None,
  }
  base.update(columns)
  return base


# Python trims these, String.trim() not all of them.
PYTHON_SPACES = '\u0085\u00a0\u2028\u001c\u3000'
SESSIONS: tuple[dict[str, object], ...] = (
  row(),
  row(parent_id='ses_root', title=DEFAULT_TITLE, time_archived=0),
  row(parent_id='', title='Child session - 2025-10-09T08:53:20.000Z'),
  row(title=f'{DEFAULT_TITLE}\n', time_archived=NEW_YEAR_MS + 2000),
  row(title=f'{PYTHON_SPACES}Named{PYTHON_SPACES}'),
  row(title=f'{DEFAULT_TITLE}!'),
  row(title='new session - 2025-10-09T08:53:20.000Z'),
  row(title='New session - 2025-10-09T08:53:20Z'),
  row(title='   '),
  row(title=''),
  row(title=5, directory=5, version=5),
  row(version=''),
  row(time_archived=1.5),
  row(time_archived='1'),
  row(time_created=-1, time_updated='2'),
  row(time_created=1.5, id=5),
  {
    'id': 'ses_b',
  },
)
# Message id, created, data and the other columns of a message row.
MESSAGES: tuple[tuple[str, int, dict[str, object], dict[str, object]], ...] = (
  (
    'msg_a',
    3,
    {
      'time': {
        'created': 3,
        'completed': 5,
      },
    },
    {
      'time_created': 3,
      'time_updated': 5,
    },
  ),
  ('msg_b', 3, {
    'time': {
      'created': 3,
      'completed': 0,
    },
  }, {}),
  ('msg_c', 3, {
    'time': {
      'created': 3,
    },
  }, {}),
  ('msg_d', 3, {
    'time': [],
  }, {}),
  ('msg_e', 3, {
    'time': {
      'completed': '5',
    },
  }, {}),
  ('msg_f', 3, {
    'time': {
      'completed': 1.5,
    },
  }, {}),
  ('msg_g', 3, {
    'time': {
      'completed': -1,
    },
  }, {}),
  ('msg_h', 3, {}, {}),
)


def opencode_session(script: ModuleType, session_row: dict[str, object]) -> object:
  session = script.OpencodeSession.of(session_row)
  return {
    'session_id': session.session_id,
    'parent_id': session.parent_id,
    'directory': session.directory,
    'title': session.title,
    'created': session.created,
    'updated': session.updated,
    'archived': session.archived,
    'file_name': session.file_name,
    'name': session.name,
    'version': session.version,
  }


def opencode_message(
  script: ModuleType,
  message_id: str,
  created: int,
  data: dict[str, object],
  columns: dict[str, object],
) -> object:
  message = script.OpencodeMessage(message_id, created, data, columns)
  return {
    'message_id': message.message_id,
    'created': message.created,
    'data': message.data,
    'columns': message.columns,
    'finished': message.finished,
  }


def record(
  writer: ScriptWriter,
  fn: str,
  convert: Callable[..., object],
  *given: object,
) -> None:
  # Same line as Writer.call writes for a function; no input here raises.
  args = writer.encode(given)
  result = writer.encode(convert(writer.script, *given))
  line = {
    'fn': fn,
    'args': args,
    'result': result,
  }
  writer.lines.append(json.dumps(line, sort_keys=True))


def values_fixtures(writer: ScriptWriter) -> None:
  for data, parts in USAGES:
    writer.call('opencode_usage', data, parts)
    writer.call('has_opencode_usage', data, parts)
  messages: list[dict[str, object]] = [{
    'finish': finish,
  } for finish in FINISHES]
  messages += [{
    'error': error,
    'finish': 'length',
  } for error in ERRORS]
  messages.append({})
  for data in messages:
    writer.call('opencode_stop_reason', data)
    writer.call('opencode_error', data)
  for part in PARTS:
    writer.call('assistant_text', part)
  for session_row in SESSIONS:
    record(writer, 'opencode_session', opencode_session, session_row)
  for message in MESSAGES:
    record(writer, 'opencode_message', opencode_message, *message)


# File name in the fixtures directory -> function that fills it.
FIXTURES = {
  'opencode-values.jsonl': values_fixtures,
}
