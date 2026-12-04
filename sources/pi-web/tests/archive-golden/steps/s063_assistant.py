# Fixtures of step 063: the pi entries of opencode assistant replies and compactions.

# cspell:ignore jsonl
from __future__ import annotations

import io
from itertools import starmap
from typing import TYPE_CHECKING

from .s054_tool_plan import tool
from .s061_session_writer import header, record
from .s062_messages import text, user_data
from .s062_messages import user as row

if TYPE_CHECKING:
  from types import ModuleType

  from .s061_session_writer import ScriptWriter
  from .s062_messages import Message

# The transcript has no mode of its own until the opencode import, so the step adds no
# golden case.
CASES: dict[str, dict[str, object]] = {}


def assistant_data(**fields: object) -> dict[str, object]:
  return {
    'role': 'assistant',
    'providerID': 'p',
    'modelID': 'm1',
    **fields,
  }


def reasoning(value: str) -> dict[str, object]:
  return {
    'type': 'reasoning',
    'text': value,
  }


def step(
  input_tokens: int,
  output_tokens: int,
  cost: float,
  reasoning_tokens: int = 0,
) -> dict[str, object]:
  # The step() of the Python tests T:283-301.
  return {
    'type': 'step-finish',
    'cost': cost,
    'tokens': {
      'input': input_tokens,
      'output': output_tokens,
      'reasoning': reasoning_tokens,
      'cache': {
        'read': 0,
        'write': 0,
      },
    },
  }


def error(name: str, message: str) -> dict[str, object]:
  return {
    'name': name,
    'data': {
      'message': message,
    },
  }


def compaction_user(tail: str, offset: int, suffix: str = '') -> Message:
  # The user message of compaction() of CompactionTailTest T:797-814 with the start of
  # the tail.
  part = {
    'type': 'compaction',
    'tail_start_id': tail,
  }
  return row(f'cu{suffix}', offset, user_data(), [part])


def compaction(tail: str, offset: int) -> list[Message]:
  # The compaction() of CompactionTailTest T:797-814: the user part, then the summary.
  summary = [text('the summary'), step(1, 1, 0.1)]
  return [
    compaction_user(tail, offset),
    row('cs', offset + 1, assistant_data(summary=True), summary),
  ]


def transcript(
  script: ModuleType,
  session_header: dict[str, object],
  messages: list[Message],
) -> object:
  # As the transcript() of step 062, but the writer is closed, which writes a held
  # compaction.
  added = [(
    script.OpencodeMessage(message_id, created, data, message_columns),
    list(starmap(script.OpencodePart, parts)),
  ) for message_id, created, data, message_columns, parts in messages]
  handle = io.BytesIO()
  writer = script.PiSessionWriter(handle, session_header, taken=set())
  converter = script.OpencodeTranscript(writer, None)
  for message, parts in added:
    converter.add(message, parts)
  writer.close()
  # The lines as text keep the key order of the file.
  lines = handle.getvalue().decode().split('\n')
  return {
    'lines': lines,
    'message_count': writer.message_count,
  }


def empty_scenarios() -> list[list[Message]]:
  # EmptyAssistantTest T:702-793: a reply without blocks is kept only with its usage.
  first = row('m1', 10, user_data(), [text('hi')])
  tokens = {
    'input': 5,
    'output': 6,
    'cache': {
      'read': 0,
      'write': 0,
    },
  }
  zero = {
    'input': 0,
    'output': 0,
  }
  total = {
    'total': 9,
  }
  steps = [step(10, 5, 0.25, 2), step(20, 7, 0.5)]
  return [
    [
      first,
      row('m2', 11, assistant_data(finish='stop'), steps),
      row('m3', 12, user_data(), [text('more')]),
      row('m4', 13, assistant_data(finish='length'), [step(3, 4, 1)]),
    ],
    [first, row('m2', 11, assistant_data(tokens=tokens, cost=0.5), [])],
    [first, row('m2', 11, assistant_data(tokens=zero, cost=0.5), [])],
    [first, row('m2', 11, assistant_data(tokens=total, cost=0), [])],
    [
      first,
      row('m2', 11, assistant_data(finish='stop'), []),
      row('m3', 12, assistant_data(finish='unknown'), [step(0, 0, 0)]),
      row('m4', 13, assistant_data(tokens=zero, cost=0), []),
    ],
  ]


