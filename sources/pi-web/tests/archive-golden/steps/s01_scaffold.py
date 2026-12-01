# Cases and fixtures of step 01.

# cspell:ignore ufffd xbfx
from __future__ import annotations

from typing import TYPE_CHECKING

from .common import DATA, NAMING, case

if TYPE_CHECKING:
  from .common import Writer

# Step 1: command lines a person types, and data dirs that are missing or empty,
# where the converter has nothing to do.
CASES = {
  'error-unknown-option': case('--bogus', *DATA),
  'error-positional': case('stray', *DATA),
  'error-missing-value': case('--data-dir'),
  'error-option-as-value': case('--data-dir', '--dry-run'),
  'error-limit-not-integer': case('--name-unnamed', '--name-limit', 'many', *DATA),
  'error-limit-fraction': case('--name-unnamed', '--name-limit', '1.5', *DATA),
  'error-timeout-not-number': case('--name-unnamed', '--name-timeout', 'soon', *DATA),
  'error-flag-value': case('--dry-run=yes', *DATA),
  'error-double-dash': case(*DATA, '--'),
  'error-modes-reverse-repair': case('--reverse', '--repair', *DATA),
  'error-modes-repair-opencode': case('--repair', '--opencode', 'opencode.db', *DATA),
  'error-fix-mtime-forward': case('--fix-mtime', *DATA),
  'error-fix-mtime-reverse': case('--reverse', '--fix-mtime', *DATA),
  'error-naming-reverse': case('--reverse', '--name-unnamed', *DATA),
  'error-naming-repair': case('--repair', '--name-unnamed', *DATA),
  'error-before-help': case('--name-limit', 'many', '-h'),
  'help-long': case('--help'),
  'help-short': case('-h', *DATA),
  'help-after-unknown': case('--bogus', '-h'),
  'forward-missing': case(*DATA),
  'forward-empty': case(*DATA, dirs=['data']),
  'forward-dry-run-empty': case('--dry-run', *DATA, dirs=['data']),
  'forward-naming-empty': case(*NAMING, *DATA, dirs=['data']),
  'reverse-missing': case('--reverse', *DATA),
  'reverse-empty': case('--reverse', *DATA, dirs=['data']),
  'reverse-dry-run-missing': case('--reverse', '--dry-run', *DATA),
  'repair-missing': case('--repair', *DATA),
  'repair-empty': case('--repair', *DATA, dirs=['data']),
  'repair-dry-run-empty': case('--repair', '--dry-run', *DATA, dirs=['data']),
  'repair-fix-mtime-empty': case('--repair', '--fix-mtime', *DATA, dirs=['data']),
  'data-dir-equals-empty': case('--data-dir=data', dirs=['data']),
  'env-data-dir-empty': case(dirs=['data'], env={
    'PI_WEB_DATA_DIR': '{root}/data',
  }),
  'env-data-dir-relative-missing': case(env={
    'PI_WEB_DATA_DIR': 'data',
  }),
  'default-data-dir-missing': case(),
  'default-data-dir-empty': case(dirs=['home/.pi-web']),
  'opencode-missing-database': case('--opencode', 'opencode.db', *DATA),
}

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


# File name in the fixtures directory -> function that fills it.
FIXTURES = {
  'time.jsonl': time_fixtures,
  'json.jsonl': json_fixtures,
}
