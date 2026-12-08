#!/usr/bin/env python3
# Golden test of pi-web-archive: runs a command on every case of cases/ and compares
# its exit code, final counters and file tree with expected.json, which --capture
# wrote from convert-session-archive.py until the command replaced it.

# cspell:ignore nosec mkdtemp rglob lstat readlink IMODE ISDIR ISLNK ISREG
from __future__ import annotations

import argparse
import base64
import errno
import json
import operator
import os
import re
import signal
import stat
import subprocess  # ruff: ignore[suspicious-subprocess-import]  # nosec B404
import sys
import tempfile
import time
from contextlib import closing, suppress
from pathlib import Path
from typing import TYPE_CHECKING

# MegaLinter runs pyright with no search path to the modules of this directory.
from databases import (  # pyright: ignore[reportMissingImports]
  DATABASE_MARK,
  Databases,
)
from history import History  # pyright: ignore[reportMissingImports]
from inputs import (  # pyright: ignore[reportMissingImports]
  HISTORY_NS,
  INPUT_NS,
  MTIME_TOLERANCE_NS,
  NOW_WINDOW_NS,
  ROOT_SLOT,
  CaseError,
  Result,
  accessible,
  build,
  entries,
  needs_permissions,
  path_map,
  relative_path,
  remove_tree,
  time_of,
)
from normalizations import (  # pyright: ignore[reportMissingImports]
  Normalizations,
  OutputError,
)

if TYPE_CHECKING:
  from collections.abc import Iterator, Sequence

HERE = Path(__file__).resolve().parent
CASE_NAME = 'case.json'
EXPECTED_NAME = 'expected.json'
TIMEOUT_SECONDS = 300
MARKER_POLL_SECONDS = 0.01
UMASK = 0o022
ROOT_MARK = '<root>'
# Strings and numbers of JSON text: the layout of a file is its text with every number
# turned into 0, while the parsed value holds each number by its exact decimal value.
JSON_TOKEN = re.compile(r'"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?')
NOTHING_TO_DO = 'nothing to do'
DEVIATION_KEYS = frozenset(('exit', 'counts', 'tree'))
# Every key of case.json that the runner or inputs.py reads; a typo must not be skipped.
CASE_KEYS = frozenset((
  'args',
  'databases',
  'dirs',
  'env',
  'files',
  'hardlinks',
  'history',
  'interrupt',
  'migrated_indexes',
  'modes',
  'mtime_ns',
  'named_sessions',
  'needs_permissions',
  'root_files',
  'symlinks',
))
ENTRY_KEYS = frozenset(('case', 'summary', 'user_answer', 'expected'))
PASSED = 0
FAILED = 1
BROKEN = 2
# A literal in quotes with the escapes of its language: '' of SQL in single quotes, the
# escapes of JSON in double quotes. The path is the decoded value, not the raw text.
QUOTED = re.compile(r'\'((?:[^\']|\'\')*)\'|"((?:[^"\\\n]|\\.)*)"')
QUOTES = re.compile(r'[\'"]')
ABSOLUTE_PATH = re.compile(r'(?<![^\s"\'=,:;(\[{])/[^\s"\'\\<>,;)\]}]*')
SETTINGS_PATH = Path('.pi', 'settings.json')


def say(text: str) -> None:
  sys.stdout.write(f'{text}\n')


def load_json(path: Path) -> object:
  try:
    return json.loads(path.read_text(encoding='utf-8'))
  except (OSError, ValueError) as error:
    message = f'cannot read {path}: {error}'
    raise CaseError(message) from error


def string_list(value: object, what: str) -> list[str]:
  if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
    message = f'{what} is not a list of strings'
    raise CaseError(message)
  return [str(item) for item in value]


def string_map(value: object, what: str) -> dict[str, str]:
  if not isinstance(value, dict) or not all(
    isinstance(key, str) and isinstance(item, str) for key, item in value.items()
  ):
    message = f'{what} is not an object of strings'
    raise CaseError(message)
  return {
    str(key): str(item)
    for key, item in value.items()
  }


