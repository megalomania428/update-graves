# Additional golden inputs and reversible access to a built tree.
#
# `build` creates everything a case declares; `entries` walks a built or finished tree
# without letting an unreadable directory hide its children, and `remove_tree` gives the
# owner back the access a case took away, so no run leaves junk in the temporary
# directory. The modules of this directory are scripts, not a package.

# ruff: noqa: INP001
from __future__ import annotations

import os
import shutil
import stat
import string
from contextlib import contextmanager
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
  from collections.abc import Generator

INPUT_NS = 1_700_000_000_000_000_000
MTIME_TOLERANCE_NS = 1_000
NOW_WINDOW_NS = 2_000_000_000
ROOT_SLOT = '{root}'
FAKE_PI_PATH = 'bin/fake-pi'
FAKE_PI_MARKER = 'fake-pi.stdin'
FAKE_PI_TITLE = 'fake pi title'
FAKE_PI_EXIT = 7
FAKE_PI_MODE = '0755'
MODE_DIGITS = 3
# The fake waits long enough for the name timeout, not the runner timeout.
FAKE_PI_STALL_SECONDS = 5


class CaseError(Exception):
  pass


Result = dict[str, object]


def relative_path(value: object) -> Path:
  if isinstance(value, str) and '\0' not in value:
    path = Path(value)
    if path.parts and '..' not in path.parts and not path.is_absolute():
      return path
  message = f'not a relative path inside the case root: {value!r}'
  raise CaseError(message)


def path_map(case: dict[str, object], key: str) -> dict[Path, object]:
  raw = case.get(key, {})
  if not isinstance(raw, dict):
    message = f'{key} is not an object'
    raise CaseError(message)
  paths = {relative_path(name): value for name, value in raw.items()}
  if len(paths) != len(raw):
    message = f'{key} names one path twice'
    raise CaseError(message)
  return paths


def path_list(case: dict[str, object], key: str) -> list[Path]:
  raw = case.get(key, [])
  if not isinstance(raw, list):
    message = f'{key} is not a list'
    raise CaseError(message)
  return [relative_path(name) for name in raw]


def text_of(value: object, label: str) -> str:
  if not isinstance(value, str):
    message = f'{label} is not a string'
    raise CaseError(message)
  return value


def mode_of(value: object) -> int:
  # Three octal digits as chmod takes them, or the four-digit form with a leading zero.
  text = text_of(value, 'a mode')
  if len(text) == MODE_DIGITS + 1 and text.startswith('0'):
    text = text[1:]
  if len(text) == MODE_DIGITS and not text.strip(string.octdigits):
    return int(text, 8)
  message = f'invalid permission bits: {text!r}'
  raise CaseError(message)


def time_of(value: object) -> int:
  # A time close to INPUT_NS would reach the snapshot as `<input>`, not as a value.
  if isinstance(value, int) and not isinstance(value, bool) and abs(
    value - INPUT_NS,
  ) > MTIME_TOLERANCE_NS:
    return int(value)
  message = f'not a fixed time in nanoseconds apart from INPUT_NS: {value!r}'
  raise CaseError(message)


def needs_permissions(case: dict[str, object]) -> bool:
  value = case.get('needs_permissions', False)
  if not isinstance(value, bool):
    message = 'needs_permissions is not a boolean'
    raise CaseError(message)
  return value


def check_links(
  files: set[Path], hard: dict[Path, Path], soft: dict[Path, object],
) -> None:
  if len(files | hard.keys() | soft.keys()) != len(files) + len(hard) + len(soft):
    message = 'a path is both a file, a hard link and a symlink of the case'
    raise CaseError(message)
  if set(hard.values()) - files:
    message = 'a hard link source is not a regular file of the case'
    raise CaseError(message)


def check_destinations(
  dirs: set[Path],
  files: set[Path],
  marked: set[Path],
  modes: dict[Path, object],
  times: dict[Path, object],
) -> None:
  if marked - files:
    message = 'root_files is not a list of regular files of the case'
    raise CaseError(message)
  if times.keys() - files:
    message = 'mtime_ns is not a map of regular files of the case'
    raise CaseError(message)
  if modes.keys() - (dirs | files):
    # A link and its target share no metadata: only real files and directories.
    message = 'modes is not a map of directories or of original regular files'
    raise CaseError(message)


