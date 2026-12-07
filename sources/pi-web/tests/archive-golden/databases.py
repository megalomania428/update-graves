# Opencode databases of a case: files the command may only read.

# `databases` of case.json maps a path to the SQL that inputs.build runs into a new
# SQLite file. The bytes of such a file depend on the SQLite version of the host.

# The snapshot therefore keeps the mode and the mtime of a database with a mark, not
# the bytes.

# `state` taken before and after every call proves that the call changed neither the
# file nor a journal next to it or next to a symlink of the case leading to it.

# A hard link of a database is a database too. A journal made and removed inside one
# call stays unseen.

# The modules of this directory are scripts, not a package.

# cspell:ignore IMODE ISLNK ISREG lstat readlink
# ruff: noqa: INP001
from __future__ import annotations

import hashlib
import os
import stat
from contextlib import closing, contextmanager
from pathlib import Path
from typing import TYPE_CHECKING

# MegaLinter runs pyright with no search path to the modules of this directory.
from inputs import (  # pyright: ignore[reportMissingImports]
  SIDECARS,
  accessible,
  entries,
  path_map,
  relative_path,
)
from normalizations import OutputError  # pyright: ignore[reportMissingImports]

if TYPE_CHECKING:
  from collections.abc import Generator

DATABASE_MARK = '<database>'
State = dict[str, tuple[object, ...] | None]


def state_of(path: Path, info: os.stat_result) -> tuple[object, ...]:
  mode = stat.S_IMODE(info.st_mode)
  if stat.S_ISLNK(info.st_mode):
    return ('link', os.readlink(path))
  if not stat.S_ISREG(info.st_mode):
    return ('other', info.st_mode)
  with accessible(path, mode, stat.S_IRUSR):
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
  return ('file', mode, info.st_mtime_ns, digest)


@contextmanager
def opened(root: Path) -> Generator[None, None, None]:
  # The owner rights of every directory below the root, given back in the end.
  saved: list[tuple[Path, int]] = []
  try:
    pending = [root]
    while pending:
      for path in sorted(pending.pop().iterdir()):
        info = path.lstat()
        if stat.S_ISDIR(info.st_mode):
          mode = stat.S_IMODE(info.st_mode)
          saved.append((path, mode))
          path.chmod(mode | stat.S_IRUSR | stat.S_IXUSR)
          pending.append(path)
    yield
  finally:
    for path, mode in reversed(saved):
      path.chmod(mode)


class Databases:
  def __init__(self, root: Path, case: dict[str, object]) -> None:
    self.root = root
    # editorconfig-checker-disable
    sources = {name.as_posix()
               for name in path_map(case, 'databases')}
    # editorconfig-checker-enable
    hard = {
      name.as_posix()
      for name, source in path_map(case, 'hardlinks').items()
      if relative_path(source).as_posix() in sources
    }
    self.names = frozenset(sources | hard)
    self.links = self.linked()
    self.watched = sorted(
      name + suffix for name in self.names | self.links for suffix in ('', *SIDECARS)
    )

  def linked(self) -> frozenset[str]:
    # Every symlink of the tree that resolves to a database, through any chain. All the
    # directories are opened for the walk: a closed one would hide the link below it.
    with opened(self.root):
      real = {(self.root / name).resolve()
              for name in self.names}
      found = {
        path.relative_to(self.root).as_posix()
        for top, dirs, files in os.walk(self.root)
        for path in (Path(top) / name for name in (*dirs, *files))
        if path.is_symlink() and path.resolve() in real
      }
    return frozenset(found)

  def state(self) -> State:
    # The walk borrows the owner rights a locked directory of the case withholds.
    found: State = dict.fromkeys(self.watched)
    with closing(entries(self.root)) as walked:
      for path, info in walked:
        name = path.relative_to(self.root).as_posix()
        if name in found:
          found[name] = state_of(path, info)
    return found

  def check(self, before: State, who: str) -> None:
    # An exact comparison: bytes, mode and the mtime to the nanosecond.
    after = self.state()
    changed = [name for name in self.watched if before[name] != after[name]]
    if changed:
      message = f'{who} changed {", ".join(changed)}'
      raise OutputError(message)