def counts_of(stdout: str) -> dict[str, int] | None:
  # The last line of a run is its report: the counters or "nothing to do".
  lines = stdout.splitlines()
  last = lines[-1] if lines else ''
  if last == NOTHING_TO_DO:
    return {}
  counts: dict[str, int] = {}
  for item in last.split(', '):
    key, separator, value = item.rpartition(': ')
    if not separator or not key or not (value.isascii() and value.isdigit()):
      return None
    counts[key] = int(value)
  return counts


def mtime_of(ns: int, started: int, ended: int) -> int | str:
  if abs(ns - INPUT_NS) <= MTIME_TOLERANCE_NS:
    return '<input>'
  if abs(ns - HISTORY_NS) <= MTIME_TOLERANCE_NS:
    return '<history>'
  if started - NOW_WINDOW_NS <= ns <= ended + NOW_WINDOW_NS:
    return '<now>'
  return ns


def content_of(
  path: Path,
  root: Path,
  mode: int,
  norms: Normalizations,
) -> dict[str, object]:
  with accessible(path, mode, stat.S_IRUSR):
    raw = path.read_bytes()
  try:
    text = raw.decode('utf-8')
  except UnicodeDecodeError:
    return {
      'base64': base64.b64encode(raw).decode('ascii'),
    }
  text = norms.content(path.relative_to(root).as_posix(), text)
  text = text.replace(str(root), ROOT_MARK)
  try:
    if path.suffix == '.json':
      return {
        'json': parse(text),
        'layout': layout_of(text),
      }
    if path.suffix == '.jsonl':
      # splitlines() would also cut at U+2028 and others JSON keeps raw in strings;
      # the layout keeps the blank lines.
      lines = [parse(line) for line in text.split('\n') if line.strip()]
      return {
        'jsonl': lines,
        'layout': layout_of(text),
      }
  except ValueError:
    pass
  return {
    'text': text,
  }


def parse(text: str) -> object:
  # NaN and Infinity stay names: the layout tells them from strings with these names.
  # An object is a list of its pairs, so a repeated key keeps every value.
  return json.loads(
    text,
    parse_int=number,
    parse_float=number,
    parse_constant=str,
    object_pairs_hook=pairs_of,
  )


def pairs_of(pairs: list[tuple[str, object]]) -> list[list[object]]:
  return [[key, value] for key, value in pairs]


def number(text: str) -> str:
  # Digits without zeros at the ends and the exponent, with no float or decimal context
  # that would round: 5e-05 and 0.00005, 1e400 and 1 with 400 zeros are equal.
  sign = '-' if text.startswith('-') else ''
  mantissa, _, power = text.removeprefix('-').lower().partition('e')
  whole, _, fraction = mantissa.partition('.')
  digits = (whole + fraction).lstrip('0')
  significant = digits.rstrip('0')
  if not significant:
    return '0'
  exponent = int(power or '0') - len(fraction) + len(digits) - len(significant)
  return f'{sign}{significant}e{exponent}'


def layout_of(text: str) -> str:
  # Whitespace, key order, escapes and the final newline count, numbers count by value.
  return JSON_TOKEN.sub(lambda token: token[0] if token[0][0] == '"' else '0', text)


def snapshot(
  root: Path,
  started: int,
  ended: int,
  norms: Normalizations,
  databases: frozenset[str] = frozenset(),
) -> dict[str, Result]:
  tree: dict[str, Result] = {}
  inodes: dict[tuple[int, int], list[str]] = {}
  with closing(entries(root)) as walked:
    for path, info in walked:
      name = path.relative_to(root).as_posix()
      entry: Result = {
        'mode': f'{stat.S_IMODE(info.st_mode):04o}',
      }
      if stat.S_ISREG(info.st_mode) and info.st_nlink > 1:
        inodes.setdefault((info.st_dev, info.st_ino), []).append(name)
      if stat.S_ISLNK(info.st_mode):
        entry['kind'] = 'link'
        entry['target'] = os.readlink(path).replace(str(root), ROOT_MARK)
      elif stat.S_ISDIR(info.st_mode):
        entry['kind'] = 'dir'
      elif stat.S_ISREG(info.st_mode):
        entry['kind'] = 'file'
        entry['mtime'] = mtime_of(info.st_mtime_ns, started, ended)
        if name in databases:
          # The bytes depend on the SQLite version; Databases.check proves them kept.
          entry['content'] = {
            'database': DATABASE_MARK,
          }
        else:
          entry['content'] = content_of(path, root, stat.S_IMODE(info.st_mode), norms)
      else:
        entry['kind'] = 'other'
      tree[name] = entry
  # Hard links of a file inside the tree; a copy with the same bytes and times has none.
  for group in inodes.values():
    for linked in group:
      tree[linked]['links'] = sorted(other for other in group if other != linked)
  return norms.names(tree, started, ended)


