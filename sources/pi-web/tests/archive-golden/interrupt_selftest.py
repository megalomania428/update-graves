# An independent check that the golden runner stops a call as Ctrl+C of a terminal does.
#
# `interrupt_probe` captures a temporary case whose program is Python: its child makes
# the marker, and both note the SIGINT they get in the tree, so a signal to the call
# alone or one before the marker would leave another tree. Further programs write the
# marker in two steps, end right after it, and run under a runner that ignores SIGINT.
# The modules of this directory are scripts, not a package, so there is no __init__.py.

# cspell:ignore selftest
# ruff: noqa: INP001
from __future__ import annotations

import json
import shutil
import subprocess  # ruff: ignore[suspicious-subprocess-import]  # nosec B404
import sys
from collections.abc import Callable
from pathlib import Path

Completed = subprocess.CompletedProcess[str]
Runner = Callable[..., Completed]
Check = Callable[[str, Completed, int, str], bool]
CASE = 'stop'
MARKER = 'started'
NOTES = frozenset(('data/child.txt', 'data/parent.txt'))
# A death by SIGINT, which subprocess gives as the negative number of the signal.
SIGINT_EXIT = -2
RUNNER = Path(__file__).resolve().with_name('run.py')
IGNORING_SECONDS = 30
TIMED_OUT = 124
FULL_TEXT = 'the whole marker\n'
# The marker is not empty, as the runner waits for a marker with content.
CHILD = (
  'import pathlib, time\n'
  'try:\n'
  f"  pathlib.Path('{MARKER}').write_text('started\\n')\n"
  '  time.sleep(60)\n'
  'except KeyboardInterrupt:\n'
  "  pathlib.Path('data/child.txt').write_text('child\\n')\n"
)
# The marker is empty for a while, as the one `cat > fake-pi.stdin` makes is.
SLOW_CHILD = (
  'import pathlib, time\n'
  'try:\n'
  f"  marker = pathlib.Path('{MARKER}')\n"
  '  marker.touch()\n'
  '  time.sleep(0.3)\n'
  f'  marker.write_text({FULL_TEXT!r})\n'
  '  time.sleep(60)\n'
  'except KeyboardInterrupt:\n'
  "  pathlib.Path('data/child.txt').write_text('child\\n')\n"
)
QUICK_CHILD = (
  'import os, pathlib\n'
  f"pathlib.Path('{MARKER}').write_text('started\\n')\n"
  'os._exit(0)\n'
)
# The runner is started with SIGINT ignored, as in the background of a shell script.
IGNORING = (
  'import os, signal, sys\n'
  'signal.signal(signal.SIGINT, signal.SIG_IGN)\n'
  'os.execv(sys.executable, [sys.executable, "-B", *sys.argv[1:]])\n'
)


def say(text: str) -> None:
  sys.stdout.write(f'{text}\n')


def program(moved: int, child: str) -> tuple[str, ...]:
  # The call: a report line, a child that runs the given code, a note of its stop.
  code = (
    'import pathlib, subprocess, sys\n'
    f"print('moved: {moved}', flush=True)\n"
    f"child = subprocess.Popen([sys.executable, '-B', '-c', {child!r}])\n"
    'try:\n'
    '  child.wait()\n'
    'except KeyboardInterrupt:\n'
    '  child.wait()\n'
    "  pathlib.Path('data/parent.txt').write_text('parent\\n')\n"
    '  raise\n'
  )
  return sys.executable, '-B', '-c', code


def recorded(expected: Path) -> tuple[object, object, set[str]]:
  try:
    result = json.loads(expected.read_text(encoding='utf-8'))
    return result['exit'], result['counts'], set(result['tree'])
  except (OSError, ValueError, KeyError, TypeError):
    return None, None, set()


