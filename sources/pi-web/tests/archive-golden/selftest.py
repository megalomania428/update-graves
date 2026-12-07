#!/usr/bin/env python3
# Self-test of the golden runner: it must pass the command it is given against the
# results it captured from it and fail the same command broken in every compared part.

# cspell:ignore nosec mkdtemp selftest
from __future__ import annotations

import argparse
import importlib.util
import json
import os
import shutil
import subprocess  # ruff: ignore[suspicious-subprocess-import]  # nosec B404
import sys
import tempfile
from pathlib import Path
from typing import TYPE_CHECKING

# MegaLinter runs pyright with no search path to the modules of this directory.
from input_selftest import probe, skip  # pyright: ignore[reportMissingImports]
from interrupt_selftest import interrupt_probe  # pyright: ignore[reportMissingImports]
from opencode_selftest import opencode_probe  # pyright: ignore[reportMissingImports]

if TYPE_CHECKING:
  from collections.abc import Sequence

HERE = Path(__file__).resolve().parent
RUNNER = HERE / 'run.py'
CASE = 'keep'
KEPT = Path('data') / 'keep.txt'
COPY = Path('data') / 'copy.txt'
EXTRA = Path('data') / 'extra.txt'
# A JSON file with a lone surrogate, which a session may hold and expected.json must keep.
RECORD = Path('data') / 'record.json'
RECORD_TEXT = '{"a": 1, "t": "\\ud800"}\n'
# JSONL with a line separator in a string: numbers still count by their exact value.
LOG = Path('data') / 'log.jsonl'
ZEROS_40 = '0' * 40
ZEROS_400 = '0' * 400
LONG = '1.' + ZEROS_40 + '1'
WIDE = '1' + ZEROS_400
# An exponent longer than the 4300 digits int() takes by default.
DEEP = '9' * 4301
LOG_TEXT = (
  f'{{"n": 5e-05, "wide": 1e400, "big": 1e1000000, "long": {LONG}, "deep": 1e{DEEP},'
  ' "t": "a\u2028b"}\n'
)
OLD_NS = 1_000_000_000_000_000_000
# Each broken program and the part of the result the runner must name.
BREAKS = {
  'exit': 'exit:',
  'counter': 'counts:',
  'byte': 'content',
  'mode': 'mode',
  'time': 'mtime',
  'layout': 'content',
  'huge': 'content',
  'long': 'content',
  'link': 'links',
  'order': 'content',
  'escape': 'content',
  'newline': 'content',
  'blank': 'content',
  'missing': 'missing',
  'unexpected': 'unexpected',
  'drift': 'mtime',
}
# Rewrites of one JSON or JSONL file that keep its mtime. Some change the text and not
# the values: whitespace, key order, an escape, the last newline and a blank line must
# differ. Others change a number: one beyond the range of a float or with more digits
# than a float keeps, and the same numbers written otherwise, which are no difference.
SAME = ('number', 'wide', 'deep')
REWRITES = {
  'layout': (RECORD, ': ', ':'),
  'order': (RECORD, RECORD_TEXT, '{"t": "\\ud800", "a": 1}\n'),
  'escape': (RECORD, '"a"', '"\\u0061"'),
  'newline': (RECORD, '}\n', '}'),
  'blank': (LOG, '{"n"', '\n{"n"'),
  'number': (LOG, '5e-05', '0.00005'),
  'wide': (LOG, '1e400', WIDE),
  'deep': (LOG, f'1e{DEEP}', f'10e{DEEP[:-1]}8'),
  'huge': (LOG, '1e1000000', '2e1000000'),
  'long': (LOG, LONG, LONG[:-1] + '2'),
}
TIMEOUT_SECONDS = 600


def say(text: str) -> None:
  sys.stdout.write(f'{text}\n')


def runner_tolerance_ns() -> int:
  spec = importlib.util.spec_from_file_location('golden_run', RUNNER)
  if spec is None or spec.loader is None:
    message = f'cannot load {RUNNER}'
    raise ImportError(message)
  module = importlib.util.module_from_spec(spec)
  spec.loader.exec_module(module)
  return int(module.MTIME_TOLERANCE_NS)


def run(*args: str | Path) -> subprocess.CompletedProcess[str]:
  return subprocess.run(  # ruff: ignore[subprocess-without-shell-equals-true]
    [str(arg) for arg in args],
    capture_output=True,
    text=True,
    timeout=TIMEOUT_SECONDS,
    check=False,
  )  # nosec B603


def wrap(kind: str, program: Sequence[str]) -> int:
  # Runs the program in the case root, then breaks its result the given way.
  result = subprocess.run(  # ruff: ignore[subprocess-without-shell-equals-true]
    list(program),
    capture_output=True,
    text=True,
    timeout=TIMEOUT_SECONDS,
    check=False,
  )  # nosec B603
  sys.stdout.write(result.stdout)
  sys.stderr.write(result.stderr)
  if kind == 'counter':
    sys.stdout.write('problems: 1\n')
  elif kind == 'byte':
    with KEPT.open('ab') as file:
      file.write(b'x')
  elif kind == 'mode':
    KEPT.chmod(0o600)
  elif kind == 'time':
    os.utime(KEPT, ns=(OLD_NS, OLD_NS))
  elif kind == 'drift':
    # Just beyond the tolerance of the runner, which must not accept it.
    later = KEPT.stat().st_mtime_ns + runner_tolerance_ns() + 1
    os.utime(KEPT, ns=(later, later))
  elif kind == 'missing':
    COPY.unlink()
  elif kind == 'unexpected':
    EXTRA.write_text('extra\n', encoding='utf-8')
  elif kind in REWRITES:
    rewrite(*REWRITES[kind])
  elif kind == 'link':
    # A hard link instead of a copy with the same bytes, mode and mtime.
    COPY.unlink()
    os.link(KEPT, COPY)
  return result.returncode + 1 if kind == 'exit' else result.returncode


