# History of a case: what the reference made of the inputs before the compared call.

# `history` of case.json is a list of steps, each an object with one key.

# - `run`: a call of the history program with `args`, `env` over the env of the case
#   and the expected `exit`, 0 by default; `{root}` works as in the case;

# - `sql`: `database`, a path of `databases`, and `text`, SQL to run on that file;
# - `write`: `path` and `text` of a UTF-8 file with the mtime HISTORY_NS, `{root}`
#   replaced in the text if `root` is true;

# - `move` and `copy`: `from` and `to`, a path that does not exist yet;
# - `remove`: the path of a file or a symlink;
# - `modes` and `mtime_ns`: paths with permission bits or a fixed time, as in the case.

# The steps play for a capture and for a check alike, so the compared call of any
# command starts from the same tree.

# Afterwards every regular file whose mtime lies in the history window gets
# HISTORY_NS, the `<history>` of the snapshot.

# A time taken from data, such as the mtime of an imported session, stays as it is:
# the generator dates rows from BASE_MS of 2025, far outside the window.

# Calls with random results are refused: --name-unnamed, also abbreviated as the
# reference accepts it, and a forward run that keeps a flat index as `.migrated-<UTC>`.
# A case gives such files as inputs with fixed ids.

# A step after which the symlinks to a database are other than after the build is
# refused, as nothing would watch a new alias of a database.

# The modules of this directory are scripts, not a package.

# cspell:ignore IMODE ISDIR ISLNK ISREG mtimes nosec
# ruff: noqa: INP001
from __future__ import annotations

import os
import shutil
import stat
import subprocess  # ruff: ignore[suspicious-subprocess-import]  # nosec B404
import sys
import time
from contextlib import closing
from functools import cache
from pathlib import Path
from typing import TYPE_CHECKING

# MegaLinter runs pyright with no search path to the modules of this directory.
from inputs import (  # pyright: ignore[reportMissingImports]
  HISTORY_NS,
  MTIME_TOLERANCE_NS,
  NOW_WINDOW_NS,
  ROOT_SLOT,
  CaseError,
  entries,
  mode_of,
  path_map,
  relative_path,
  run_sql,
  text_of,
  time_of,
)
from normalizations import OutputError  # pyright: ignore[reportMissingImports]

if TYPE_CHECKING:
  from collections.abc import Sequence

  from databases import Databases  # pyright: ignore[reportMissingImports]

HERE = Path(__file__).resolve().parent
SCRIPT = HERE.parents[1] / 'scripts' / 'convert-session-archive.py'
TIMEOUT_SECONDS = 300
NAMING = '--name-unnamed'
BACKUP = '.migrated-'
STEP_KEYS = frozenset((
  'run',
  'sql',
  'write',
  'move',
  'copy',
  'remove',
  'modes',
  'mtime_ns',
))
RUN_KEYS = frozenset(('args', 'env', 'exit'))
SQL_KEYS = frozenset(('database', 'text'))
WRITE_KEYS = frozenset(('path', 'text', 'root'))
PAIR_KEYS = frozenset(('from', 'to'))
Step = tuple[str, str, object]


def history_program() -> list[str]:
  # The program of every `run` step, in one place: step 080 replaces the reference.
  return [sys.executable, '-B', str(SCRIPT)]


@cache
def reference_options() -> frozenset[str]:
  # The options the argparse of the reference lists in its help, one per line.
  try:
    result = subprocess.run(  # ruff: ignore[subprocess-without-shell-equals-true]
      [*history_program(), '--help'],
      env={'PATH': os.environ.get('PATH', os.defpath), 'COLUMNS': '200'},
      capture_output=True,
      text=True,
      timeout=TIMEOUT_SECONDS,
      check=True,
    )  # nosec B603
  except (OSError, subprocess.SubprocessError) as error:
    message = f'cannot read the options of the reference: {error}'
    raise CaseError(message) from error
  found: set[str] = set()
  for line in result.stdout.splitlines():
    if line.startswith('  -'):
      found.update(
        part.split()[0] for part in line.strip().split('  ')[0].split(', ') if part
      )
  return frozenset(found)


def names_unnamed(arg: str) -> bool:
  # Whether argparse takes the argument for NAMING: exactly, with `=`, or as the only
  # long option it is the beginning of.
  option = arg.partition('=')[0]
  if not option.startswith('--') or option == '--':
    return False
  if option == NAMING:
    return True
  options = reference_options()
  return [name for name in options if name.startswith(option)] == [NAMING]


