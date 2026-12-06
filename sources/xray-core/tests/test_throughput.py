# The method skeleton is generated from the throughput policy implementation.
# ruff: file-ignore[pytest-unittest-assertion]
# ruff: file-ignore[pytest-unittest-raises-assertion]
from __future__ import annotations

import unittest
from typing import Any

from .test_integration import HARNESS, arguments


class ThroughputTests(unittest.TestCase):
  def test_check_throughput(self) -> None:
    for report_only in (False, True):
      flags = ['--rtt-throughput-report-only'] if report_only else []
      args = HARNESS.parse_args([
        *arguments(),
        '--rtt-ms',
        '50',
        '--parallel',
        '1',
        '--reconnect',
        '0',
        '--min-rate-ratio',
        '0.92',
        *flags,
      ])
      for rate, within_target in ((44, False), (88, True), (100, False)):
        with self.subTest(report_only=report_only, rate=rate):
          case: dict[str, Any] = {
            'verified_mbps': rate,
          }
          if not report_only and not within_target:
            with self.assertRaisesRegex(RuntimeError, 'verified rate'):
              HARNESS.check_throughput(args, case, 'srtp', 'upload')
          else:
            HARNESS.check_throughput(args, case, 'srtp', 'upload')
          self.assertEqual(case['verified_mbps'], rate)
          self.assertEqual(case['throughput']['required'], not report_only)
          self.assertEqual(case['throughput']['within_target'], within_target)
          self.assertAlmostEqual(case['throughput']['minimum_mbps'], 80.96)
          self.assertAlmostEqual(case['throughput']['maximum_mbps'], 92.4)


if __name__ == '__main__':
  unittest.main()
