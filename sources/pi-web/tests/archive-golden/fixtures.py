#!/usr/bin/env python3
# Writes the results of functions of convert-session-archive.py as JSONL fixtures for
# the vitest tests of pi-web-archive. Inputs come only from the forms pi, pi-web and
# opencode write, since the command reads other forms by the rules of Node.

# cspell:ignore jsonl ufffd xbfx
from __future__ import annotations

import argparse
import copy
import importlib.util
import json
import sys
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
  from collections.abc import Callable, Sequence
  from types import ModuleType

SCRIPT = Path(__file__).resolve().parents[2] / 'scripts' / 'convert-session-archive.py'
MODULE_NAME = 'convert_session_archive'
STAMP = '2026-01-02T03:04:05.000Z'
COOKIES = {
  'error': {
    'data': {
      'responseHeaders': {
        'Set-Cookie': 'a=1',
        'etag': 'x',
      },
    },
  },
}
ISO_MS = (
  0,
  -1,
  -1000,
  1_760_000_000_123,
  951_782_400_000,
  253_402_300_799_999,
  -62_135_596_800_000,
  -62_135_596_800_001,
  253_402_300_800_000,
)
# Stamps in the form toISOString() and iso_ms() write, valid or not as a date, and
# values that are no stamps, for which parsing must give no value.
PARSE_ISO_MS = (
  '2026-01-02T03:04:05.678Z',
  '2026-01-02T03:04:05.001Z',
  '2024-02-29T00:00:00.000Z',
  '2000-02-29T12:00:00.000Z',
  '2026-02-29T00:00:00.000Z',
  '1900-02-29T00:00:00.000Z',
  '2026-04-31T00:00:00.000Z',
  '2026-13-01T00:00:00.000Z',
  '2026-00-01T00:00:00.000Z',
  '2026-01-00T00:00:00.000Z',
  '2026-01-02T24:00:00.000Z',
  '2026-01-02T03:60:00.000Z',
  '2026-01-02T03:04:60.000Z',
  '0001-01-01T00:00:00.000Z',
  '0000-01-01T00:00:00.000Z',
  '9999-12-31T23:59:59.999Z',
  '1969-12-31T23:59:59.999Z',
  '1970-01-01T00:00:00.000Z',
  '',
  'not a time',
  None,
  1_760_000_000_000,
)
LATER_STAMP = (
  (None, STAMP),
  (STAMP, None),
  (None, None),
  (STAMP, '2026-01-02T03:04:04.999Z'),
  (STAMP, '2026-01-02T03:04:05.001Z'),
  ('not a time', STAMP),
  (STAMP, 'not a time'),
)
# Broken UTF-8 as a cut text leaves it, a byte order mark and Cyrillic.
RAW_TEXTS = (
  b'abc',
  b'\xff',
  b'a\x80b',
  b'\xe2\x82',
  b'\xef\xbb\xbfx',
  '\u0442\u0435\u0441\u0442'.encode(),
)
NESTED = {
  'a': [1, {
    'b': 2,
  }],
  'c': None,
}

