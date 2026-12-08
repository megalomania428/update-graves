# Independent checks that the golden runner really builds the inputs of a case.
#
# `probe` builds its own sample case and inspects the tree with `os.stat` and
# `os.readlink` instead of the runner's snapshot: a `build` that ignored a new key would
# otherwise produce the same wrong result twice and still look correct.
# The modules of this directory are scripts, not a package, so there is no __init__.py.

# cspell:ignore dirlink lstat readlink selftest ufeff ufeffno
# ruff: noqa: INP001
from __future__ import annotations

import importlib
import json
import os
import shutil
import stat
import subprocess  # ruff: ignore[suspicious-subprocess-import]  # nosec B404
import sys
import tempfile
import time
from collections.abc import Callable
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING

# MegaLinter runs pyright with no search path to the modules of this directory.
import inputs  # pyright: ignore[reportMissingImports]
from normalizations import (  # pyright: ignore[reportMissingImports]
  Normalizations,
  OutputError,
)

if TYPE_CHECKING:
  from inputs import Result  # pyright: ignore[reportMissingImports]

# The runner module is loaded by name: a static import of `run` finds the directory
# /run of the container root first.
golden_run = importlib.import_module('run')

Completed = subprocess.CompletedProcess[str]
Runner = Callable[..., Completed]
Check = Callable[[str, Completed, int, str], bool]
MARK = '{root}'
MODE_OWN = 0o444
TIMEOUT_SECONDS = 600
MODE_TOOL = 0o755
TIME_NS = 1_600_000_000_123_456_789
RECORD = 'data/index/archived-sessions.json'
SESSION = 'data/sessions/a.jsonl'
NAMED = 'data/projects/a/2026/12/01/a.jsonl'
ENTRY = (
  '{"type":"session","id":"cccccccc","timestamp":"2026-12-01T00:00:00.000Z"}\n'
  '{"type":"message","id":"aaaaaaaa","parentId":null}\n'
)
APPENDED = (
  '{"type":"session_info","id":"b0b0b0b0","parentId":"aaaaaaaa",'
  '"timestamp":"2026-12-01T00:00:00.000Z","name":"a title"}'
)
UUID = '12345678-1234-4234-8234-123456789abc'
INPUT_BACKUP = f'{RECORD}.migrated-20261201T120001Z'
# Text that a parse and a dump of JSON would change: BOM, spaces, key order, a broken
# JSONL line, CRLF and several slots. Only the slots may differ in the built file.
WEIRD = (
  '\ufeff{"b": "{root}/x",  "a":1}\r\n{broken {root}\n'
  '{"p":"{root}","q":"{root}/q"}  \n{root}{root}'
)
PLAIN_MARKED = '\ufeffno slot\r\n  {"b":1,"a":2}\n'
# The second of the backup stamp below, which the runner must see inside the window.
STARTED = 1_796_126_400 * 10**9
ENDED = 1_796_126_402 * 10**9
NS = 10**9
FILES = {
  'data/plain.txt': 'plain\n',
  'data/own.txt': 'own\n',
  'data/locked/inside.txt': 'inside\n',
  'data/linked/deep.txt': 'deep\n',
  RECORD: '{"sessions":[],"path":"{root}/kept"}\n',
  'data/untouched.json': '\ufeff{"b": "{root}/kept",  "a":1}\r\n{broken {root}\n',
  'data/marked.json': WEIRD,
  'data/marked-plain.json': PLAIN_MARKED,
  INPUT_BACKUP: 'old\n',
  'data/bin/tool': '#!/bin/sh\nexit 0\n',
  SESSION: ENTRY,
}
SAMPLE: dict[str, object] = {
  'args': ['--data-dir', 'data'],
  'dirs': ['data/locked'],
  'env': {},
  'files': FILES,
  'root_files': [RECORD, 'data/marked.json', 'data/marked-plain.json'],
  'modes': {
    'data/own.txt': '0444',
    'data/locked': '000',
    'data/bin/tool': '0755',
  },
  'mtime_ns': {
    'data/own.txt': TIME_NS,
  },
  'hardlinks': {
    'data/hard.txt': 'data/plain.txt',
  },
  'symlinks': {
    'data/soft.txt': 'plain.txt',
    'data/gone.txt': 'nowhere.txt',
    'data/abs.txt': '{root}/plain.txt',
    'data/dirlink': 'linked',
  },
  'named_sessions': {
    NAMED: SESSION,
  },
  'migrated_indexes': [RECORD],
  'needs_permissions': True,
}


