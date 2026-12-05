# Cases of step 034: --name-unnamed of the default mode with a fake pi, on the forms of
# the old archive that PI WEB and pi wrote, and Ctrl+C while pi runs. Inputs no producer
# writes are left to the vitest tests of the command.

from __future__ import annotations

import json

from inputs import FAKE_PI_MARKER, FAKE_PI_PATH, fake_pi

from .common import DATA
from .s031_forward import FIRST, INDEX, SECOND, Session, flat, forward_case, index, record
from .s032_forward_cases import DAY

# Longer than the fake pi stalls: only the signal ends its call.
PATIENT = ('--name-timeout', '30')


def line(entry: dict[str, object]) -> str:
  return json.dumps(entry, separators=(',', ':')) + '\n'


def header(session: Session) -> str:
  # The first line of the text of a session: its header.
  return session.text.split('\n', 1)[0] + '\n'


def answer(session: Session, parent: str = 'a1b2c3d4') -> str:
  # pi writes a session file once the first answer has come.
  return line({
    'type': 'message',
    'id': 'b2c3d4e5',
    'parentId': parent,
    'timestamp': session.stamp,
    'message': {
      'role': 'assistant',
      'content': [{
        'type': 'text',
        'text': 'Hi',
      }],
      'timestamp': session.moment_ms,
    },
  })


def named(session: Session, name: str = 'Old') -> str:
  # A session pi named with /name after its first answer.
  info = {
    'type': 'session_info',
    'id': 'c3d4e5f6',
    'parentId': 'b2c3d4e5',
    'timestamp': session.stamp,
    'name': name,
  }
  return session.text + answer(session) + line(info)


def answered(session: Session) -> str:
  return session.text + answer(session)


def image_only(session: Session) -> str:
  # The first and only prompt is a pasted image: no user text to name the session by.
  user = {
    'type': 'message',
    'id': 'a1b2c3d4',
    'parentId': None,
    'timestamp': session.stamp,
    'message': {
      'role': 'user',
      'content': [{
        'type': 'image',
        'data': 'aGk=',
        'mimeType': 'image/png',
      }],
      'timestamp': session.moment_ms,
    },
  }
  return header(session) + line(user) + answer(session)


def bash_first(session: Session) -> str:
  # !ls of pi before the first prompt: the user text is that of the prompt.
  command = {
    'type': 'message',
    'id': 'd4e5f6a7',
    'parentId': None,
    'timestamp': session.stamp,
    'message': {
      'role': 'bashExecution',
      'command': 'ls',
      'output': 'README.md\n',
      'exitCode': 0,
      'cancelled': False,
      'truncated': False,
      'timestamp': session.moment_ms,
    },
  }
  user = {
    'type': 'message',
    'id': 'a1b2c3d4',
    'parentId': 'd4e5f6a7',
    'timestamp': session.stamp,
    'message': {
      'role': 'user',
      'content': [{
        'type': 'text',
        'text': 'Second',
      }],
      'timestamp': session.moment_ms,
    },
  }
  return header(session) + line(command) + line(user) + answer(session)


def written(
  session: Session,
  count: int = 2,
  first: str = 'Hello',
  **extra: str,
) -> dict[str, object]:
  # The record PI WEB writes for a file of pi: the counts of session-manager of pi, which
  # counts every message entry, and the text of the first user message with text, or
  # "(no messages)" when there is none. The times of all forms here are the header time.
  return {**record(session), 'messageCount': count, 'firstMessage': first, **extra}


def target(session: Session) -> str:
  return f'{DAY}/{session.name}'


def naming_case(
  files: dict[str, str],
  *extra: str,
  pi: str | None = 'success',
  names: dict[str, str] | None = None,
) -> dict[str, object]:
  # The default mode with --name-unnamed and the fake pi of the runner, unless `pi` is
  # None: then the path it names holds nothing.
  value = forward_case(files, migrated=INDEX in files)
  value['args'] = [*DATA, '--name-unnamed', '--pi', f'{{root}}/{FAKE_PI_PATH}', *extra]
  if pi is not None:
    text, mode = fake_pi(pi)
    value['files'] = {**files, FAKE_PI_PATH: text}
    value['modes'] = {FAKE_PI_PATH: mode}
  if names:
    value['named_sessions'] = names
  return value


def interrupted_case(files: dict[str, str]) -> dict[str, object]:
  # SIGINT to the process group once the fake pi has read its prompt.
  value = naming_case(files, *PATIENT, pi='timeout')
  value['interrupt'] = FAKE_PI_MARKER
  return value


def record_case(
  text: str,
  *extra: str,
  pi: str | None = 'success',
  names: bool = False,
  count: int = 2,
  first: str = 'Hello',
) -> dict[str, object]:
  # One record of the old index and its file, named FIRST in the tree when `names`.
  files = {INDEX: index(written(FIRST, count, first)), flat(FIRST): text}
  sessions = {target(FIRST): flat(FIRST)} if names else None
  return naming_case(files, *extra, pi=pi, names=sessions)


READ_ONLY = record_case(answered(FIRST))
READ_ONLY['modes'] = {FAKE_PI_PATH: fake_pi('success')[1], flat(FIRST): '0444'}
READ_ONLY['needs_permissions'] = True

CASES = {
  'naming-record-named': naming_case({
    INDEX: index(written(FIRST, name='Old')),
    flat(FIRST): named(FIRST),
  }),
  'naming-dry-run': record_case(answered(FIRST), '--dry-run'),
  'naming-name-in-file': record_case(named(FIRST)),
  'naming-no-user-text': record_case(image_only(FIRST), first='(no messages)'),
  'naming-bash-first': record_case(
    bash_first(FIRST),
    names=True,
    count=3,
    first='Second',
  ),
  'naming-empty-answer': record_case(answered(FIRST), pi='empty'),
  'naming-pi-fails': record_case(answered(FIRST), pi='failure'),
  'naming-pi-missing': record_case(answered(FIRST), pi=None),
  'naming-pi-timeout': record_case(answered(FIRST), '--name-timeout', '1', pi='timeout'),
  'naming-limit-zero': record_case(answered(FIRST), '--name-limit', '0'),
  'naming-limit-one': naming_case(
    {
      INDEX: index(written(FIRST), written(SECOND)),
      flat(FIRST): answered(FIRST),
      flat(SECOND): answered(SECOND),
    },
    '--name-limit',
    '1',
    names={target(FIRST): flat(FIRST)},
  ),
  'naming-success': record_case(answered(FIRST), names=True),
  'naming-read-only': READ_ONLY,
  'naming-orphan-named': naming_case({
    flat(FIRST): named(FIRST),
  }),
  'naming-orphan': naming_case(
    {flat(FIRST): answered(FIRST)},
    names={target(FIRST): flat(FIRST)},
  ),
  'naming-interrupt-record': interrupted_case({
    INDEX: index(written(FIRST)),
    flat(FIRST): answered(FIRST),
  }),
  'naming-interrupt-two-records': interrupted_case({
    INDEX: index(written(FIRST), written(SECOND)),
    flat(FIRST): answered(FIRST),
    flat(SECOND): answered(SECOND),
  }),
  'naming-interrupt-orphans': interrupted_case({
    flat(FIRST): answered(FIRST),
    flat(SECOND): answered(SECOND),
  }),
}

FIXTURES: dict[str, object] = {}