WHOLE_INPUTS: tuple[object, ...] = (5, -3, 0, True, False, 1.5, '5', None, [], {})
HEADERS = {
  'set-cookie': 'a',
  'SET-COOKIE': 'b',
  'etag': 'x',
}
Call = tuple[str, tuple[object, ...]]
JSON_CALLS: tuple[Call, ...] = (
  *(('whole', (value, )) for value in WHOLE_INPUTS),
  *(('object_of', (value, )) for value in ({
    'a': 1,
  }, [1], 'x', None)),
  *(('without_surrogates', (value, ))
    for value in ('a\ud800b', {
      'k\udc00': ['\ud83d', '\U0001f600', 1],
    }, 5, None)),
  *(('load_object', (text, )) for text in
    ('{"a": 1}', ' {"a": [1, 2]} ', '[1]', 'not json', '{"t": "\\ud800x"}', 5)),
  *(('decode_text', (raw, )) for raw in RAW_TEXTS),
  *(('get_path', (NESTED, path))
    for path in (['a', 1, 'b'], ['a', 5], ['a', -1], ['a', 'b'], ['c'], ['d'], [])),
  ('get_path', ([1], [0])),
  ('get_path', ({
    '0': 1,
  }, [0])),
  ('put_path', ({}, ['a', 'b'], 1)),
  ('put_path', ({}, ['a', 2, 'b'], 'x')),
  ('put_path', ({
    'a': [None],
  }, ['a', 0], 5)),
  ('put_path', ({
    'a': [1],
  }, ['a', 0, 'b'], 1)),
  ('put_path', ({
    'a': 'text',
  }, ['a', 'b'], 1)),
  ('put_path', ({
    'a': {},
  }, ['a', 0], 1)),
  ('put_path', ({
    'a': [],
  }, ['a', 'k'], 1)),
  ('drop_path', ({
    'a': {
      'b': 1,
      'c': 2,
    },
  }, ['a', 'b'])),
  ('drop_path', ({
    'a': 1,
  }, ['x', 'y'])),
  ('drop_path', ({
    'a': [1],
  }, ['a', 0])),
  ('same_json', (1, 1)),
  ('same_json', (1, True)),
  ('same_json', ({
    'a': 1,
    'b': [1, 2],
  }, {
    'b': [1, 2],
    'a': 1,
  })),
  ('same_json', ('1', 1)),
  ('same_json', ('a', 'a')),
  ('same_json', (None, None)),
  ('same_json', ([1, 2], [2, 1])),
  ('same_json', ({
    'a': None,
  }, {})),
  ('without_cookies', (COOKIES, )),
  ('without_cookies', ({
    'error': {
      'data': {
        'responseHeaders': HEADERS,
      },
    },
  }, )),
  ('without_cookies', ({
    'error': {
      'data': {
        'responseHeaders': ['x'],
      },
    },
  }, )),
  (
    'without_cookies',
    ({
      'error': {
        'data': {
          'responseHeaders': {
            'etag': 'x',
          },
        },
      },
    }, ),
  ),
  ('without_cookies', ({}, )),
)
# Functions that change their first argument: the result is that argument after the call.
MUTATING = frozenset({'put_path', 'drop_path'})


def load_script() -> ModuleType:
  spec = importlib.util.spec_from_file_location(MODULE_NAME, SCRIPT)
  if spec is None or spec.loader is None:
    message = f'cannot load {SCRIPT}'
    raise ImportError(message)
  module = importlib.util.module_from_spec(spec)
  # Dataclasses of the script look their module up in sys.modules.
  sys.modules[MODULE_NAME] = module
  spec.loader.exec_module(module)
  return module


def encode(value: object, missing: object) -> object:
  # JSON has no MISSING and no bytes: they become tagged objects the tests decode.
  if value is missing:
    return {
      '$missing': True,
    }
  if isinstance(value, bytes):
    return {
      '$bytes': value.hex(),
    }
  if isinstance(value, (list, tuple)):
    return [encode(item, missing) for item in value]
  if isinstance(value, dict):
    return {
      str(key): encode(item, missing)
      for key, item in value.items()
    }
  return value


class Writer:
  def __init__(self, script: ModuleType) -> None:
    self.script = script
    self.lines: list[str] = []

  def call(self, name: str, *given: object) -> None:
    function: Callable[..., object] = getattr(self.script, name)
    line: dict[str, object] = {
      'fn': name,
      'args': self.encode(given),
    }
    # A copy keeps the constants of this script whole when a function changes them.
    args = copy.deepcopy(given)
    try:
      result = function(*args)
    except (TypeError, ValueError) as error:
      line['error'] = type(error).__name__
    else:
      line['result'] = self.encode(args[0] if name in MUTATING else result)
    self.lines.append(json.dumps(line, sort_keys=True))

  def encode(self, value: object) -> object:
    return encode(value, self.script.MISSING)

  def save(self, path: Path) -> None:
    path.write_text(''.join(f'{line}\n' for line in self.lines), encoding='utf-8')
    self.lines = []


def time_fixtures(writer: Writer) -> None:
  for moment in ISO_MS:
    writer.call('iso_ms', moment)
  for value in PARSE_ISO_MS:
    writer.call('parse_iso_ms', value)
  for current, stamp in LATER_STAMP:
    writer.call('later_stamp', current, stamp)


def json_fixtures(writer: Writer) -> None:
  for name, args in JSON_CALLS:
    writer.call(name, *args)


def main(argv: Sequence[str] | None = None) -> int:
  parser = argparse.ArgumentParser(description='Write the vitest fixtures.')
  parser.add_argument('out', type=Path, help='fixtures directory of sessionArchiveCli')
  options = parser.parse_args(argv)
  options.out.mkdir(parents=True, exist_ok=True)
  writer = Writer(load_script())
  time_fixtures(writer)
  writer.save(options.out / 'time.jsonl')
  json_fixtures(writer)
  writer.save(options.out / 'json.jsonl')
  return 0


if __name__ == '__main__':
  sys.exit(main())