def ignoring_runner(cases: Path, *args: str | Path) -> Completed:
  registry = cases.parent / 'deviations'
  command: list[str | Path] = [sys.executable, '-B', '-c', IGNORING, RUNNER]
  command += ['--cases', cases, '--registry', registry, *args]
  try:
    return subprocess.run(  # ruff: ignore[subprocess-without-shell-equals-true]
      [str(arg) for arg in command],
      capture_output=True,
      text=True,
      timeout=IGNORING_SECONDS,
      check=False,
    )  # nosec B603
  except subprocess.TimeoutExpired:
    # A call that ignores SIGINT sleeps on, which is a failure, not a crash.
    return subprocess.CompletedProcess(command, TIMED_OUT, '', '')


def marker_text(expected: Path) -> object:
  try:
    result = json.loads(expected.read_text(encoding='utf-8'))
    return result['tree'][MARKER]['content']['text']
  except (OSError, ValueError, KeyError, TypeError):
    return None


def interrupt_probe(cases: Path, runner: Runner, check: Check) -> bool:
  case_dir = cases / CASE
  case_dir.mkdir()
  case = {
    'args': ['--data-dir', 'data'],
    'dirs': ['data'],
    'env': {},
    'files': {},
    'interrupt': MARKER,
  }
  case_file = case_dir / 'case.json'
  case_file.write_text(json.dumps(case), encoding='utf-8')
  select = ('--case', CASE, '--')
  stopped = program(1, CHILD)
  passed = [
    check(
      'interrupt capture',
      runner(cases, '--capture', *select, *stopped),
      0,
      f'captured {CASE}',
    ),
    # The counters of a stopped call are no difference.
    check(
      'interrupt counters',
      runner(cases, *select, *program(2, CHILD)),
      0,
      f'ok {CASE}',
    ),
    check(
      'interrupt without marker',
      runner(cases, *select, *program(1, 'pass\n')),
      2,
      'ended before it made the interrupt marker',
    ),
  ]
  exit_code, counts, tree = recorded(case_dir / 'expected.json')
  if exit_code != SIGINT_EXIT or counts is not None or not tree >= NOTES:
    say(f'FAIL interrupt: recorded exit {exit_code!r}, counts {counts!r}, tree {tree!r}')
    passed.append(False)
  case_file.write_text(json.dumps({
    **case,
    'files': {
      MARKER: '',
    },
  }), encoding='utf-8')
  passed.append(
    check(
      'interrupt marker before the call',
      runner(cases, *select, *stopped),
      2,
      'exists before the call',
    ),
  )
  case_file.write_text(json.dumps(case), encoding='utf-8')
  # A capture keeps the expected result of an earlier one that differs.
  (case_dir / 'expected.json').unlink(missing_ok=True)
  passed.append(
    check(
      'interrupt slow marker capture',
      runner(cases, '--capture', *select, *program(1, SLOW_CHILD)),
      0,
      f'captured {CASE}',
    ),
  )
  if marker_text(case_dir / 'expected.json') != FULL_TEXT:
    say('FAIL interrupt slow marker: the recorded marker is not the whole text')
    passed.append(False)
  passed.append(
    check(
      'interrupt slow marker',
      runner(cases, *select, *program(1, SLOW_CHILD)),
      0,
      f'ok {CASE}',
    ),
  )
  quick = program(1, QUICK_CHILD)
  # The compare runs on the expected result of the slow marker, the capture
  # needs none: the runner captures only a case that has no expected result.
  for name, flags in (('compare', ()), ('capture', ('--capture', ))):
    if name == 'capture':
      (case_dir / 'expected.json').unlink(missing_ok=True)
    passed.append(
      check(
        f'interrupt call ended first {name}',
        runner(cases, *flags, *select, *quick),
        2,
        'ended before the interrupt',
      ),
    )
  (case_dir / 'expected.json').unlink(missing_ok=True)
  passed.append(
    check(
      'interrupt ignored in runner',
      ignoring_runner(cases, '--capture', *select, *stopped),
      0,
      f'captured {CASE}',
    ),
  )
  exit_code, _, tree = recorded(case_dir / 'expected.json')
  if exit_code != SIGINT_EXIT or not tree >= NOTES:
    say(f'FAIL interrupt ignored in runner: recorded exit {exit_code!r}, tree {tree!r}')
    passed.append(False)
  shutil.rmtree(case_dir)
  return all(passed)
