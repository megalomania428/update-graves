# Regression tests of archive-cli-check.sh: the directory argument, CDPATH and the
# variables of a PI WEB session.
# ruff: file-ignore[implicit-namespace-package]
# cspell:ignore CDPATH compgen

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
compgen -e > "${{NPM_ENV_FILE}}"
for var in name copy dir here golden; do
  printf '%s=%s\\n' "${{var}}" "${{!var-unset}}"
done > "${{NPM_VARS_FILE}}"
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
    self.env_file = self.root / 'npm-env'
    self.vars_file = self.root / 'npm-vars'

  def run_script(
    self,
    *args: str,
    cdpath: str | None = None,
    extra: dict[str, str] | None = None,
  ) -> subprocess.CompletedProcess[str]:
    env = dict(os.environ)
    for key in ('CDPATH', 'BASH_ENV', 'ENV'):
      env.pop(key, None)
    env['PATH'] = f'{self.stubs}:{env["PATH"]}'
    env['NPM_CWD_FILE'] = str(self.cwd_file)
    env['NPM_ENV_FILE'] = str(self.env_file)
    env['NPM_VARS_FILE'] = str(self.vars_file)
    env.update(extra or {})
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

  def test_pi_variables_do_not_reach_npm(self) -> None:
    # The tests of pi-web fail with the config and the offline flags of the session.
    extra = {
      'PI_WEB_CONFIG': '/nowhere/config.json',
      'PI_OFFLINE': '1',
      'PI_SKIP_VERSION_CHECK': '',
      'PI_X': 'x',
      'PIX': 'kept',
      'KEEP_ME': 'kept',
    }
    result = self.run_script('copy', extra=extra)
    self.same(result.returncode, NPM_RC, result.stderr)
    names = set(self.env_file.read_text(encoding='utf-8').split())
    self.same(sorted(name for name in names if name.startswith('PI_')), [])
    self.same({'PIX', 'KEEP_ME'} - names, set())

  def test_exported_script_variables_reach_npm_unchanged(self) -> None:
    # The variables of the script, the loop of PI_* included, must not touch the
    # exported variables of the same names.
    names = ('name', 'copy', 'dir', 'here', 'golden')
    extra: dict[str, str] = dict.fromkeys(names, 'original')
    extra['PI_X'] = 'x'
    result = self.run_script('copy', extra=extra)
    self.same(result.returncode, NPM_RC, result.stderr)
    seen = self.vars_file.read_text(encoding='utf-8').splitlines()
    self.same(seen, [f'{name}=original' for name in names])
    env_names = self.env_file.read_text(encoding='utf-8').split()
    self.same([name for name in env_names if name.startswith('PI_')], [])

  def test_no_argument(self) -> None:
    self.refused(self.run_script())

  def test_missing_directory(self) -> None:
    self.refused(self.run_script('missing'))


if __name__ == '__main__':
  unittest.main()