def read_case(case_dir: Path) -> Result:
  case = load_json(case_dir / CASE_NAME)
  if not isinstance(case, dict):
    message = f'{case_dir / CASE_NAME} is not an object'
    raise CaseError(message)
  unknown = sorted(case.keys() - CASE_KEYS)
  if unknown:
    message = f'{case_dir / CASE_NAME} has unknown keys {unknown}'
    raise CaseError(message)
  return case


def marker_size(path: Path) -> int:
  try:
    return path.stat().st_size
  except OSError:
    return 0


def interrupted_run(
  command: list[str],
  root: Path,
  env: dict[str, str],
  marker: Path,
) -> int:
  # Ctrl+C of a terminal: SIGINT to the process group of the call, which also reaches
  # a pi it runs, once the call has made the marker, such as fake-pi.stdin.
  if (root / marker).exists():
    message = f'the interrupt marker {marker} exists before the call'
    raise CaseError(message)
  deadline = time.monotonic() + TIMEOUT_SECONDS
  # A runner started in the background of a non-interactive shell has SIGINT ignored,
  # which the call would inherit through exec; a handler is reset to the default there.
  inherited = signal.signal(signal.SIGINT, signal.default_int_handler)
  try:
    process = subprocess.Popen(  # ruff: ignore[subprocess-without-shell-equals-true]
      command,
      cwd=root,
      env=env,
      stdout=subprocess.DEVNULL,
      stderr=subprocess.DEVNULL,
      start_new_session=True,
    )  # nosec B603
  finally:
    signal.signal(signal.SIGINT, inherited)
  try:
    previous = -1
    while True:
      # A marker written in several operations, as `cat > fake-pi.stdin` does, is
      # made by the first one, so it is ready when it has not changed for a poll.
      size = marker_size(root / marker)
      if size > 0 and size == previous:
        break
      if process.poll() is not None:
        message = f'the call ended before it made the interrupt marker {marker}'
        if size > 0:
          message = f'the call ended before the interrupt, after making {marker}'
        raise CaseError(message)
      if time.monotonic() > deadline:
        raise subprocess.TimeoutExpired(command, TIMEOUT_SECONDS)
      previous = size
      time.sleep(MARKER_POLL_SECONDS)
    if process.poll() is not None:
      message = f'the call ended before the interrupt, after making {marker}'
      raise CaseError(message)
    os.killpg(process.pid, signal.SIGINT)
    return process.wait(timeout=max(deadline - time.monotonic(), 0))
  finally:
    # What the group still runs, also after a failure, must not change the tree.
    with suppress(ProcessLookupError):
      os.killpg(process.pid, signal.SIGKILL)
    process.wait()


def call(
  command: list[str],
  root: Path,
  env: dict[str, str],
  marker: object,
) -> tuple[int, dict[str, int] | None]:
  # The exit code and the final counters of the compared call. The script stops on
  # Ctrl+C with a trace instead of its report, so the counters of an interrupted call
  # are not compared.
  if marker is not None:
    return interrupted_run(command, root, env, relative_path(marker)), None
  result = subprocess.run(  # ruff: ignore[subprocess-without-shell-equals-true]
    command,
    cwd=root,
    env=env,
    capture_output=True,
    timeout=TIMEOUT_SECONDS,
    check=False,
  )  # nosec B603
  return result.returncode, counts_of(result.stdout.decode('utf-8', 'replace'))


