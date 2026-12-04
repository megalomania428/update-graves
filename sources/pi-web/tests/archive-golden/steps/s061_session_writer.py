# Fixtures of step 061: the pi session file the opencode import writes entry by entry
# and the custom record of an opencode message.

# cspell:ignore jsonl udfff
from __future__ import annotations

import io
import json
from typing import TYPE_CHECKING, Protocol

if TYPE_CHECKING:
  from collections.abc import Callable, Mapping
  from types import ModuleType

# The writer has no mode of its own until the opencode import, so the step adds no
# golden case.
CASES: dict[str, dict[str, object]] = {}

# 2026-01-01T00:00:00.000Z
NEW_YEAR_MS = 1_767_225_600_000
NEW_YEAR = '2026-01-01T00:00:00.000Z'
HOUR_MS = 3_600_000
PART_RECORD = 'opencode-import.part'
RECORD_NAMES = (
  'RECORD_PREFIX',
  'SESSION_RECORD',
  'MESSAGE_RECORD',
  'PART_RECORD',
  'EVENT_RECORD',
)
CLOSE: list[object] = ['close']
# Header, taken ids and operations of one writer.
Scenario = tuple[dict[str, object], list[str], list[list[object]]]
# Id, creation, data and columns of an opencode message and the items of its record.
Message = tuple[str, int, dict[str, object], dict[str, object], list[object]]


class ScriptWriter(Protocol):
  # Writer.call takes only functions of the script, but PiSessionWriter is a class with
  # state and OpencodeMessage a dataclass, so the step writes its lines itself.
  script: ModuleType
  lines: list[str]

  def encode(self, value: object) -> object:
    ...


def header(session_id: str, cwd: str = '/work') -> dict[str, object]:
  return {
    'type': 'session',
    'version': 3,
    'id': session_id,
    'timestamp': NEW_YEAR,
    'cwd': cwd,
  }


def add(kind: str, moment_ms: int, fields: Mapping[str, object]) -> list[object]:
  return ['add', kind, moment_ms, fields]


def compaction(moment_ms: int, summary: str, kept: object, tokens: int) -> list[object]:
  fields = {
    'summary': summary,
    'firstKeptEntryId': kept,
    'tokensBefore': tokens,
  }
  return add('compaction', moment_ms, fields)


def carry(entry: dict[str, object]) -> list[object]:
  return ['carry', entry]


def user(moment_ms: int, text: str) -> dict[str, object]:
  return {
    'message': {
      'role': 'user',
      'content': text,
      'timestamp': moment_ms,
    },
  }


def custom(custom_type: str, data: object) -> dict[str, object]:
  return {
    'customType': custom_type,
    'data': data,
  }


def name_entry(entry_id: str, stamp: str, name: object) -> dict[str, object]:
  return {
    'type': 'session_info',
    'id': entry_id,
    'parentId': 'f00df00d',
    'timestamp': stamp,
    'name': name,
  }


def first_ids(script: ModuleType, session_id: str, count: int) -> list[str]:
  # The first ids a session gets, to give them to the next writer as taken.
  writer = script.PiSessionWriter(io.BytesIO(), header(session_id), taken=set())
  return [writer.add('custom', NEW_YEAR_MS, {}) for _ in range(count)]


def session_writer(
  script: ModuleType,
  session_header: dict[str, object],
  taken: list[str],
  operations: list[list[object]],
) -> object:
  handle = io.BytesIO()
  writer = script.PiSessionWriter(handle, session_header, taken=set(taken))
  ids: list[object] = []
  for operation in operations:
    if operation[0] == 'add':
      ids.append(writer.add(*operation[1:]))
    elif operation[0] == 'carry':
      writer.carry(*operation[1:])
    else:
      writer.close()
  return {
    # The lines as text keep the key order of the file.
    'lines': handle.getvalue().decode().split('\n'),
    'ids': ids,
    'message_count': writer.message_count,
    'latest_stamp': writer.latest_stamp,
    'name': writer.name,
  }


def message_record(  # noqa: PLR0913, PLR0917
  script: ModuleType,
  message_id: str,
  created: int,
  data: dict[str, object],
  columns: dict[str, object],
  items: list[object],
) -> object:
  message = script.OpencodeMessage(message_id, created, data, columns)
  return script.message_record(message, items)