def rewrite(path: Path, old: str, new: str) -> None:
  stamp = path.stat().st_mtime_ns
  path.write_text(path.read_text(encoding='utf-8').replace(old, new), encoding='utf-8')
  os.utime(path, ns=(stamp, stamp))


def runner(cases: Path, *args: str | Path) -> subprocess.CompletedProcess[str]:
  registry = cases.parent / 'deviations'
  command = (sys.executable, '-B', RUNNER, '--cases', cases, '--registry', registry)
  return run(*command, *args)


def broken(kind: str) -> tuple[str, ...]:
  return (sys.executable, '-B', str(Path(__file__).resolve()), '--wrap', kind, '--')


Completed = subprocess.CompletedProcess[str]


def check(name: str, result: Completed, code: int, text: str) -> bool:
  passed = result.returncode == code and text in result.stdout
  say(f'{"ok" if passed else "FAIL"} {name}')
  if not passed:
    say(f'  expected exit code {code} and {text!r}, got {result.returncode}')
    say(result.stdout + result.stderr)
  return passed


def selftest(command: tuple[str, ...]) -> bool:
  root = Path(tempfile.mkdtemp(prefix='archive-golden-selftest-'))
  try:
    cases = root / 'cases'
    (cases / CASE).mkdir(parents=True)
    case = {
      'args': ['--reverse', '--data-dir', 'data'],
      'dirs': [],
      'env': {},
      'files': {
        KEPT.as_posix(): 'keep\n',
        COPY.as_posix(): 'keep\n',
        RECORD.as_posix(): RECORD_TEXT,
        LOG.as_posix(): LOG_TEXT,
      },
    }
    (cases / CASE / 'case.json').write_text(json.dumps(case), encoding='utf-8')
    (root / 'deviations').mkdir()
    first = root / 'deviations' / 'a.json'
    first.write_text('[]\n', encoding='utf-8')
    results = [
      check('capture', runner(cases, '--capture', '--', *command), 0, 'captured keep'),
      check('unchanged', runner(cases, '--deviations', '--', *command), 0, 'ok keep'),
    ]
    for kind, text in BREAKS.items():
      result = runner(cases, '--', *broken(kind), *command)
      results.append(check(kind, result, 1, text))
    deviation = [{
      'case': CASE,
      'summary': 'self-test',
      'expected': {
        'exit': 1,
      },
    }]
    first.write_text(json.dumps(deviation), encoding='utf-8')
    result = runner(cases, '--deviations', '--', *broken('exit'), *command)
    results.append(check('deviation', result, 0, 'ok keep'))
    result = runner(cases, '--', *broken('exit'), *command)
    results.append(check('no deviation', result, 1, 'exit:'))
    first.write_text(json.dumps(deviation * 2), encoding='utf-8')
    result = runner(cases, '--deviations', '--', *command)
    results.append(check('repeated deviation', result, 2, 'more than one deviation'))
    first.write_text(json.dumps(deviation), encoding='utf-8')
    (root / 'deviations' / 'b.json').write_text(json.dumps(deviation), encoding='utf-8')
    result = runner(cases, '--deviations', '--', *command)
    results.append(check('deviation in two files', result, 2, 'more than one deviation'))
    (root / 'deviations' / 'b.json').unlink()
    typo = dict(deviation[0], extra='typo')
    extra = dict(deviation[0], expected={
      'exit': 1,
      'extra': 1,
    })
    for name, entry, text in (
      ('deviation with an extra key', typo, 'a deviation has keys beyond'),
      ('deviation expecting more', extra, 'expects more than'),
    ):
      first.write_text(json.dumps([entry]), encoding='utf-8')
      result = runner(cases, '--deviations', '--', *command)
      results.append(check(name, result, 2, text))
    for kind in SAME:
      result = runner(cases, '--', *broken(kind), *command)
      results.append(check(kind, result, 0, 'ok keep'))
    results.extend((probe(cases, runner, check), skip(command, runner, check)))
    results.extend((
      opencode_probe(cases, runner, check, command),
      interrupt_probe(cases, runner, check),
    ))
    return all(results)
  finally:
    shutil.rmtree(root, ignore_errors=True)


def main(argv: Sequence[str] | None = None) -> int:
  parser = argparse.ArgumentParser(description='Self-test of the golden runner.')
  kinds = sorted(BREAKS.keys() | REWRITES.keys())
  parser.add_argument('--wrap', choices=kinds, help='run as a changed program')
  parser.add_argument(
    'program',
    nargs='*',
    help='the command to test, with --wrap the program to break',
  )
  options = parser.parse_args(argv)
  if not options.program:
    parser.error('the command to test is missing')
  if options.wrap is not None:
    return wrap(options.wrap, options.program)
  return 0 if selftest(tuple(options.program)) else 1


if __name__ == '__main__':
  sys.exit(main())