def say(text: str) -> None:
  sys.stdout.write(f'{text}\n')


def built(case: dict[str, object]) -> Path:
  root = Path(tempfile.mkdtemp(prefix='archive-golden-inputs-'))
  try:
    inputs.build(root, case)
  except BaseException:
    inputs.remove_tree(root)
    raise
  return root


def check_modes(root: Path, failures: list[str]) -> None:
  own = (root / 'data/own.txt').lstat()
  if stat.S_IMODE(
    own.st_mode,
  ) != MODE_OWN or abs(own.st_mtime_ns - TIME_NS) > inputs.MTIME_TOLERANCE_NS:
    failures.append('modes or mtime_ns of an own file were not applied')
  if stat.S_IMODE((root / 'data/locked').lstat().st_mode) != 0:
    failures.append('a directory mode was not applied')
  if stat.S_IMODE((root / 'data/bin/tool').lstat().st_mode) != MODE_TOOL:
    failures.append('an executable mode was not applied')


def check_links(root: Path, failures: list[str]) -> None:
  first = (root / 'data/hard.txt').lstat()
  second = (root / 'data/plain.txt').lstat()
  if (first.st_dev, first.st_ino) != (second.st_dev, second.st_ino):
    failures.append('a hard link is a copy')
  soft = (root / 'data/soft.txt').lstat()
  if not stat.S_ISLNK(soft.st_mode) or os.readlink(root / 'data/soft.txt') != 'plain.txt':
    failures.append('a symlink is a copy or has another target')
  if os.readlink(root / 'data/gone.txt') != 'nowhere.txt':
    failures.append('a dangling symlink has another target')
  if os.readlink(root / 'data/abs.txt') != f'{root}/plain.txt':
    failures.append('a symlink target did not get the case root')


def check_files(root: Path, failures: list[str]) -> None:
  # Whole files in bytes: a parse and a dump of the text would change some of them.
  for name, wanted in (
    (RECORD, FILES[RECORD].replace(MARK, str(root))),
    ('data/marked.json', WEIRD.replace(MARK, str(root))),
    ('data/marked-plain.json', PLAIN_MARKED),
    ('data/untouched.json', FILES['data/untouched.json']),
  ):
    if (root / name).read_bytes() != wanted.encode('utf-8'):
      failures.append(f'{name} is not its input with only the slots replaced')
  with closing(inputs.entries(root)) as walked:
    for path, _ in walked:
      if path == root / 'data/locked/inside.txt':
        if path.read_bytes() != b'inside\n':
          failures.append('a hidden directory lost its file')
        break
    else:
      failures.append('a hidden directory was not walked')


def check_tree(root: Path, failures: list[str]) -> None:
  check_modes(root, failures)
  check_links(root, failures)
  check_files(root, failures)


def check_snapshot(root: Path, failures: list[str]) -> None:
  # The snapshot of the runner, against values written down by hand.
  now = time.time_ns()
  try:
    tree = golden_run.snapshot(root, now, now, Normalizations(root, SAMPLE))
  except OutputError as error:
    failures.append(f'the snapshot of the sample tree failed: {error}')
    return
  locked = tree.get('data/locked', {})
  if (locked.get('kind'), locked.get('mode')) != ('dir', '0000'):
    failures.append('the snapshot lost the kind or the mode of a hidden directory')
  inside = tree.get('data/locked/inside.txt', {})
  if inside.get('content') != {
    'text': 'inside\n',
  }:
    failures.append('the snapshot lost a file of a hidden directory')
  for name, other in (
    ('data/hard.txt', 'data/plain.txt'),
    ('data/plain.txt', 'data/hard.txt'),
  ):
    if tree.get(name, {}).get('links') != [other]:
      failures.append(f'the snapshot lost the hard link of {name}')
  for name, target in (
    ('data/soft.txt', 'plain.txt'),
    ('data/gone.txt', 'nowhere.txt'),
    ('data/abs.txt', '<root>/plain.txt'),
  ):
    entry = tree.get(name, {})
    if (entry.get('kind'), entry.get('target')) != ('link', target):
      failures.append(f'the snapshot has another target of the symlink {name}')
  link = tree.get('data/dirlink', {})
  if (link.get('kind'), link.get('target')) != ('link', 'linked'):
    failures.append('the snapshot has no link entry for a symlink to a directory')
  if any(name.startswith('data/dirlink/') for name in tree):
    failures.append('the snapshot followed a symlink to a directory')