def record_names(script: ModuleType) -> object:
  return {
    name: getattr(script, name)
    for name in RECORD_NAMES
  }


def record(
  writer: ScriptWriter,
  fn: str,
  convert: Callable[..., object],
  *given: object,
) -> None:
  # The line of Writer.call for a function, but with the keys of args in the order the
  # writer got them: it writes them in this order. No input here raises.
  line: dict[str, object] = {
    'fn': fn,
    'args': writer.encode(given),
  }
  line['result'] = writer.encode(convert(writer.script, *given))
  writer.lines.append(json.dumps(line))


# Scenarios for repeated keys of the fields, the id of a held compaction and carry.
def key_scenarios() -> list[Scenario]:
  t = NEW_YEAR_MS
  # Fields that repeat the keys of the head keep the place of the key.
  repeated_head = {
    'timestamp': 'own-time',
    'type': 'own-type',
    'parentId': 'own-parent',
    'id': 'own-id',
    'customType': 'x',
  }
  repeated_compaction = {
    'summary': 'own',
    'parentId': 'own-parent',
    'id': 'own-id',
    'timestamp': 'own-time',
    'firstKeptEntryId': 'kept1234',
    'tokensBefore': 1,
  }
  repeats = [
    add('custom', t, repeated_head),
    add('custom', t + 1, {}),
    add('compaction', t + 2, repeated_compaction),
    add('message', t + 3, user(t + 3, 'd')),
  ]
  own_id = {
    'summary': 'own',
    'id': 'own-id',
    'firstKeptEntryId': '',
    'tokensBefore': 1,
  }
  own_close = [
    add('message', t, user(t, 'e')),
    add('compaction', t + 1, own_id),
    CLOSE,
  ]
  own_after = [
    add('compaction', t, own_id),
    add('custom', t + 1, custom(PART_RECORD, 1)),
    CLOSE,
  ]
  carry_held = [
    add('message', t, user(t, 'f')),
    compaction(t + 1, 's', '', 1),
    carry(name_entry('name0003', NEW_YEAR, 'Old')),
    CLOSE,
  ]
  carry_gaps = [
    add('message', t, user(t, 'g')),
    carry({
      'type': 'session_info',
      'parentId': 'old-parent',
      'timestamp': NEW_YEAR,
      'name': 'No id',
    }),
    add('custom', t + 1, custom(PART_RECORD, 1)),
    carry({
      'type': 'custom',
      'id': 'bare0001',
      'timestamp': NEW_YEAR,
      'customType': PART_RECORD,
    }),
    add('custom', t + 2, custom(PART_RECORD, 2)),
  ]
  return [
    (header('ses_repeats'), [], repeats),
    (header('ses_own_close'), [], own_close),
    (header('ses_own_after'), [], own_after),
    (header('ses_carry_held'), [], carry_held),
    (header('ses_carry_gaps'), [], carry_gaps),
  ]