def run_case(case_dir: Path, case: Result, program: Sequence[str]) -> Result:
  root = Path(tempfile.mkdtemp(prefix='archive-golden-'))
  try:
    build(root, case)
    databases = Databases(root, case)
    history = History(root, case, databases, program)
    env = {
      'PATH': os.environ.get('PATH', os.defpath),
      'HOME': str(root / 'home'),
      'LANG': 'C.UTF-8',
    }
    for key, value in string_map(case.get('env', {}), 'env').items():
      env[key] = value.replace(ROOT_SLOT, str(root))
    args = string_list(case.get('args'), 'args')
    args = [arg.replace(ROOT_SLOT, str(root)) for arg in args]
    history.replay(env)
    # After the history: what it made is an input of the compared call.
    norms = Normalizations(root, case)
    before = databases.state()
    started = time.time_ns()
    try:
      exit_code, counts = call([*program, *args], root, env, case.get('interrupt'))
    except (OSError, subprocess.TimeoutExpired) as error:
      message = f'cannot run {case_dir.name}: {error}'
      raise CaseError(message) from error
    ended = time.time_ns()
    databases.check(before, 'the command')
    for name, fixed in path_map(case, 'mtime_ns').items():
      ns = time_of(fixed)
      if started - NOW_WINDOW_NS - MTIME_TOLERANCE_NS <= ns <= (
        ended + NOW_WINDOW_NS + MTIME_TOLERANCE_NS
      ):
        message = f'mtime_ns[{name}] overlaps the actual run window'
        raise CaseError(message)
    return {
      'exit': exit_code,
      'counts': counts,
      'tree': snapshot(root, started, ended, norms, databases.names),
    }
  finally:
    remove_tree(root)


def same_mtime(first: object, second: object) -> bool:
  if isinstance(first, int) and isinstance(second, int):
    return abs(first - second) <= MTIME_TOLERANCE_NS
  return first == second


def tree_of(result: Result) -> dict[str, Result]:
  tree = result.get('tree')
  if not isinstance(tree, dict):
    message = 'the result has no tree'
    raise CaseError(message)
  return tree


def differences(expected: Result, actual: Result) -> list[str]:
  found = [
    f'{key}: expected {expected.get(key)!r}, got {actual.get(key)!r}'
    for key in ('exit', 'counts') if expected.get(key) != actual.get(key)
  ]
  wanted, got = tree_of(expected), tree_of(actual)
  for path in sorted(wanted.keys() | got.keys()):
    if path not in got:
      found.append(f'{path}: missing')
      continue
    if path not in wanted:
      found.append(f'{path}: unexpected')
      continue
    for field in sorted(wanted[path].keys() | got[path].keys()):
      first, second = wanted[path].get(field), got[path].get(field)
      if not (same_mtime if field == 'mtime' else operator.eq)(first, second):
        found.append(f'{path}: {field} expected {first!r}, got {second!r}')
  return found


def load_deviations(directory: Path, cases: dict[str, Path]) -> dict[str, Result]:
  # Agreed differences from Python, a file of the directory per step: per case, the
  # expected values that replace the captured ones; a tree entry of null means the path
  # must not exist. user_answer quotes the answer that agreed a Python bug; differences
  # of the environment have none.
  deviations: dict[str, Result] = {}
  for path in sorted(directory.glob('*.json')):
    read_deviations(path, cases, deviations)
  return deviations


def read_deviations(
  path: Path,
  cases: dict[str, Path],
  deviations: dict[str, Result],
) -> None:
  entries = load_json(path)
  if not isinstance(entries, list):
    message = f'{path} is not a list'
    raise CaseError(message)
  for entry in entries:
    if not isinstance(entry, dict) or not isinstance(entry.get('summary'), str):
      message = f'{path}: every deviation needs a summary'
      raise CaseError(message)
    if not isinstance(entry.get('user_answer', ''), str):
      message = f'{path}: user_answer is not a string'
      raise CaseError(message)
    if entry.keys() - ENTRY_KEYS:
      message = f'{path}: a deviation has keys beyond {sorted(ENTRY_KEYS)}'
      raise CaseError(message)
    name, expected = entry.get('case'), entry.get('expected')
    if not isinstance(name, str) or name not in cases or not isinstance(expected, dict):
      message = f'{path}: {name!r} is no known case with an expected object'
      raise CaseError(message)
    if expected.keys() - DEVIATION_KEYS:
      message = f'{path}: {name!r} expects more than {sorted(DEVIATION_KEYS)}'
      raise CaseError(message)
    if name in deviations:
      message = f'{path}: {name!r} has more than one deviation'
      raise CaseError(message)
    deviations[name] = expected