def check_named(root: Path, failures: list[str]) -> None:
  norms = Normalizations(root, SAMPLE)
  if norms.sessions.get(NAMED) != ENTRY:
    failures.append('named_sessions did not read the input session')
  canon = norms.content(NAMED, f'{ENTRY}{APPENDED}\n')
  if '"<new-id:1>"' not in canon or 'b0b0b0b0' in canon:
    failures.append('a new session_info id was not replaced')
  if canon != f'{ENTRY}{APPENDED.replace("b0b0b0b0", "<new-id:1>")}\n':
    failures.append('the rest of the appended entry changed')
  if norms.content(NAMED, ENTRY) != ENTRY:
    failures.append('a session without an appended entry was rewritten')
  check_ids(norms, failures)
  for label, output in (
    (
      'a wrong parentId',
      f'{ENTRY}{APPENDED}\n'.replace('"parentId":"aaaaaaaa"', '"parentId":"zz"'),
    ),
    ('an invalid id', f'{ENTRY}{APPENDED}\n'.replace('b0b0b0b0', 'B0B0B0B0')),
    ('a repeated old id', f'{ENTRY}{APPENDED}\n'.replace('b0b0b0b0', 'aaaaaaaa')),
    ('a repeated header id', f'{ENTRY}{APPENDED}\n'.replace('b0b0b0b0', 'cccccccc')),
    ('an escaped id', f'{ENTRY}{APPENDED}\n'.replace('"b0b0b0b0"', '"b0b0b0b\\u0030"')),
  ):
    try:
      norms.content(NAMED, output)
    except OutputError:
      continue
    failures.append(f'{label} of a new session_info was accepted')


def check_ids(norms: Normalizations, failures: list[str]) -> None:
  # A UUIDv4 is the id of a converter entry; one new id twice is a difference.
  second = APPENDED.replace('"id":"b0b0b0b0"', '"id":"d1d1d1d1"').replace(
    '"parentId":"aaaaaaaa"',
    '"parentId":"b0b0b0b0"',
  )
  repeated = second.replace('d1d1d1d1', 'b0b0b0b0')
  first = APPENDED.replace('b0b0b0b0', '<new-id:1>')
  chained = second.replace('d1d1d1d1', '<new-id:2>').replace('b0b0b0b0', '<new-id:1>')
  accepted = (
    (
      'a UUIDv4 id',
      f'{ENTRY}{APPENDED.replace("b0b0b0b0", UUID)}\n',
      f'{ENTRY}{first}\n',
    ),
    (
      'two different ids',
      f'{ENTRY}{APPENDED}\n{second}\n',
      f'{ENTRY}{first}\n{chained}\n',
    ),
  )
  for label, output, wanted in accepted:
    try:
      canon = norms.content(NAMED, output)
    except OutputError as error:
      failures.append(f'{label} of a new session_info was refused: {error}')
      continue
    if canon != wanted:
      failures.append(f'{label} of a new session_info was not replaced as expected')
  try:
    norms.content(NAMED, f'{ENTRY}{APPENDED}\n{repeated}\n')
  except OutputError:
    return
  failures.append('a repeated new id of two session_info entries was accepted')


