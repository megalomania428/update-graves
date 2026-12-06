# Unittest discovery and assertions match the existing harness self-tests.

# ruff: file-ignore[pytest-unittest-assertion]
# ruff: file-ignore[pytest-unittest-raises-assertion]
from __future__ import annotations

import contextlib
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

from .test_integration import (
  HARNESS,
  arguments,
  header_sockets,
  mock_header_runtime,
  profile,
)

NOMINAL_DURATION = 12
ACTUAL_DURATION = 18


class TailHeapTests(unittest.TestCase):
  def test_after_transfer_heap_is_checked_before_successful_drain(self) -> None:
    for direction in ('upload', 'download'):
      for pause in (0, 8):
        with self.subTest(direction=direction, pause=pause):
          self.check_after_transfer(direction, pause)

  def check_after_transfer(self, direction: str, pause: int) -> None:
    with tempfile.TemporaryDirectory() as temporary:
      args = HARNESS.parse_args([
        *arguments(temporary),
        '--directions',
        direction,
        '--reconnect',
        '0',
        '--pause-reader',
        str(pause),
      ])
      sockets = header_sockets()

      def sample(_sandbox: object, _port: int, point: str) -> dict[str, int | str]:
        heap = 1000
        if point == 'after-transfer':
          heap += 32 * HARNESS.MIB + 1
        return profile(point, heap=heap)

      transfer = mock.Mock()
      transfer.samples = []
      transfer.run.return_value = {
        'bytes': args.case_bytes,
        'verified_mbps': args.rate_mbps,
      }
      with contextlib.ExitStack() as stack:
        mock_header_runtime(stack, sample)
        stack.enter_context(mock.patch.object(HARNESS, 'reserve', side_effect=sockets))
        stack.enter_context(mock.patch.object(HARNESS, 'wait_for_socks'))
        stack.enter_context(mock.patch.object(HARNESS, 'Transfer', return_value=transfer))
        stack.enter_context(
          mock.patch.object(
            HARNESS,
            'wait_for_metrics',
            return_value=profile('initial'),
          ),
        )
        with self.assertRaisesRegex(RuntimeError, 'profile checks failed'):
          HARNESS.run_header(
            args,
            'srtp',
            {
              'server': Path('server'),
              'client': Path('client'),
            },
            time.monotonic() + 60,
            {},
          )

  def test_sampling_continues_beyond_nominal_transfer_duration(self) -> None:
    clock = mock.Mock()
    clock.seconds = 0.0
    clock.monotonic.side_effect = lambda: clock.seconds
    sandbox = mock.Mock()
    sandbox.deadline = 60

    def sleep(seconds: float) -> None:
      clock.seconds += seconds

    sandbox.sleep.side_effect = sleep
    # No worker runs, and the shared standard-library clock remains unchanged.
    with mock.patch.object(HARNESS, 'time', clock):
      transfer = HARNESS.Transfer(
        sandbox,
        mock.Mock(),
        1,
        'upload',
        [132000000],
        11000000,
        NOMINAL_DURATION,
        1,
      )
      transfer.spawn = mock.Mock()
      transfer.rendezvous = mock.Mock()
      transfer.barrier = mock.Mock(n_waiting=2)

      def check() -> None:
        if clock.seconds >= ACTUAL_DURATION:
          transfer.sent[0] = {
            'bytes': 132000000,
            'sha256': 'verified',
          }
          transfer.received[0] = {
            'bytes': 132000000,
            'sha256': 'verified',
            'end': clock.seconds,
          }

      sandbox.check.side_effect = check

      def sample(_port: int, point: str) -> dict[str, int | str | float]:
        result = profile(point)
        result['elapsed_seconds'] = clock.seconds
        return result

      sandbox.sample.side_effect = sample
      transfer.run()
    self.assertTrue(
      any(sample['elapsed_seconds'] >= NOMINAL_DURATION for sample in transfer.samples),
    )


if __name__ == '__main__':
  unittest.main()