def with_deviation(expected: Result, deviation: Result) -> Result:
  merged = dict(expected)
  tree = dict(tree_of(expected))
  for key, value in deviation.items():
    if key != 'tree':
      merged[key] = value
      continue
    for path, entry in string_keys(value).items():
      if entry is None:
        tree.pop(path, None)
      elif isinstance(entry, dict):
        tree[path] = entry
      else:
        message = f'the deviation of {path} is neither null nor an object'
        raise CaseError(message)
  merged['tree'] = tree
  return merged


def string_keys(value: object) -> dict[str, object]:
  if not isinstance(value, dict):
    message = 'a deviation tree is not an object'
    raise CaseError(message)
  return {
    str(key): item
    for key, item in value.items()
  }


def write_json(path: Path, value: object) -> None:
  # ASCII escapes keep the lone surrogates JSON text of a session may hold.
  text = json.dumps(value, indent=2, sort_keys=True)
  path.write_text(f'{text}\n', encoding='utf-8')


def check_case(
  case_dir: Path,
  case: Result,
  program: Sequence[str],
  deviation: Result | None,
) -> bool:
  expected_path = case_dir / EXPECTED_NAME
  expected = load_json(expected_path)
  if not isinstance(expected, dict):
    message = f'{expected_path} is not an object'
    raise CaseError(message)
  if deviation is not None:
    expected = with_deviation(expected, deviation)
  found = differences(expected, run_case(case_dir, case, program))
  say(f'{"FAIL" if found else "ok"} {case_dir.name}')
  for line in found:
    say(f'  {line}')
  return not found


def capture_case(case_dir: Path, case: Result, program: Sequence[str]) -> bool:
  # Two runs must agree, else the case depends on something the runner does not fix.
  first = run_case(case_dir, case, program)
  found = differences(first, run_case(case_dir, case, program))
  if found:
    say(f'FAIL {case_dir.name}: two runs differ')
    for line in found:
      say(f'  {line}')
    return False
  write_json(case_dir / EXPECTED_NAME, first)
  say(f'captured {case_dir.name}')
  return True


def parse_args(argv: Sequence[str] | None) -> argparse.Namespace:
  parser = argparse.ArgumentParser(description='Golden test of pi-web-archive.')
  parser.add_argument(
    '--capture',
    action='store_true',
    help='write the missing expected.json files, the others are checked',
  )
  parser.add_argument('--deviations', action='store_true', help='apply the registry')
  parser.add_argument('--case', action='append', default=[], help='run only this case')
  parser.add_argument('--cases', type=Path, default=HERE / 'cases', help='case directory')
  parser.add_argument(
    '--registry',
    type=Path,
    default=HERE / 'deviations',
    help='directory of the registry of deviations',
  )
  parser.add_argument('program', nargs='+', help='command to test, with absolute paths')
  return parser.parse_args(argv)


def strings_of(value: object) -> Iterator[str]:
  # Every key and string value at any depth: a path may sit anywhere in the inputs.
  if isinstance(value, str):
    yield value
  elif isinstance(value, dict):
    for key, item in value.items():
      yield str(key)
      yield from strings_of(item)
  elif isinstance(value, list):
    for item in value:
      yield from strings_of(item)


# A path too long for the kernel, or with a NUL, names no file: a text of a case that
# starts with a slash need not be a path.
ABSENT_CODES = frozenset({
  errno.ENAMETOOLONG,
  errno.ENOENT,
  errno.ENOTDIR,
  errno.ELOOP,
  errno.EACCES,
  errno.EPERM,
})


def has_file(path: Path) -> bool:
  # No file, or none this user can reach, is no file the command could read either; any
  # other error of the file system leaves the answer unknown and goes to the caller.
  try:
    path.stat()
  except ValueError:
    return False
  except OSError as error:
    if error.errno in ABSENT_CODES:
      return False
    raise
  return True


def texts_of(text: str) -> Iterator[str]:
  # The text and every string a JSON value in it or in a line of it holds, decoded, so
  # that escapes such as \/ and \u0020 of JSONL in the inputs give the path itself.
  yield text
  for chunk in dict.fromkeys((text, *text.splitlines())):
    try:
      value = json.loads(chunk)
    except ValueError:
      continue
    for inner in strings_of(value):
      if inner != chunk:
        yield from texts_of(inner)