def tail_rows(third: dict[str, object], parts: list[dict[str, object]]) -> list[Message]:
  # The rows() of CompactionTailTest T:820-824.
  return [
    row('m1', 10, user_data(), [text('first')]),
    row('m2', 11, assistant_data(), [text('answer')]),
    row('m3', 12, third, parts),
  ]


def tail_scenarios() -> list[list[Message]]:
  # CompactionTailTest T:832-904 in its order, one session each.
  bare = {
    'role': 'user',
  }
  second = [text('second')]
  tail = [text('tail')]
  other = row('m4', 13, assistant_data(modelID='m2'), tail)
  same = row('m4', 13, assistant_data(), tail)
  after = row('m4', 13, user_data(), tail)
  return [
    [*tail_rows(bare, []), other, *compaction('m3', 20)],
    [*tail_rows(bare, []), same, *compaction('m3', 20)],
    [*tail_rows(user_data(), second), same, *compaction('m2', 20)],
    [*tail_rows(assistant_data(), [step(1, 1, 0.1)]), *compaction('m3', 20)],
    [*tail_rows(assistant_data(), []), other, *compaction('m3', 20)],
    [*tail_rows(assistant_data(), []), after, *compaction('m3', 20)],
    [*tail_rows(assistant_data(), []), *compaction('m3', 20)],
    [*tail_rows(bare, []), *compaction('m3', 20)],
    [*tail_rows(user_data(), second), *compaction('elsewhere', 20)],
    [
      *tail_rows(user_data(), second),
      row('m4', 13, assistant_data(), [text('tail'), step(1, 1, 0)]),
      *compaction('m4', 20),
      row('m5', 30, user_data(), [text('after')]),
    ],
  ]


def reply_scenario() -> list[Message]:
  # Blocks in the order of the parts with the tool results after the reply, and replies
  # with an error but no tool calls, which the decision q1-tools leaves as they are.
  parts = [
    reasoning('plan'),
    text('first'),
    tool('bash', {
      'command': 'ls',
    }),
    text('between'),
    tool('read', {
      'filePath': '/work/a.py',
    }, output='x'),
    step(4, 3, 0.5, 1),
  ]
  api = error('APIError', 'bad gateway')
  aborted = error('MessageAbortedError', 'aborted')
  return [
    row('m1', 1, user_data(), [text('go')]),
    row('m2', 2, assistant_data(finish='tool-calls'), parts),
    row('m3', 3, assistant_data(error=api), [step(1, 1, 0)]),
    row('m4', 4, assistant_data(error=aborted), [text('partial')]),
    row('m5', 5, assistant_data(error=api), []),
  ]


def summary_scenario() -> list[Message]:
  # A failed summary without a text stays a reply and uses up its compaction; a single
  # text and reasoning move to the compaction, several stay in the custom entry. A
  # content-filter finish without an error object leaves no error in the compaction.
  overflow = error('ContextOverflowError', 'too long')
  failed = [reasoning('why'), step(1, 0, 0)]
  single = [reasoning('why'), text('one'), step(2, 1, 0.1)]
  several = [text('a'), text('b'), reasoning('x'), reasoning('y')]
  filtered = [text('cut'), reasoning('why')]
  return [
    row('m1', 1, user_data(), [text('go')]),
    row('m2', 2, assistant_data(), [text('answer')]),
    compaction_user('m2', 3),
    row('cs', 4, assistant_data(summary=True, error=overflow), failed),
    row('m3', 5, user_data(), [text('again')]),
    compaction_user('m3', 6, '2'),
    row('cs2', 7, assistant_data(summary=True, modelID='m2'), single),
    row('m4', 8, user_data(), [text('later')]),
    compaction_user('m4', 9, '3'),
    row('cs3', 10, assistant_data(summary=True), several),
    compaction_user('m4', 11, '4'),
    row('cs4', 12, assistant_data(summary=True, finish='content-filter'), filtered),
  ]


def scenarios() -> list[tuple[dict[str, object], list[Message]]]:
  groups = [
    *empty_scenarios(),
    *tail_scenarios(),
    reply_scenario(),
    summary_scenario(),
  ]
  return [(header(f'ses_{index}'), messages) for index, messages in enumerate(groups)]


def assistant_fixtures(writer: ScriptWriter) -> None:
  for session_header, messages in scenarios():
    record(writer, 'transcript', transcript, session_header, messages)


# File name in the fixtures directory -> function that fills it.
FIXTURES = {
  'opencode-assistant.jsonl': assistant_fixtures,
}
