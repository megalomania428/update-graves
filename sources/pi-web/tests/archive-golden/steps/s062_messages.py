# Fixtures of step 062: the pi entries of opencode user messages and of messages of
# other roles.

# cspell:ignore jsonl QUJD QUJDRA PHN2Zz4 cfuvid
from __future__ import annotations

import io
from itertools import starmap
from typing import TYPE_CHECKING

from .s061_session_writer import header, record

if TYPE_CHECKING:
  from types import ModuleType

  from .s061_session_writer import ScriptWriter

# The transcript has no mode of its own until the opencode import, so the step adds no
# golden case.
CASES: dict[str, dict[str, object]] = {}

# 2026-01-01T00:00:00.000Z
NEW_YEAR_MS = 1_767_225_600_000
SECOND_MS = 1_000
# Id, data and columns of an opencode part.
Part = tuple[str, dict[str, object], dict[str, object]]
# Id, creation, data, columns and parts of an opencode message.
Message = tuple[str, int, dict[str, object], dict[str, object], list[Part]]
PNG = 'data:image/png;base64,QUJD'


def text(value: object) -> dict[str, object]:
  return {
    'type': 'text',
    'text': value,
  }


def image(url: str) -> dict[str, object]:
  # The type of the part is not the one of the data URL, as in ImageTypeTest.
  return {
    'type': 'file',
    'mime': 'image/x',
    'url': url,
  }


def user_data(model: object = 'm1', provider: object = 'p') -> dict[str, object]:
  return {
    'role': 'user',
    'model': {
      'providerID': provider,
      'modelID': model,
    },
  }


def columns(offset: int) -> dict[str, object]:
  return {
    'time_created': NEW_YEAR_MS + offset * SECOND_MS,
    'time_updated': NEW_YEAR_MS + offset * SECOND_MS,
  }


def user(
  message_id: str,
  offset: int,
  data: dict[str, object],
  parts: list[dict[str, object]],
) -> Message:
  # The parts get the ids <message>-p1, <message>-p2 and so on.
  rows = [
    (f'{message_id}-p{index}', item, columns(offset))
    for index, item in enumerate(parts, 1)
  ]
  return (message_id, NEW_YEAR_MS + offset * SECOND_MS, data, columns(offset), rows)


def transcript(
  script: ModuleType,
  session_header: dict[str, object],
  messages: list[Message],
) -> object:
  handle = io.BytesIO()
  writer = script.PiSessionWriter(handle, session_header, taken=set())
  converter = script.OpencodeTranscript(writer, None)
  for message_id, created, data, message_columns, parts in messages:
    message = script.OpencodeMessage(message_id, created, data, message_columns)
    converter.add(message, list(starmap(script.OpencodePart, parts)))
  return {
    # The lines as text keep the key order of the file.
    'lines': handle.getvalue().decode().split('\n'),
    'message_count': writer.message_count,
  }


def image_scenarios() -> list[list[Message]]:
  # ImageTypeTest T:1008-1045: one user message with the files.
  urls = (
    ['data:image/png;base64,QUJD', 'data:image/jpeg;base64,QUJD'],
    ['data:IMAGE/PNG;charset=x;base64,QUJD'],
    ['data:image/bmp;base64,QUJDRA=='],
    ['data:image/svg+xml,%3Csvg%2F%3E', 'data:image/svg+xml;base64,PHN2Zz4='],
  )
  return [[user('m-u', 10, user_data(), [image(url) for url in group])] for group in urls]


def lossless_scenario() -> list[Message]:
  # The user messages m1 and m4 of LosslessTest T:1373-1475.
  summary = {
    'diffs': [{
      'file': 'a.py',
      'before': 'x\n',
      'after': 'y\n',
    }],
  }
  png = {
    'type': 'file',
    'mime': 'image/png',
    'url': PNG,
  }
  compaction = {
    'type': 'compaction',
    'auto': True,
  }
  return [
    user('m1', 10, {
      **user_data(),
      'summary': summary,
    }, [text('please'), png]),
    user('m4', 40, user_data(), [compaction]),
  ]


def model_scenario() -> list[Message]:
  # A model change only for a new pair of strings; a missing or broken model keeps the
  # current one, a message without parts still gets its model change.
  return [
    user('m1', 1, user_data(), [text('one')]),
    user('m2', 2, user_data(), [text('same')]),
    user('m3', 3, user_data('m2'), [text('model')]),
    user('m4', 4, {
      'role': 'user',
    }, [text('none')]),
    user('m5', 5, user_data('m2', 'q'), [text('provider')]),
    user('m6', 6, user_data(''), [text('empty')]),
    user('m7', 7, user_data(7), [text('number')]),
    user('m8', 8, {
      'role': 'user',
      'model': ['p', 'm1'],
    }, [text('list')]),
    user('m9', 9, user_data('m3'), []),
    user('m10', 10, user_data('m1'), [text('back')]),
  ]


def part_scenario() -> list[Message]:
  # The texts move to the user message by their place among all blocks; empty and
  # broken texts and parts of other types stay in the custom entry only.
  agent = {
    'type': 'agent',
    'name': 'explore',
  }
  synthetic = {
    'type': 'text',
    'text': 'auto',
    'synthetic': True,
  }
  linked = {
    'type': 'file',
    'mime': 'application/pdf',
    'url': 'file:///work/a.pdf',
  }
  return [
    user('m1', 1, user_data(), [
      image(PNG),
      text('first'),
      text(''),
      text('  '),
      text(5),
      {
        'type': 'text',
      },
      agent,
      synthetic,
      linked,
    ]),
    user('m2', 2, user_data(), [text(''), agent]),
    user('m3', 3, user_data(), [{
      'type': 'step-start',
    }]),
  ]


def role_scenario() -> list[Message]:
  # Messages of other roles keep all their parts in the custom entry, without a model
  # change, and lose only the cookies of an API error.
  error = {
    'name': 'APIError',
    'data': {
      'message': 'bad gateway',
      'responseHeaders': {
        'Set-Cookie': '_cfuvid=1',
        'request-id': 'req_1',
      },
    },
  }
  return [
    user('m1', 1, {
      'role': 'system',
      'providerID': 'p',
      'modelID': 'm1',
      'error': error,
    }, [text('hidden')]),
    user('m2', 2, {}, [text('no role')]),
    user('m3', 3, {
      'role': 5,
    }, []),
    user('m4', 4, user_data(), [text('after')]),
  ]


def scenarios() -> list[tuple[dict[str, object], list[Message]]]:
  groups = [
    *image_scenarios(),
    lossless_scenario(),
    model_scenario(),
    part_scenario(),
    role_scenario(),
  ]
  return [(header(f'ses_{index}'), messages) for index, messages in enumerate(groups)]


def transcript_fixtures(writer: ScriptWriter) -> None:
  for session_header, messages in scenarios():
    record(writer, 'transcript', transcript, session_header, messages)


# File name in the fixtures directory -> function that fills it.
FIXTURES = {
  'opencode-transcript.jsonl': transcript_fixtures,
}
