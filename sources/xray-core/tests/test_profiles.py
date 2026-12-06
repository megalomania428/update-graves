# Unittest discovery and assertions match the existing harness self-tests.
# ruff: file-ignore[pytest-unittest-assertion]
# ruff: file-ignore[pytest-unittest-raises-assertion]
from __future__ import annotations

import unittest

from .test_integration import HARNESS, HEAP


class RuntimeOnlyProfileTests(unittest.TestCase):
  def test_elided_exit_frame_keeps_counts_and_updater_detection(self) -> None:
    stacks = (
      b'goroutine profile: total 4\n'
      b'2 @ 0x10 0x20\n'
      b'# 0x10 github.com/xtls/xray-core/transport/internet/'
      b'kcp.(*Updater).run+0x1 /file.go:3\n\n'
      b'1 @ 0x30 0x20\n'
      b'# 0x30 runtime/pprof.writeGoroutine+0x1 /pprof.go:4\n\n'
      b'1 @ 0x20\n\n'
    )
    parsed = HARNESS.parse_profiles(HEAP, stacks)
    self.assertEqual(parsed['goroutines'], 4)
    self.assertEqual(parsed['updater_goroutines'], 2)

  def test_unresolved_application_stacks_are_still_rejected(self) -> None:
    framed = (
      b'goroutine profile: total 2\n'
      b'1 @ 0x10 0x20\n'
      b'# 0x10 runtime/pprof.writeGoroutine+0x1 /pprof.go:4\n\n'
    )
    for unresolved in (b'1 @ 0x30\n', b'1 @ 0x30 0x20\n', b'1 @\n'):
      with self.subTest(unresolved=unresolved), self.assertRaises(RuntimeError):
        HARNESS.parse_profiles(HEAP, framed + unresolved)


if __name__ == '__main__':
  unittest.main()
