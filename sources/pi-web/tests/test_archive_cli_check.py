# Regression tests of archive-cli-check.sh: the directory argument and CDPATH.
# ruff: file-ignore[implicit-namespace-package]
# cspell:ignore CDPATH

from __future__ import annotations

import os
import shutil
import subprocess  # ruff: ignore[suspicious-subprocess-import]  # nosec B404
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / 'scripts' / 'archive-cli-check.sh'
NPM_RC = 37
NPM_STUB = f'''#!/usr/bin/env bash
pwd -P > "${{NPM_CWD_FILE}}"
exit {NPM_RC}
'''
BASH = shutil.which('bash') or '/bin/bash'


def inside_git_tree(path: Path) -> bool:
  return any((p / '.git').exists() for p in (path, *path.parents))


class ArchiveCliCheckTest(unittest.TestCase):
  def setUp(self) -> None:
    tmp = tempfile.TemporaryDirectory(dir='/tmp', prefix='archive-cli-check-')
    self.addCleanup(tmp.cleanup)
    self.root = Path(tmp.name).resolve()
    if inside_git_tree(self.root):
      self.skipTest('the temporary directory is inside a git work tree')
    self.parent = self.root / 'parent'
    self.copy = self.parent / 'copy'
    self.copy.mkdir(parents=True)
    self.other = self.root / 'other'
    (self.other / 'copy').mkdir(parents=True)
    stubs = self.root / 'stubs'
    stubs.mkdir()
    npm = stubs / 'npm'
    npm.write_text(NPM_STUB, encoding='utf-8')
    npm.chmod(0o755)
    self.stubs = stubs
    self.cwd_file = self.root / 'npm-cwd'

  def run_script(
    self,
    *args: str,
    cdpath: str | None = None,
  ) -> subprocess.CompletedProcess[str]:
    env = dict(os.environ)
    env.pop('CDPATH', None)
    env['PATH'] = f'{self.stubs}:{env["PATH"]}'
    env['NPM_CWD_FILE'] = str(self.cwd_file)
    if cdpath is not None:
      env['CDPATH'] = cdpath
    return subprocess.run(  # ruff: ignore[subprocess-without-shell-equals-true]
      [BASH, str(SCRIPT), *args],
      cwd=self.parent,
      env=env,
      capture_output=True,
      text=True,
      check=False,
    )  # nosec B603

  def same(self, actual: object, expected: object, note: str = '') -> None:
    if actual != expected:
      self.fail(f'{actual!r} != {expected!r} {note}')

  def refused(self, result: subprocess.CompletedProcess[str]) -> None:
    self.same(result.returncode, 2, result.stderr)
    if self.cwd_file.exists():
      self.fail('npm was run')

  def assert_npm_ran_in_copy(self, cdpath: str | None) -> None:
    result = self.run_script('copy', cdpath=cdpath)
    self.same(result.returncode, NPM_RC, result.stderr)
    if not self.cwd_file.exists():
      self.fail(f'npm was not run: {result.stderr}')
    self.same(self.cwd_file.read_text(encoding='utf-8').strip(), str(self.copy))

  def test_relative_path_without_cdpath(self) -> None:
    self.assert_npm_ran_in_copy(None)

  def test_relative_path_with_cdpath_dot(self) -> None:
    self.assert_npm_ran_in_copy('.')

  def test_relative_path_with_cdpath_of_other_directory(self) -> None:
    self.assert_npm_ran_in_copy(f'{self.other}:.')

  def test_relative_path_with_cdpath_of_other_directory_first(self) -> None:
    self.assert_npm_ran_in_copy(str(self.other))

  def test_no_argument(self) -> None:
    self.refused(self.run_script())

  def test_missing_directory(self) -> None:
    self.refused(self.run_script('missing'))


if __name__ == '__main__':
  unittest.main()