def quoted_values(text: str) -> Iterator[str]:
  # A literal may start at any quote, also inside another literal: JSON in SQL text.
  for quote in QUOTES.finditer(text):
    found = QUOTED.match(text, quote.start())
    if found is None:
      continue
    sql, raw = found.groups()
    if sql is not None:
      yield sql.replace("''", "'")
      continue
    try:
      yield json.loads(f'"{raw}"')
    except ValueError:
      yield raw


def continues(path: str, longer: str) -> bool:
  # The longer path goes on after the path with a white space: "/work/p fork".
  return longer.startswith(path) and longer[len(path):len(path) + 1].isspace()


def paths_in(text: str) -> Iterator[str]:
  # A whole value that is a path, then the paths the decoded literals of the text hold
  # at any depth, then the bare ones, but not the beginning of a longer path found.
  found = [text] if text.startswith('/') else []
  for value in quoted_values(text):
    for part in texts_of(value):
      if '\0' not in part:
        found.extend(paths_in(part))
  yield from found
  for bare in ABSOLUTE_PATH.findall(text):
    if not any(continues(bare, longer) for longer in found):
      yield bare


def check_settings(name: str, case: Result) -> None:
  # pi reads .pi/settings.json in the cwd of a project, and its sessionDir moves the
  # session directory of the case, so such a file of this machine would fail a right
  # case. Every absolute path of the inputs counts, also inside JSON, JSONL and SQL.
  texts = (part for text in strings_of(case) for part in texts_of(text))
  for text in texts:
    for found in paths_in(text):
      settings = Path(found) / SETTINGS_PATH
      try:
        present = has_file(settings)
      except OSError as error:
        message = (
          f'cannot check {settings} for case {name}: {error}; '
          f'pi-web-archive would read it for the project {found}'
        )
        raise CaseError(message) from error
      if present:
        message = (
          f'{settings} on this machine changes the session directory of case {name}: '
          f'pi-web-archive reads it for the project {found}; move it away to run the case'
        )
        raise CaseError(message)


def case_dirs(options: argparse.Namespace) -> dict[str, Path]:
  found = options.cases.glob(f'*/{CASE_NAME}')
  cases = {
    path.parent.name: path.parent
    for path in found
  }
  unknown = [name for name in options.case if name not in cases]
  if not cases or unknown:
    message = f'no cases to run in {options.cases}, unknown: {unknown}'
    raise CaseError(message)
  return cases


def run_cases(options: argparse.Namespace) -> list[bool | None]:
  cases = case_dirs(options)
  selected = sorted(options.case) if options.case else sorted(cases)
  deviations = load_deviations(options.registry, cases) if options.deviations else {}
  passed: list[bool | None] = []
  read = {
    name: read_case(cases[name])
    for name in selected
  }
  # Before any case: a file of this machine fails the run, not the cases it touches.
  for name, case in read.items():
    check_settings(name, case)
  for name in selected:
    case_dir = cases[name]
    case = read[name]
    if needs_permissions(case) and os.geteuid() == 0:
      say(f'SKIP {name}: needs a non-root user')
      passed.append(None)
      continue
    try:
      if options.capture and not (case_dir / EXPECTED_NAME).exists():
        passed.append(capture_case(case_dir, case, options.program))
      else:
        passed.append(check_case(case_dir, case, options.program, deviations.get(name)))
    except OutputError as error:
      say(f'FAIL {name}: {error}')
      passed.append(False)
  return passed


def main(argv: Sequence[str] | None = None) -> int:
  options = parse_args(argv)
  os.umask(UMASK)
  # A JSON number may have an exponent longer than the 4300 digits int() takes.
  sys.set_int_max_str_digits(0)
  try:
    passed = run_cases(options)
  except (CaseError, OSError, ValueError) as error:
    say(f'error: {error}')
    return BROKEN
  skipped = f', {passed.count(None)} skipped' if None in passed else ''
  say(f'{passed.count(True)} passed, {passed.count(False)} failed{skipped}')
  return FAILED if False in passed else PASSED


if __name__ == '__main__':
  sys.exit(main())
