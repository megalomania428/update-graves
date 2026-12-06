# Unittest discovery and assertions match the existing harness self-tests.

# ruff: file-ignore[pytest-unittest-assertion]
# ruff: file-ignore[pytest-unittest-raises-assertion]
from __future__ import annotations

import contextlib
import io
import json
import signal

# TimeoutExpired models an owned child that needs forced cleanup.
import subprocess  # nosec B404  # ruff: ignore[suspicious-subprocess-import]
import tempfile
import time
import unittest
from pathlib import Path
from typing import Any
from unittest import mock

from .test_integration import HARNESS, arguments


class CancellationTests(unittest.TestCase):
  def setUp(self) -> None:
    self.temporary = tempfile.TemporaryDirectory()
    self.addCleanup(self.temporary.cleanup)
    self.root = Path(self.temporary.name)

  # The CLI is loaded dynamically and its process resources are mocked.
  def sandbox(self, name: str) -> Any:  # ruff: ignore[any-type]
    with mock.patch.object(HARNESS.Sandbox, 'start_thread'):
      return HARNESS.Sandbox(time.monotonic() + 60, 512 * HARNESS.MIB, self.root / name)

  def test_signals_at_spawn_boundary_preserve_child_ownership(self) -> None:
    for number in (signal.SIGINT, signal.SIGTERM):
      with self.subTest(number=number), mock.patch.object(
        HARNESS,
        'CANCELLED_SIGNAL',
        0,
        create=True,
      ):
        sandbox = self.sandbox(f'spawn-{number}')
        proc = mock.Mock()
        proc.poll.return_value = None
        proc.wait.return_value = 0

        def spawn(
          *_args: object,
          number: int = number,
          proc: mock.Mock = proc,
          **_kwargs: object,
        ) -> mock.Mock:
          HARNESS.interrupt(number, None)
          return proc

        with mock.patch.object(HARNESS.subprocess, 'Popen', side_effect=spawn):
          try:
            with self.assertRaises(RuntimeError):
              sandbox.launch('server', Path('server'), Path('config'), self.root)
          except KeyboardInterrupt:
            self.fail('a signal interrupted child registration')
          finally:
            sandbox.close()
        proc.terminate.assert_called()
        proc.wait.assert_called_once_with(timeout=2)
        proc.stdout.close.assert_called_once_with()

  def test_signals_during_cleanup_do_not_interrupt_teardown(self) -> None:
    for number in (signal.SIGINT, signal.SIGTERM):
      for stage in ('socket', 'terminate', 'wait', 'kill', 'join'):
        with self.subTest(number=number, stage=stage), mock.patch.object(
          HARNESS,
          'CANCELLED_SIGNAL',
          0,
          create=True,
        ):
          sandbox = self.sandbox(f'cleanup-{number}-{stage}')
          proc = mock.Mock()
          proc.poll.return_value = None
          proc.wait.return_value = 0
          sandbox.processes['server'] = proc
          sock = sandbox.register(mock.Mock())
          thread = mock.Mock()
          thread.is_alive.return_value = False
          sandbox.threads.append(thread)

          def cancel(
            *_args: object,
            number: int = number,
            **_kwargs: object,
          ) -> None:
            HARNESS.interrupt(number, None)

          actions = {
            'socket': sock.shutdown,
            'terminate': proc.terminate,
            'wait': proc.wait,
            'kill': proc.kill,
            'join': thread.join,
          }
          if stage == 'kill':
            proc.wait.side_effect = [subprocess.TimeoutExpired('xray', 2), 0]
          actions[stage].side_effect = cancel
          try:
            sandbox.close()
          except KeyboardInterrupt:
            self.fail(f'a signal interrupted cleanup at {stage}')
          sock.close.assert_called_once_with()
          proc.terminate.assert_called_once_with()
          self.assertGreaterEqual(proc.wait.call_count, 1)
          proc.stdout.close.assert_called_once_with()
          thread.join.assert_called_once()

  def test_watchdog_stop_during_spawn_still_reaps_child(self) -> None:
    sandbox = self.sandbox('watchdog')
    proc = mock.Mock()
    proc.poll.return_value = None
    proc.wait.return_value = 0

    def spawn(*_args: object, **_kwargs: object) -> mock.Mock:
      sandbox.abort('watchdog')
      return proc

    with contextlib.ExitStack() as stack:
      stack.enter_context(
        mock.patch.object(HARNESS.subprocess, 'Popen', side_effect=spawn),
      )
      stack.enter_context(self.assertRaises(RuntimeError))
      sandbox.launch('server', Path('server'), Path('config'), self.root)
    sandbox.close()
    proc.terminate.assert_called_once_with()
    proc.wait.assert_called_once_with(timeout=2)

  def test_cancellation_after_header_never_reports_success(self) -> None:
    for number in (signal.SIGINT, signal.SIGTERM):
      with self.subTest(number=number), tempfile.TemporaryDirectory() as temporary:

        def cancel(*_args: object, number: int = number) -> None:
          HARNESS.interrupt(number, None)

        output = Path(temporary) / 'output'
        with contextlib.ExitStack() as stack:
          stack.enter_context(
            mock.patch.object(HARNESS, 'CANCELLED_SIGNAL', 0, create=True),
          )
          stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
          stack.enter_context(mock.patch.object(Path, 'is_file', return_value=True))
          stack.enter_context(mock.patch.object(HARNESS.os, 'access', return_value=True))
          stack.enter_context(
            mock.patch.object(HARNESS, 'digest_file', side_effect=[
              '1' * 64,
              '2' * 64,
            ]),
          )
          stack.enter_context(
            mock.patch.object(HARNESS, 'run_header', side_effect=cancel),
          )
          status = HARNESS.main(arguments(output))
        report = json.loads((output / 'report.json').read_text(encoding='utf-8'))
        self.assertEqual(status, 1)
        self.assertEqual(report['status'], 'failed')
        self.assertIn('signal', report['error'])


if __name__ == '__main__':
  unittest.main()