def fields(value: object, label: str, keys: frozenset[str]) -> dict[str, object]:
  if not isinstance(value, dict) or not all(isinstance(key, str) for key in value):
    message = f'{label} is not an object'
    raise CaseError(message)
  unknown = sorted(value.keys() - keys)
  if unknown:
    message = f'{label} has unknown keys {unknown}'
    raise CaseError(message)
  return {str(key): item for key, item in value.items()}


def mapping(value: object, label: str) -> dict[str, object]:
  # An object with any keys, such as an env or a map of paths.
  if not isinstance(value, dict):
    message = f'{label} is not an object'
    raise CaseError(message)
  return fields(value, label, frozenset(str(key) for key in value))


def step_of(value: object, number: int) -> Step:
  label = f'history step {number}'
  if not isinstance(value, dict) or len(value) != 1:
    message = f'{label} is not an object with one key'
    raise CaseError(message)
  ((kind, item),) = value.items()
  if kind not in STEP_KEYS:
    message = f'{label} has the unknown key {kind!r}'
    raise CaseError(message)
  return f'{label} ({kind})', str(kind), item


class History:
  def __init__(
    self,
    root: Path,
    case: dict[str, object],
    databases: Databases,
    program: Sequence[str] | None = None,
  ) -> None:
    self.root = root
    self.databases = databases
    self.program = list(program) if program is not None else history_program()
    raw = case.get('history', [])
    if not isinstance(raw, list):
      message = 'history is not a list'
      raise CaseError(message)
    self.steps = [step_of(item, number) for number, item in enumerate(raw, 1)]
    self.times = [time_of(value) for value in path_map(case, 'mtime_ns').values()]

  def replay(self, env: dict[str, str]) -> None:
    if not self.steps:
      return
    actions = {
      'run': self.run,
      'sql': self.sql,
      'write': self.write,
      'move': self.move,
      'copy': self.move,
      'remove': self.remove,
      'modes': self.modes,
      'mtime_ns': self.mtimes,
    }
    started = time.time_ns()
    for label, kind, value in self.steps:
      actions[kind](label, kind, value, env)
      if self.databases.linked() != self.databases.links:
        message = f'{label} made or lost a symlink to a database'
        raise CaseError(message)
    ended = time.time_ns()
    low = started - NOW_WINDOW_NS - MTIME_TOLERANCE_NS
    high = ended + NOW_WINDOW_NS + MTIME_TOLERANCE_NS
    if any(low <= ns <= high for ns in self.times):
      message = 'a fixed mtime of the case overlaps the history window'
      raise CaseError(message)
    self.pin(started - NOW_WINDOW_NS, ended + NOW_WINDOW_NS)

  def pin(self, low: int, high: int) -> None:
    # The time a step wrote at becomes HISTORY_NS; the access time is kept.
    with closing(entries(self.root)) as walked:
      for path, info in walked:
        if stat.S_ISREG(info.st_mode) and low <= info.st_mtime_ns <= high:
          os.utime(path, ns=(info.st_atime_ns, HISTORY_NS))

  def path(self, value: object, label: str) -> Path:
    # A path inside the root that reaches its last part through no symlink.
    name = relative_path(value)
    current = self.root
    for part in name.parts[:-1]:
      current /= part
      if current.is_symlink():
        message = f'{label}: {name} goes through the symlink {current.name}'
        raise CaseError(message)
    return name

  def plain(self, value: object, label: str) -> Path:
    # A path the step may create, move or remove: no database and no directory of one,
    # as a database elsewhere would lose its mark in the snapshot.
    name = self.path(value, label)
    text = name.as_posix()
    if any(db == text or db.startswith(f'{text}/') for db in self.databases.names):
      message = f'{label}: {name} is or holds a database of the case'
      raise CaseError(message)
    # The same for a symlink to a database: the watched names are fixed after the build.
    if any(link == text or link.startswith(f'{text}/') for link in self.databases.links):
      message = f'{label}: {name} is or holds a symlink to a database of the case'
      raise CaseError(message)
    return name

  def names(self) -> set[str]:
    with closing(entries(self.root)) as walked:
      return {path.relative_to(self.root).as_posix() for path, _ in walked}

  def run(self, label: str, _kind: str, value: object, env: dict[str, str]) -> None:
    spec = fields(value, label, RUN_KEYS)
    args = spec.get('args')
    if not isinstance(args, list) or not all(isinstance(arg, str) for arg in args):
      message = f'{label}: args is not a list of strings'
      raise CaseError(message)
    if any(names_unnamed(arg) for arg in args):
      message = f'{label}: {NAMING} gives random ids, a case gives named files as inputs'
      raise CaseError(message)
    expected = spec.get('exit', 0)
    if not isinstance(expected, int) or isinstance(expected, bool):
      message = f'{label}: exit is not an integer'
      raise CaseError(message)
    call_env = dict(env)
    for key, item in mapping(spec.get('env', {}), f'{label} env').items():
      text = text_of(item, f'{label} env {key}')
      call_env[key] = text.replace(ROOT_SLOT, str(self.root))
    command = [*self.program, *(arg.replace(ROOT_SLOT, str(self.root)) for arg in args)]
    names, before = self.names(), self.databases.state()
    try:
      result = subprocess.run(  # ruff: ignore[subprocess-without-shell-equals-true]
        command,
        cwd=self.root,
        env=call_env,
        capture_output=True,
        timeout=TIMEOUT_SECONDS,
        check=False,
      )  # nosec B603
    except (OSError, subprocess.TimeoutExpired) as error:
      message = f'cannot run {label}: {error}'
      raise CaseError(message) from error
    self.databases.check(before, label)
    if any(BACKUP in name for name in self.names() - names):
      message = f'{label} kept an index as {BACKUP}<UTC>, a name of the current time'
      raise CaseError(message)
    if result.returncode != expected:
      message = f'{label} exited {result.returncode}, expected {expected}'
      raise OutputError(message)

  def sql(self, label: str, _kind: str, value: object, _env: dict[str, str]) -> None:
    spec = fields(value, label, SQL_KEYS)
    name = self.path(spec.get('database'), label)
    if name.as_posix() not in self.databases.names:
      message = f'{label}: {name} is not a database of the case'
      raise CaseError(message)
    run_sql(self.root / name, text_of(spec.get('text'), f'{label} text'))

  def write(self, label: str, _kind: str, value: object, _env: dict[str, str]) -> None:
    spec = fields(value, label, WRITE_KEYS)
    name = self.plain(spec.get('path'), label)
    text = text_of(spec.get('text'), f'{label} text')
    marked = spec.get('root', False)
    if not isinstance(marked, bool):
      message = f'{label}: root is not a boolean'
      raise CaseError(message)
    if marked:
      text = text.replace(ROOT_SLOT, str(self.root))
    path = self.root / name
    if path.is_symlink() or path.is_dir():
      message = f'{label}: {name} is a symlink or a directory'
      raise CaseError(message)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding='utf-8', newline='')
    os.utime(path, ns=(HISTORY_NS, HISTORY_NS))

  def move(self, label: str, kind: str, value: object, _env: dict[str, str]) -> None:
    spec = fields(value, label, PAIR_KEYS)
    source = self.root / self.plain(spec.get('from'), label)
    target = self.root / self.plain(spec.get('to'), label)
    if not os.path.lexists(source) or os.path.lexists(target):
      message = f'{label}: the source is missing or the target exists'
      raise CaseError(message)
    target.parent.mkdir(parents=True, exist_ok=True)
    if kind == 'move':
      source.rename(target)
      return
    if not stat.S_ISREG(source.lstat().st_mode):
      message = f'{label}: only a regular file is copied'
      raise CaseError(message)
    # copy2 keeps the mode and the times, as the copies the tests make by hand.
    shutil.copy2(source, target)

  def remove(self, label: str, _kind: str, value: object, _env: dict[str, str]) -> None:
    path = self.root / self.plain(value, label)
    if not os.path.lexists(path) or stat.S_ISDIR(path.lstat().st_mode):
      message = f'{label}: {path.name} is no file or symlink'
      raise CaseError(message)
    path.unlink()

  def modes(self, label: str, _kind: str, value: object, _env: dict[str, str]) -> None:
    # Checked before any change; deep paths first, as in build: a directory that loses
    # u+x hides the paths below it.
    found = []
    for name, mode in mapping(value, label).items():
      path = self.root / self.path(name, label)
      if path.is_symlink() or not path.exists():
        message = f'{label}: {name} is a symlink or missing'
        raise CaseError(message)
      found.append((relative_path(name), path, mode_of(mode)))
    for _, path, mode in sorted(
      found, key=lambda item: (len(item[0].parts), str(item[0])), reverse=True,
    ):
      path.chmod(mode)

  def mtimes(self, label: str, _kind: str, value: object, _env: dict[str, str]) -> None:
    for name, fixed in mapping(value, label).items():
      path = self.root / self.path(name, label)
      if path.is_symlink() or not path.is_file():
        message = f'{label}: {name} is no regular file'
        raise CaseError(message)
      ns = time_of(fixed)
      self.times.append(ns)
      os.utime(path, ns=(ns, ns))