def scenarios(script: ModuleType) -> list[Scenario]:
  t = NEW_YEAR_MS
  reply = {
    'message': {
      'role': 'assistant',
      'content': [{
        'type': 'text',
        'text': 'hello',
      }],
      'api': 'opencode',
      'provider': 'openai',
      'model': 'gpt',
      'stopReason': 'stop',
      'timestamp': t + 3,
    },
  }
  result = {
    'message': {
      'role': 'toolResult',
      'toolCallId': 'call_1',
      'toolName': 'bash',
      'content': [],
      'isError': False,
      'timestamp': t + 4,
    },
  }
  model = {
    'provider': 'openai',
    'modelId': 'gpt',
  }
  chain = [
    add('custom', t, custom('opencode-import.session', {
      'id': 'ses_chain',
    })),
    add('session_info', t, {
      'name': ' \u0422\u0435\u043c\u0430\u3000',
    }),
    add('model_change', t + 1, model),
    add('message', t + 2, user(t + 2, 'hi')),
    add('message', t + 3, reply),
    add('message', t + 4, result),
  ]
  reserved = [add('custom', t + index, custom(PART_RECORD, index)) for index in range(3)]
  stamps = [
    add('message', t - HOUR_MS, user(t - HOUR_MS, 'early')),
    add('session_info', t + HOUR_MS, {
      'name': 'First',
    }),
    carry(name_entry('0000aaaa', '2026-01-01T01:00:00.000Z', 'Second')),
    carry(name_entry('0000bbbb', 'not a time', '   ')),
  ]
  held = [
    add('message', t, user(t, 'a')),
    compaction(t + 1, 's1', '', 10),
    add('custom', t + 2, custom(PART_RECORD, 1)),
    add('custom', t + 3, custom(PART_RECORD, 2)),
    add('model_change', t + 4, model),
    compaction(t + 5, 's2', 'kept1234', 20),
    compaction(t + 6, 's3', '', 30),
    compaction(t + 7, 's4', '', 40),
    add('custom', t + 8, custom(PART_RECORD, 3)),
    CLOSE,
    CLOSE,
  ]
  carried = [
    add('message', t, user(t, 'b')),
    add('compaction', t + 1, {
      'summary': 'no key',
      'tokensBefore': 1,
    }),
    CLOSE,
    carry(name_entry('name0001', '2026-01-01T00:00:00.000Z', 'Old')),
    carry(name_entry('name0002', '2026-01-02T00:00:00.000Z', ' Older ')),
    carry(name_entry('name0003', '2026-01-02T00:00:00.000Z', 42)),
  ]
  falsy = [add('message', t, user(t, 'c'))]
  kept_values: list[object] = [None, 0, [], {}, 1]
  for index, kept in enumerate(kept_values):
    falsy += [
      compaction(t + index, f'k{index}', kept, index),
      add('message', t + index, user(t + index, f'm{index}')),
    ]
  strange = {
    'text': 'a\u2028b\nc"\\\t\u0001\u007f',
    'emoji': '\U0001f600',
    'lone': 'x\ud800y\udfff',
    '\udc00key': 1,
    'escaped': 'lit\\ud800',
    '__proto__': {
      'a': 1,
    },
  }
  unicode = [add('custom', t, custom('x', strange))]
  return [
    (header('ses_chain'), [], chain),
    (header('ses_taken'), [*first_ids(script, 'ses_taken', 2), 'abcdef01'], reserved),
    (header('ses_stamps'), [], stamps),
    (header('ses_held'), [], held),
    (header('ses_carried'), ['name0001', 'name0002'], carried),
    (header('ses_falsy'), [], falsy),
    (header('ses_\u0451\u0436', '/work/\u0451\u0436\udfff'), [], unicode),
    (header('ses_empty'), [], []),
    (header('ses_closed'), [], [CLOSE]),
    *key_scenarios(),
  ]


# Headers differ by case, an error without a name and a header field that is no object.
FAILED: dict[str, object] = {
  'role': 'assistant',
  'error': {
    'name': 'APIError',
    'data': {
      'message': 'm',
      'responseHeaders': {
        'Set-Cookie': 'a=1',
        'sEt-CoOkIe': 'b=2',
        'x-request-id': 'r',
      },
    },
  },
}
USER_ONLY: dict[str, object] = {
  'role': 'user',
}
NO_NAME: dict[str, object] = {
  'error': {
    'data': {
      'responseHeaders': 'set-cookie',
    },
  },
}
CREATED: dict[str, object] = {
  'time_created': NEW_YEAR_MS,
}
ITEMS: list[object] = [
  {
    'partID': 'prt_1',
    'record': PART_RECORD,
  },
  {
    'id': 'prt_2',
    'type': 'text',
  },
]
MESSAGES: tuple[Message, ...] = (
  ('msg_a', NEW_YEAR_MS, FAILED, CREATED, ITEMS),
  ('msg_b', NEW_YEAR_MS, USER_ONLY, {}, []),
  ('msg_c', NEW_YEAR_MS, NO_NAME, {}, []),
)


def writer_fixtures(writer: ScriptWriter) -> None:
  for scenario in scenarios(writer.script):
    record(writer, 'session_writer', session_writer, *scenario)
  for message in MESSAGES:
    record(writer, 'message_record', message_record, *message)
  record(writer, 'record_names', record_names)


# File name in the fixtures directory -> function that fills it.
FIXTURES = {
  'session-writer.jsonl': writer_fixtures,
}