def stamp_of(ns: int) -> str:
  return datetime.fromtimestamp(ns // NS, UTC).strftime('%Y%m%dT%H%M%SZ')


def check_migrated(root: Path, failures: list[str]) -> None:
  norms = Normalizations(root, SAMPLE)
  fresh = f'{RECORD}.migrated-20261201T120000Z'
  tree: dict[str, Result] = {
    fresh: {
      'kind': 'file',
      'links': [f'{RECORD}.migrated-20261201T120000Z.other'],
    },
    f'{fresh}.other': {
      'kind': 'file',
    },
    INPUT_BACKUP: {
      'kind': 'file',
    },
    'data/other.json.migrated-20261201T120000Z': {
      'kind': 'file',
    },
  }
  try:
    result = norms.names(tree, STARTED, ENDED)
  except OutputError as error:
    failures.append(f'the names of fresh and input backups failed: {error}')
    return
  if INPUT_BACKUP not in result:
    failures.append('a backup that was in the input was renamed')
  canonical = f'{RECORD}.migrated-<utc>'
  if canonical not in result:
    failures.append('a fresh backup name was not canonicalized')
  if result.get(f'{canonical}.other') is None:
    failures.append('a suffixed fresh backup name was not canonicalized')
  check_window_edges(norms, failures)
  check_nested(norms, failures)
  check_bad_stamps(norms, failures)
  if 'data/other.json.migrated-20261201T120000Z' not in result:
    failures.append('a backup of an undeclared index was canonicalized')
  if result.get(canonical, {}).get('links') != [f'{canonical}.other']:
    failures.append('the links of a renamed backup were not renamed with it')


def check_window_edges(norms: Normalizations, failures: list[str]) -> None:
  for label, ns, accepted in (
    ('the last second of the window', ENDED, True),
    ('the second after the window', ENDED + NS, False),
    ('the second before the window', STARTED - NS, False),
  ):
    name = f'{RECORD}.migrated-{stamp_of(ns)}'
    try:
      kept = norms.names({
        name: {
          'kind': 'file',
        },
      }, STARTED, ENDED)
    except OutputError:
      kept = None
    if (kept is not None) != accepted:
      failures.append(f'a backup of {label} was {"refused" if accepted else "accepted"}')


def check_bad_stamps(norms: Normalizations, failures: list[str]) -> None:
  for bad in ('20260101T120000Z', '20261301T120000Z', 'wrong'):
    try:
      norms.names({
        f'{RECORD}.migrated-{bad}': {
          'kind': 'file',
        },
      }, STARTED, ENDED)
    except OutputError:
      continue
    failures.append(f'an invalid fresh backup stamp {bad!r} was accepted')


def check_nested(norms: Normalizations, failures: list[str]) -> None:
  nested = f'{RECORD}.migrated-old/notes.txt'
  try:
    if norms.names({
      nested: {
        'kind': 'file',
      },
    }, STARTED, ENDED) != {
      nested: {
        'kind': 'file',
      },
    }:
      failures.append('a file below a directory named like a backup was renamed')
  except OutputError as error:
    failures.append(f'a file below a directory named like a backup was refused: {error}')


def check_rejected(failures: list[str]) -> None:
  # A case that cannot be built is an error of the runner, not a silent skip.
  cases = (
    ('a time of a missing file', {
      'mtime_ns': {
        'data/missing.txt': TIME_NS,
      },
    }),
    ('a time equal to INPUT_NS', {
      'mtime_ns': {
        'data/own.txt': inputs.INPUT_NS,
      },
    }),
    ('a hard link of a symlink', {
      'hardlinks': {
        'data/hard.txt': 'data/soft.txt',
      },
    }),
    (
      'a file inside a symlink',
      {
        'symlinks': {
          'data/ln': 'locked',
        },
        'files': {
          **FILES,
          'data/ln/x': 'x\n',
        },
      },
    ),
    ('a file and a directory of one path', {
      'dirs': ['data/plain.txt'],
    }),
    ('an escaping path', {
      'files': {
        **FILES,
        '../escape.txt': 'x\n',
      },
    }),
    ('a symlink with an empty target', {
      'symlinks': {
        'data/empty': '',
      },
    }),
    ('a mode of a symlink', {
      'modes': {
        'data/soft.txt': '0444',
      },
    }),
  )
  for label, change in cases:
    root = Path(tempfile.mkdtemp(prefix='archive-golden-reject-'))
    try:
      inputs.build(root, {
        **SAMPLE,
        **change,
      })
    except (inputs.CaseError, OSError):
      continue
    else:
      failures.append(f'{label} was accepted')
    finally:
      inputs.remove_tree(root)


def skip(command: tuple[str, ...], runner: Runner, check: Check) -> bool:
  # A case that needs permissions is skipped from root and checked otherwise.
  root = Path(tempfile.mkdtemp(prefix='archive-golden-skip-'))
  try:
    cases = root / 'cases'
    (cases / 'perm').mkdir(parents=True)
    (root / 'deviations').mkdir()
    case = {
      'args': ['--reverse', '--data-dir', 'data'],
      'dirs': ['data'],
      'env': {},
      'files': {
        'data/plain.txt': 'plain\n',
      },
      'modes': {
        'data/plain.txt': '0000',
      },
      'needs_permissions': True,
    }
    (cases / 'perm' / 'case.json').write_text(json.dumps(case), encoding='utf-8')
    if os.geteuid() == 0:
      result = runner(cases, '--capture', '--', *command)
      skipped = check('skip from root', result, 0, 'SKIP perm')
      return skipped and not (cases / 'perm' / 'expected.json').exists()
    if not check(
      'permissions',
      runner(cases, '--capture', '--', *command),
      0,
      'captured perm',
    ):
      return False
    return check('permissions', runner(cases, '--', *command), 0, 'ok perm')
  finally:
    inputs.remove_tree(root)


def check_fake(root: Path, failures: list[str]) -> None:
  name = inputs.FAKE_PI_PATH
  # A limit shorter than the stall interrupts the call; a longer one lets it finish.
  patient = inputs.FAKE_PI_STALL_SECONDS + 30
  for variant, exit_code, stdout, limit in (
    ('success', 0, b'fake pi title\n', 1),
    ('failure', 7, b'fake pi title\n', 1),
    ('empty', 0, b'', 1),
    ('timeout', None, b'', 1),
    ('timeout', 0, b'fake pi title\n', patient),
  ):
    text, mode = inputs.fake_pi(variant)
    case_root = root / f'{variant}-{limit}'
    case_root.mkdir()
    inputs.build(case_root, {
      'files': {
        name: text,
      },
      'modes': {
        name: mode,
      },
    })
    try:
      result = subprocess.run(  # ruff: ignore[subprocess-without-shell-equals-true]
        [str(case_root / name)],
        input=b'probe\n', cwd=case_root, capture_output=True, timeout=limit,
        check=False,
      )  # nosec B603
    except subprocess.TimeoutExpired:
      if exit_code is not None:
        failures.append(f'fake pi {variant} timed out')
    except OSError as error:
      failures.append(f'fake pi {variant} could not run: {error}')
    else:
      if (result.returncode, result.stdout) != (exit_code, stdout):
        failures.append(f'fake pi {variant} gave the wrong outcome')
    marker = case_root / inputs.FAKE_PI_MARKER
    if not marker.is_file() or marker.read_bytes() != b'probe\n':
      failures.append(f'fake pi {variant} did not receive stdin')


def recorded_mtime(path: Path) -> object:
  try:
    return json.loads(path.read_text(encoding='utf-8'))['tree']['data/plain.txt']['mtime']
  except (OSError, ValueError, KeyError, TypeError):
    return None


def check_window(
  cases: Path,
  runner: Runner,
  check: Check,
  failures: list[str],
) -> bool:
  # A case whose own mtime overlaps the run is refused, not compared as `<now>`.
  case_dir = cases / 'window'
  case_dir.mkdir()
  case = {
    'args': ['--reverse', '--data-dir', 'data'],
    'dirs': ['data'],
    'env': {},
    'files': {
      'data/plain.txt': 'plain\n',
    },
    'mtime_ns': {
      'data/plain.txt': time.time_ns(),
    },
  }
  (case_dir / 'case.json').write_text(json.dumps(case), encoding='utf-8')
  python = (sys.executable, '-B', '-c', 'raise SystemExit(0)')
  window_passed = check(
    'window',
    runner(cases, '--capture', '--case', 'window', '--', *python),
    2,
    'overlaps the actual run window',
  )
  shutil.rmtree(case_dir)
  late_passed = check_late(cases, runner, check)
  # A fixed time in the past is a value of the case and must stay acceptable.
  past = cases / 'past'
  past.mkdir()
  (past / 'case.json').write_text(
    json.dumps({
      **case,
      'mtime_ns': {
        'data/plain.txt': TIME_NS,
      },
    }),
    encoding='utf-8',
  )
  past_passed = check(
    'past',
    runner(cases, '--capture', '--case', 'past', '--', *python),
    0,
    'captured past',
  )
  stamp = recorded_mtime(past / 'expected.json')
  if not isinstance(stamp, int) or isinstance(stamp, bool) or abs(
    stamp - TIME_NS,
  ) > inputs.MTIME_TOLERANCE_NS:
    failures.append(f'a time in the past was recorded as {stamp!r}, not its value')
  shutil.rmtree(past)
  return window_passed and late_passed and past_passed


def check_late(cases: Path, runner: Runner, check: Check) -> bool:
  # A time inside the run, later than its start by more than the margin, is refused.
  # The check runs once, as a capture would run the case twice and the second run
  # starts later, so it would refuse a time that the first run missed.
  case_dir = cases / 'late'
  case_dir.mkdir()
  wait = 3
  case = {
    'args': ['--reverse', '--data-dir', 'data'],
    'dirs': ['data'],
    'env': {},
    'files': {
      'data/plain.txt': 'plain\n',
    },
  }
  case_file = case_dir / 'case.json'
  case_file.write_text(json.dumps(case), encoding='utf-8')
  python = (sys.executable, '-B', '-c', f'import time; time.sleep({wait})')
  select = ('--case', 'late', '--', *python)
  passed = [
    check('late capture', runner(cases, '--capture', *select), 0, 'captured late'),
  ]
  # Past the start plus the margin of the runner, before the end plus the margin.
  windows = wait + 1
  margin_ns = windows * NS
  latest = time.time_ns() + margin_ns
  case['mtime_ns'] = {
    'data/plain.txt': latest,
  }
  case_file.write_text(json.dumps(case), encoding='utf-8')
  passed.append(
    check('late window', runner(cases, *select), 2, 'overlaps the actual run window'),
  )
  shutil.rmtree(case_dir)
  return all(passed)


def session_case(header: str, *, bom: bool) -> dict[str, object]:
  text = ENTRY.replace('cccccccc', header)
  return {
    'args': [],
    'dirs': ['data'],
    'env': {},
    'files': {
      'data/a.jsonl': f'\ufeff{text}' if bom else text,
    },
    'named_sessions': {
      'data/a.jsonl': 'data/a.jsonl',
    },
  }


def append_program(*ids: str) -> tuple[str, ...]:
  # Appends one session_info per id, a fresh random one for `random`.
  code = (
    'import json, secrets, sys\n'
    "parent = 'aaaaaaaa'\n"
    "with open('data/a.jsonl', 'a', encoding='utf-8') as file:\n"
    '  for item in sys.argv[1:]:\n'
    "    entry = secrets.token_hex(4) if item == 'random' else item\n"
    "    record = {'type': 'session_info', 'id': entry, 'parentId': parent,\n"
    "      'timestamp': '2026-12-01T00:00:00.000Z', 'name': 'a title'}\n"
    "    file.write(json.dumps(record, separators=(',', ':')) + '\\n')\n"
    '    parent = entry\n'
  )
  return sys.executable, '-B', '-c', code, *ids


def check_bom(cases: Path, runner: Runner, check: Check, header: str) -> list[bool]:
  # A BOM does not hide the header: its id is taken, and nothing is rewritten.
  case_dir = cases / 'session'
  (case_dir / 'case.json').write_text(
    json.dumps(session_case(header, bom=True)),
    encoding='utf-8',
  )
  select = ('--case', 'session', '--')
  repeat, nothing = append_program(header), append_program()
  label = f'header id {header} after a BOM'
  passed = [
    check(label, runner(cases, '--capture', *select, *repeat), 1, 'non-unique'),
    check(
      'BOM without a new entry',
      runner(cases, '--capture', *select, *nothing),
      0,
      'captured session',
    ),
    check(label, runner(cases, *select, *repeat), 1, 'non-unique'),
    check('BOM session kept', runner(cases, *select, *nothing), 0, 'ok session'),
  ]
  expected = case_dir / 'expected.json'
  if '\\ufeff' not in expected.read_text(encoding='utf-8'):
    say('FAIL session: the BOM was lost from expected.json')
    passed.append(False)
  expected.unlink()
  return passed


def check_session(cases: Path, runner: Runner, check: Check) -> bool:
  # The runner itself accepts a new session id and refuses a repeated one.
  case_dir = cases / 'session'
  case_dir.mkdir()
  select = ('--case', 'session', '--')
  expected = case_dir / 'expected.json'
  case_file = case_dir / 'case.json'
  case_file.write_text(json.dumps(session_case('cccccccc', bom=False)), encoding='utf-8')
  random = append_program('random')
  passed = [
    check('new id', runner(cases, '--capture', *select, *random), 0, 'captured session'),
    check('another new id', runner(cases, *select, *random), 0, 'ok session'),
  ]
  recorded = expected.read_text(encoding='utf-8') if expected.exists() else ''
  if '<new-id:1>' not in recorded:
    say('FAIL session: a new id was not recorded as a label')
    passed.append(False)
  same = append_program('b0b0b0b0', 'b0b0b0b0')
  passed.append(check('repeated new id', runner(cases, *select, *same), 1, 'non-unique'))
  expected.unlink(missing_ok=True)
  passed.append(
    check(
      'capture of a repeated id',
      runner(cases, '--capture', *select, *same),
      1,
      'non-unique',
    ),
  )
  if expected.exists():
    say('FAIL session: a repeated id was recorded in expected.json')
    passed.append(False)
  for header in ('cccccccc', UUID):
    passed.extend(check_bom(cases, runner, check, header))
  shutil.rmtree(case_dir)
  return all(passed)


def check_keys(cases: Path, runner: Runner, check: Check) -> bool:
  # A key that no code reads is a broken fixture, not a case without the key.
  case_dir = cases / 'typo'
  case_dir.mkdir()
  case = {
    'args': [],
    'dirs': ['data'],
    'env': {},
    'files': {},
    'mode': {},
  }
  (case_dir / 'case.json').write_text(json.dumps(case), encoding='utf-8')
  python = (sys.executable, '-B', '-c', 'raise SystemExit(0)')
  passed = check(
    'unknown key',
    runner(cases, '--capture', '--case', 'typo', '--', *python),
    2,
    "unknown keys ['mode']",
  )
  shutil.rmtree(case_dir)
  return passed


def write_settings_case(case_dir: Path, fields: dict[str, object]) -> None:
  case = {
    'args': [],
    'dirs': ['data'],
    'env': {},
    'files': {},
    **fields,
  }
  (case_dir / 'case.json').write_text(json.dumps(case), encoding='utf-8')


def settings_case(
  cases: Path,
  runner: Runner,
  check: Check,
  scenario: tuple[str, str, Callable[[Path], dict[str, object]], bool],
) -> bool:
  # The project of the case has settings on this machine, so the run stops with code 2,
  # unless the case names another project that only starts like it: then it goes on.
  label, project_name, inputs, stops = scenario
  case_dir = cases / 'settings'
  case_dir.mkdir()
  project = cases.parent / project_name
  settings = project / '.pi' / 'settings.json'
  settings.parent.mkdir(parents=True)
  settings.write_text('{}\n', encoding='utf-8')
  write_settings_case(case_dir, inputs(project))
  python = (sys.executable, '-B', '-c', 'raise SystemExit(0)')
  if stops:
    passed = check(
      label,
      runner(cases, '--case', 'settings', '--', *python),
      2,
      f'{settings} on this machine changes the session directory',
    )
  else:
    passed = check(
      label,
      runner(cases, '--capture', '--case', 'settings', '--', *python),
      0,
      'captured settings',
    )
  shutil.rmtree(case_dir)
  shutil.rmtree(project)
  return passed


FAILING_STAT = (
  'import errno, sys\n'
  'from pathlib import Path\n'
  'sys.path.insert(0, sys.argv[1])\n'
  'import run\n'
  'real = Path.stat\n'
  'def stat(self, *args, **kwargs):\n'
  "  if self.name == 'settings.json' and self.parent.name == '.pi':\n"
  "    raise OSError(errno.EIO, 'Input/output error', str(self))\n"
  '  return real(self, *args, **kwargs)\n'
  'Path.stat = stat\n'
  'sys.exit(run.main(sys.argv[2:]))\n'
)


def settings_error_case(
  cases: Path,
  check: Check,
  inputs: Callable[[Path], dict[str, object]],
) -> bool:
  # A stat of the settings file that fails with EIO, which is neither a missing file nor
  # one of access, stops the run with code 2 and the path, before any case: the stat is
  # replaced in a run of its own, as no user without root can make a file system fail.
  case_dir = cases / 'settings'
  case_dir.mkdir()
  project = cases.parent / 'project'
  settings = project / '.pi' / 'settings.json'
  write_settings_case(case_dir, inputs(project))
  python = (sys.executable, '-B', '-c', 'raise SystemExit(0)')
  runner_dir = Path(__file__).resolve().parent
  result = subprocess.run(  # ruff: ignore[subprocess-without-shell-equals-true]
    [
      sys.executable,
      '-B',
      '-c',
      FAILING_STAT,
      str(runner_dir),
      '--cases',
      str(cases),
      '--registry',
      str(cases.parent / 'deviations'),
      '--case',
      'settings',
      '--',
      *python,
    ],
    capture_output=True,
    text=True,
    timeout=TIMEOUT_SECONDS,
    check=False,
  )  # nosec B603
  passed = check(
    'a file system error other than a missing file in the check of pi settings',
    result,
    2,
    f'cannot check {settings} for case settings: [Errno 5] Input/output error',
  )
  shutil.rmtree(case_dir)
  return passed


def check_settings(cases: Path, runner: Runner, check: Check) -> bool:
  # pi settings in the cwd of a project of a case, here on this machine, stop the run
  # with code 2 before any case. A path comes out of its literal decoded: \u0020 and \/
  # of JSON, a doubled apostrophe of SQL, so only the value names the project.
  def jsonl(project: Path) -> dict[str, object]:
    header = {
      'type': 'session',
      'id': 'cccccccc',
      'cwd': str(project),
    }
    text = json.dumps(header, separators=(',', ':')).replace(' ', '\\u0020')
    return {
      'files': {
        SESSION: f'{text}\n',
      },
    }

  def json_in_text(project: Path, escaped: str) -> dict[str, object]:
    literal = json.dumps(str(project)).replace(' ', '\\u0020').replace('/', escaped)
    return {
      'files': {
        SESSION: f'note: cwd is {literal}, no JSON as a whole\n',
      },
    }

  def sql(project: Path) -> dict[str, object]:
    quoted = str(project).replace("'", "''")
    text = f"INSERT INTO t VALUES ('{quoted}', 1);\n"  # noqa: S608  # nosec B608
    return {
      'databases': {
        'opencode.db': text,
      },
    }

  def json_in_sql(project: Path) -> dict[str, object]:
    header = {
      'cwd': str(project),
    }
    value = json.dumps(header).replace("'", "''")
    text = f"INSERT INTO t VALUES ('{value}', 1);\n"  # noqa: S608  # nosec B608
    return {
      'databases': {
        'opencode.db': text,
      },
    }

  def longer_path(project: Path) -> dict[str, object]:
    return {
      'files': {
        SESSION: f'{{"type":"session","id":"cccccccc","cwd":"{project} fork"}}\n',
      },
    }

  scenarios = (
    ('pi settings in the cwd of a case', 'my project', jsonl, True),
    ('pi settings of a path in a SQL literal', "Bob's repo", sql, True),
    (
      'pi settings of a path in a JSON literal inside a text',
      'my project',
      lambda project: json_in_text(project, '/'),
      True,
    ),
    (
      'pi settings of a path with escaped slashes in a JSON literal',
      'project',
      lambda project: json_in_text(project, '\\/'),
      True,
    ),
    (
      'pi settings of a path in JSON inside a SQL literal',
      "Bob's repo",
      json_in_sql,
      True,
    ),
    ('pi settings of the start of a longer path', 'p', longer_path, False),
  )
  passed = [settings_case(cases, runner, check, scenario) for scenario in scenarios]
  passed.append(settings_error_case(cases, check, jsonl))
  return all(passed)


def backup_program(stamp: str | None) -> tuple[str, ...]:
  # A program that makes a backup of the index: now, or with a stamp of its own.
  code = (
    'import datetime, pathlib\n'
    f'stamp = {stamp!r} or datetime.datetime.now(datetime.UTC).strftime('
    "'%Y%m%dT%H%M%SZ')\n"
    f"pathlib.Path('{RECORD}.migrated-' + stamp).write_text('backup\\n')\n"
  )
  return sys.executable, '-B', '-c', code


def check_backup(cases: Path, runner: Runner, check: Check) -> bool:
  # A backup with a wrong stamp is a difference of the case, never recorded.
  case_dir = cases / 'backup'
  case_dir.mkdir()
  case = {
    'args': ['--reverse', '--data-dir', 'data'],
    'dirs': ['data'],
    'env': {},
    'files': {
      RECORD: '{"sessions":[]}\n',
    },
    'migrated_indexes': [RECORD],
  }
  (case_dir / 'case.json').write_text(json.dumps(case), encoding='utf-8')
  select = ('--case', 'backup', '--')
  good, bad = backup_program(None), backup_program('20260101T120000Z')
  expected = case_dir / 'expected.json'
  passed = [
    check('backup now', runner(cases, '--capture', *select, *good), 0, 'captured backup'),
    check('backup now again', runner(cases, *select, *good), 0, 'ok backup'),
    check('backup of a wrong date', runner(cases, *select, *bad), 1, 'invalid migrated'),
  ]
  expected.unlink(missing_ok=True)
  passed.append(
    check(
      'capture of a wrong date',
      runner(cases, '--capture', *select, *bad),
      1,
      'invalid migrated',
    ),
  )
  if expected.exists():
    sys.stdout.write('FAIL backup: a wrong date was recorded in expected.json\n')
    passed.append(False)
  shutil.rmtree(case_dir)
  return all(passed)


def probe(cases: Path, runner: Runner, check: Check) -> bool:
  # Prints the result of every independent check of the new inputs.
  failures: list[str] = []
  try:
    root = built(SAMPLE)
  except (inputs.CaseError, OSError) as error:
    say(f'FAIL inputs\n  the sample case could not be built: {error}')
    return False
  try:
    check_tree(root, failures)
    check_snapshot(root, failures)
    check_named(root, failures)
    check_migrated(root, failures)
    check_fake(root, failures)
  finally:
    inputs.remove_tree(root)
  if root.exists():
    failures.append('remove_tree left the case root behind')
  check_rejected(failures)
  runs = (
    check_window(cases, runner, check, failures),
    check_backup(cases, runner, check),
    check_session(cases, runner, check),
    check_keys(cases, runner, check),
    check_settings(cases, runner, check),
  )
  passed = not failures and all(runs)
  say(f'{"ok" if passed else "FAIL"} inputs')
  for line in failures:
    say(f'  {line}')
  return passed
