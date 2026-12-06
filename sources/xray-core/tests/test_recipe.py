# Unittest discovery and assertions match the existing harness self-tests.
# ruff: file-ignore[pytest-unittest-assertion]
from __future__ import annotations

import contextlib
import ctypes
import io
import json
import os
import signal

# Only the fixed local shell wrapper is executed with generated fixtures.
import subprocess  # nosec B404  # ruff: ignore[suspicious-subprocess-import]
import sys
import tarfile
import tempfile
import time
import unittest
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
  from collections.abc import Callable

SCRIPT = Path(__file__).resolve().parents[1] / 'scripts' / 'integration.sh'
PR_SET_CHILD_SUBREAPER = 36
PR_GET_CHILD_SUBREAPER = 37
PAIR_SIZE = 2


class RecipeTests(unittest.TestCase):
  def setUp(self) -> None:
    # The runner must adopt and reap fixtures orphaned by the unfixed supervisor.
    libc = ctypes.CDLL(None, use_errno=True)
    previous = ctypes.c_int()
    if libc.prctl(PR_GET_CHILD_SUBREAPER, ctypes.byref(previous), 0, 0, 0) != 0:
      raise OSError(ctypes.get_errno(), 'cannot read child subreaper state')
    if libc.prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) != 0:
      raise OSError(ctypes.get_errno(), 'cannot set child subreaper state')
    self.addCleanup(libc.prctl, PR_SET_CHILD_SUBREAPER, previous.value, 0, 0, 0)
    self.temporary = tempfile.TemporaryDirectory()
    self.addCleanup(self.temporary.cleanup)
    self.root = Path(self.temporary.name)
    self.out = self.root / 'out'
    self.bin = self.root / 'bin'
    self.calls = self.root / 'calls.jsonl'
    self.member = 'xray-test-linux-amd64'
    self.archive = self.out / f'{self.member}.txz'
    self.out.mkdir()
    self.bin.mkdir()
    self.environment = {
      **os.environ,
      'GRAVES_SOURCE_DIR': str(SCRIPT.parents[1]),
      'GRAVES_FILE_VERSION': 'test',
      'GRAVES_OUT_DIR': str(self.out),
      'GRAVES_UPSTREAM_DIR': str(self.root / 'upstream'),
      'RUNNER_TEMP': str(self.root / 'runner'),
      'TMPDIR': str(self.root),
      'PATH': str(self.bin) + os.pathsep + os.environ['PATH'],
      'MOCK_CALLS': str(self.calls),
    }
    python = self.bin / 'python3'
    python.write_text(
      f'#!{sys.executable}\n'
      'import json, os, pathlib, sys\n'
      'args = sys.argv[1:]\n'
      'with open(os.environ["MOCK_CALLS"], "a", encoding="utf-8") as output:\n'
      '  output.write(json.dumps(args) + "\\n")\n'
      'index = args.index("--output-dir")\n'
      'name = pathlib.Path(args[index + 1]).name\n'
      'if os.environ.get("BLOCK_SCENARIOS") and not (\n'
      '  os.environ.get("MOCK_FAST_FIRST") and name == "transfer-srtp"\n'
      '):\n'
      '  import signal, time\n'
      '  pid = str(os.getpid())\n'
      '  def terminate(_signal, _frame):\n'
      '    (pathlib.Path(os.environ["MOCK_TERMINATED"]) / pid).touch()\n'
      '    while os.environ.get("HOLD_TERMINATION") and not '
      'pathlib.Path(os.environ["MOCK_RELEASE"]).exists():\n'
      '      time.sleep(0.01)\n'
      '    sys.exit(0)\n'
      '  signal.signal(signal.SIGTERM, terminate)\n'
      '  (pathlib.Path(os.environ["MOCK_READY"]) / pid).touch()\n'
      '  time.sleep(60)\n'
      'sys.exit(int(name == os.environ.get("FAIL_SCENARIO")))\n',
      encoding='utf-8',
    )
    python.chmod(0o755)
    checksum = self.bin / 'sha256sum'
    checksum.write_text(
      '#!/usr/bin/env bash\nwhile IFS= read -r line; do :; done\n',
      encoding='utf-8',
    )
    checksum.chmod(0o755)
    self.make_archive(0o755)

  def make_archive(self, mode: int, *, symlink: bool = False) -> None:
    member = tarfile.TarInfo(self.member)
    member.mode = mode
    data = b'packaged executable fixture\n'
    with tarfile.open(self.archive, 'w:xz') as archive:
      if symlink:
        member.type = tarfile.SYMTYPE
        member.linkname = 'missing'
        archive.addfile(member)
      else:
        member.size = len(data)
        archive.addfile(member, io.BytesIO(data))

  def run_recipe(self) -> subprocess.CompletedProcess[str]:
    return (
      subprocess.run(  # nosec B603 # ruff: ignore[subprocess-without-shell-equals-true]
        ['/bin/bash', str(SCRIPT)],
        env=self.environment,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        check=False,
        timeout=15,
      )
    )

  def read_calls(self) -> list[list[str]]:
    return [
      json.loads(line) for line in self.calls.read_text(encoding='utf-8').splitlines()
    ]

  def start_supervisor(
    self,
    *,
    point: str,
    signum: int,
    launch: int = 0,
    wait_index: int = 0,
  ) -> None:
    self.pids = self.root / 'pids'
    self.waiting = self.root / 'waiting'
    self.ready = self.root / 'ready'
    self.terminated = self.root / 'terminated'
    self.release = self.root / 'release'
    for path in (self.pids, self.waiting, self.release):
      path.unlink(missing_ok=True)
    for path in (self.ready, self.terminated):
      path.mkdir(exist_ok=True)
      for marker in path.iterdir():
        marker.unlink()
    bash_env = self.root / 'bash-env'
    bash_env.write_text(
      'test_launches=0\n'
      'test_sent=0\n'
      'test_debug() {\n'
      '  case "${BASH_COMMAND}" in\n'
      '    \'pids+=("$!")\')\n'
      '      printf "%s\\n" "$!" >> "${TEST_PIDS}"\n'
      '      ((test_launches+=1))\n'
      '      if [[ ${TEST_POINT} == launch &&\n'
      '        ${test_launches} -eq ${TEST_LAUNCH} ]]; then\n'
      '        kill -s "${TEST_SIGNAL}" "$$"\n'
      '      fi\n'
      '      ;;\n'
      '    \'wait "${pids[index]}"\')\n'
      '      printf "%s" "${index}" > "${TEST_WAITING}"\n'
      '      if [[ ${TEST_POINT} == prewait && ${index} -eq ${TEST_WAIT_INDEX} &&\n'
      '        ${test_sent} -eq 0 ]]; then\n'
      '        test_sent=1\n'
      '        kill -s "${TEST_SIGNAL}" "$$"\n'
      '      fi\n'
      '      ;;\n'
      '  esac\n'
      '}\n'
      'set -o functrace\n'
      'trap test_debug DEBUG\n',
      encoding='utf-8',
    )
    environment = {
      **self.environment,
      'BASH_ENV': str(bash_env),
      'BLOCK_SCENARIOS': '1',
      'MOCK_READY': str(self.ready),
      'MOCK_TERMINATED': str(self.terminated),
      'MOCK_RELEASE': str(self.release),
      'TEST_PIDS': str(self.pids),
      'TEST_WAITING': str(self.waiting),
      'TEST_POINT': point,
      'TEST_SIGNAL': str(signum),
      'TEST_LAUNCH': str(launch),
      'TEST_WAIT_INDEX': str(wait_index),
    }
    if wait_index == 1:
      environment['MOCK_FAST_FIRST'] = '1'
    if point == 'cleanup':
      environment['HOLD_TERMINATION'] = '1'
    self.process = (
      subprocess.Popen(  # nosec B603 # ruff: ignore[subprocess-without-shell-equals-true]
        ['/bin/bash', str(SCRIPT)],
        env=environment,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        start_new_session=True,
      )
    )
    self.addCleanup(self.cleanup_process, self.process)

  @staticmethod
  def cleanup_process(process: subprocess.Popen[str]) -> None:
    if process.returncode is None:
      with contextlib.suppress(ProcessLookupError):
        os.killpg(process.pid, signal.SIGKILL)
      process.communicate(timeout=5)
      try:
        while True:
          os.waitpid(-process.pid, 0)
      except ChildProcessError:
        pass

  @staticmethod
  def exited(process: subprocess.Popen[str]) -> bool:
    return os.waitid(
      os.P_PID,
      process.pid,
      os.WEXITED | os.WNOHANG | os.WNOWAIT,
    ) is not None

  def wait_for(self, condition: Callable[[], bool], description: str) -> None:
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
      if condition():
        return
      time.sleep(0.01)
    self.fail(f'timed out waiting for {description}')

  def tracked_pids(self) -> list[int]:
    if not self.pids.exists():
      return []
    return [int(line) for line in self.pids.read_text(encoding='utf-8').splitlines()]

  def wait_for_blocked_supervisor(self, *, cleanup: bool = False, index: int = 0) -> None:
    def blocked() -> bool:
      if cleanup:
        ready = len(list(self.terminated.iterdir())) == PAIR_SIZE
      else:
        ready = (
          self.waiting.exists()
          and self.waiting.read_text(encoding='ascii') == str(index)
        )
      if not ready or self.exited(self.process):
        return False
      wchan = Path(f'/proc/{self.process.pid}/wchan')
      return wchan.exists() and wchan.read_text(encoding='ascii').strip() == 'do_wait'

    self.wait_for(blocked, 'supervisor wait')

  def finish_supervisor(self, signum: int, expected_children: int) -> None:
    self.wait_for(lambda: self.exited(self.process), 'supervisor exit')
    pids = self.tracked_pids()
    survivors = [pid for pid in pids if Path(f'/proc/{pid}').exists()]
    self.cleanup_process(self.process)
    self.assertEqual(self.process.returncode, 128 + signum)
    self.assertEqual(len(pids), expected_children)
    self.assertEqual(survivors, [], f'unreaped or surviving owned children: {survivors}')
    self.assertFalse(any(self.root.glob('xray-integration.*')))
    if self.calls.exists():
      self.assertTrue(all('transfer-' in ' '.join(args) for args in self.read_calls()))

  def test_signals_at_both_launch_registration_boundaries(self) -> None:
    for signum in (signal.SIGINT, signal.SIGTERM):
      for launch in (1, 2):
        with self.subTest(signal=signum, launch=launch), contextlib.ExitStack() as stack:
          self.start_supervisor(point='launch', signum=signum, launch=launch)
          stack.callback(self.cleanup_process, self.process)
          self.finish_supervisor(signum, launch)

  def test_signals_immediately_before_both_waits(self) -> None:
    for signum in (signal.SIGINT, signal.SIGTERM):
      for index in (0, 1):
        with self.subTest(signal=signum, index=index), contextlib.ExitStack() as stack:
          self.start_supervisor(point='prewait', signum=signum, wait_index=index)
          stack.callback(self.cleanup_process, self.process)
          self.finish_supervisor(signum, 2)

  def test_signals_during_both_waits_reap_only_owned_children(self) -> None:
    for signum in (signal.SIGINT, signal.SIGTERM):
      for index in (0, 1):
        with self.subTest(signal=signum, index=index), contextlib.ExitStack() as stack:
          unrelated = subprocess.Popen(  # nosec B603
            [sys.executable, '-c', 'import time; time.sleep(60)'],
            start_new_session=True,
            text=True,
          )
          stack.callback(self.cleanup_process, unrelated)
          self.start_supervisor(point='wait', signum=signum, wait_index=index)
          stack.callback(self.cleanup_process, self.process)
          expected_ready = PAIR_SIZE - index

          def ready(expected: int = expected_ready) -> bool:
            return len(list(self.ready.iterdir())) == expected

          self.wait_for(ready, 'mock readiness')
          self.wait_for_blocked_supervisor(index=index)
          os.kill(self.process.pid, signum)
          self.finish_supervisor(signum, 2)
          self.assertIsNone(unrelated.poll(), 'cleanup terminated an unrelated process')

  def test_repeated_signals_during_cleanup_wait(self) -> None:
    for signum in (signal.SIGINT, signal.SIGTERM):
      with self.subTest(signal=signum), contextlib.ExitStack() as stack:
        self.start_supervisor(point='cleanup', signum=signum)
        stack.callback(self.cleanup_process, self.process)
        self.wait_for(
          lambda: len(list(self.ready.iterdir())) == PAIR_SIZE,
          'mock readiness',
        )
        self.wait_for_blocked_supervisor()
        os.kill(self.process.pid, signum)
        self.wait_for(
          lambda: len(list(self.terminated.iterdir())) == PAIR_SIZE,
          'mock termination',
        )
        self.wait_for_blocked_supervisor(cleanup=True)
        os.kill(self.process.pid, signal.SIGINT)
        os.kill(self.process.pid, signal.SIGTERM)
        self.release.touch()
        self.finish_supervisor(signum, 2)

  def test_complete_suite_uses_777_mb_and_both_headers(self) -> None:
    result = self.run_recipe()
    self.assertEqual(result.returncode, 0, result.stderr)
    calls = self.read_calls()
    self.assertEqual(len(calls), 10)
    for args in calls:
      scenario = Path(args[args.index('--output-dir') + 1]).name
      header = args[args.index('--headers') + 1]
      self.assertTrue(scenario.endswith(header))
      self.assertIn(header, ('srtp', 'dtls'))
      if scenario.startswith('transfer-'):
        self.assertEqual(args[args.index('--bytes-per-case') + 1], '777000000')
        self.assertEqual(args[args.index('--reconnect') + 1], '120')
        self.assertNotIn('--duration', args)
    self.assertFalse(any(self.root.glob('xray-integration.*')))

  def test_failed_scenario_fails_gate_without_skipping_other_cases(self) -> None:
    self.environment['FAIL_SCENARIO'] = 'transfer-srtp'
    result = self.run_recipe()
    self.assertNotEqual(result.returncode, 0)
    self.assertEqual(len(self.read_calls()), 10)
    self.assertIn('Failed integration scenarios: transfer', result.stderr)
    self.assertFalse(any(self.root.glob('xray-integration.*')))

  def test_non_executable_archive_member_is_rejected(self) -> None:
    self.make_archive(0o644)
    result = self.run_recipe()
    self.assertNotEqual(result.returncode, 0)
    self.assertFalse(self.calls.exists())

  def test_symlink_archive_member_is_rejected(self) -> None:
    self.make_archive(0o755, symlink=True)
    result = self.run_recipe()
    self.assertNotEqual(result.returncode, 0)
    self.assertFalse(self.calls.exists())

  def test_missing_archive_is_rejected(self) -> None:
    self.archive.unlink()
    result = self.run_recipe()
    self.assertNotEqual(result.returncode, 0)
    self.assertFalse(self.calls.exists())


if __name__ == '__main__':
  unittest.main()