def build(root: Path, case: dict[str, object]) -> None:
  files = path_map(case, 'files')
  hard = {
    path: relative_path(source) for path, source in path_map(case, 'hardlinks').items()
  }
  soft = path_map(case, 'symlinks')
  marked = set(path_list(case, 'root_files'))
  modes = path_map(case, 'modes')
  times = path_map(case, 'mtime_ns')
  dirs = {Path('home'), *path_list(case, 'dirs')}
  leaves = files.keys() | hard.keys() | soft.keys()
  dirs.update(parent for name in dirs | leaves for parent in name.parents if parent.parts)
  if dirs & leaves:
    message = 'a directory of the case is also a file, a hard link or a symlink'
    raise CaseError(message)
  check_links(set(files), hard, soft)
  check_destinations(dirs, set(files), marked, modes, times)
  for name in sorted(dirs, key=lambda path: (len(path.parts), str(path))):
    (root / name).mkdir()
  for name, value in files.items():
    text = text_of(value, f'files[{name}]')
    if name in marked:
      text = text.replace(ROOT_SLOT, str(root))
    path = root / name
    path.write_text(text, encoding='utf-8', newline='')
    ns = time_of(times[name]) if name in times else INPUT_NS
    os.utime(path, ns=(ns, ns))
  for name, source in hard.items():
    os.link(root / source, root / name)
  for name, target in soft.items():
    (root / name).symlink_to(
      text_of(target, f'symlinks[{name}]').replace(ROOT_SLOT, str(root)),
    )
  # Deep paths first: a directory that loses u+x hides the entries below it.
  for name in sorted(modes, key=lambda path: (len(path.parts), str(path)), reverse=True):
    (root / name).chmod(mode_of(modes[name]))


def fake_pi(variant: str) -> tuple[str, str]:
  # The text and the mode of the stand-in executable, to put into a case.
  replies = {
    'success': f"printf '%s\\n' '{FAKE_PI_TITLE}'",
    'failure': f"printf '%s\\n' '{FAKE_PI_TITLE}'; exit {FAKE_PI_EXIT}",
    'empty': 'exit 0',
    # After the delay it answers like `success`, so a command that never gave up
    # waiting leaves another tree than one that did.
    'timeout': f"sleep {FAKE_PI_STALL_SECONDS}; printf '%s\\n' '{FAKE_PI_TITLE}'",
  }
  if variant not in replies:
    message = f'no fake pi variant {variant!r}, expected one of {sorted(replies)}'
    raise CaseError(message)
  # The marker file proves the call happened: stdout is not compared.
  script = f'#!/bin/sh\ncat > {FAKE_PI_MARKER} || exit 1\n{replies[variant]}\n'
  return script, FAKE_PI_MODE


@contextmanager
def accessible(path: Path, mode: int, extra: int) -> Generator[None, None, None]:
  changed = mode | extra
  if changed != mode:
    path.chmod(changed)
  try:
    yield
  finally:
    if changed != mode:
      path.chmod(mode)


def entries(root: Path) -> Generator[tuple[Path, os.stat_result], None, None]:
  # Path.rglob() drops the contents of a directory it cannot scan, which would hide a
  # difference; the owner rights are borrowed for the walk and given back after it.
  for path in sorted(root.iterdir()):
    info = path.lstat()
    yield path, info
    if stat.S_ISDIR(info.st_mode):
      with accessible(path, stat.S_IMODE(info.st_mode), stat.S_IRUSR | stat.S_IXUSR):
        yield from entries(path)


def remove_tree(root: Path) -> None:
  # shutil.rmtree gives up on a directory without u+rwx; symlinks are unlinked, not
  # followed, so only real directories need the owner rights back.
  def unlock(path: Path, mode: int) -> None:
    path.chmod(mode | stat.S_IRWXU)
    for child in path.iterdir():
      info = child.lstat()
      if stat.S_ISDIR(info.st_mode):
        unlock(child, stat.S_IMODE(info.st_mode))

  unlock(root, stat.S_IMODE(root.lstat().st_mode))
  shutil.rmtree(root)
