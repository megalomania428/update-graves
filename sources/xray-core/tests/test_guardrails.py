# Unittest discovery and assertions match the existing harness self-tests.
# cspell:ignore inflight
# ruff: file-ignore[pytest-unittest-assertion]
# ruff: file-ignore[pytest-unittest-raises-assertion]
from __future__ import annotations

import contextlib
import http.client
import io
import signal
import tempfile
import threading
import time
import unittest
from pathlib import Path
from typing import TYPE_CHECKING, Any, cast
from unittest import mock

from .test_integration import (
  HARNESS,
  HEAP,
  arguments,
  header_sockets,
  mock_delivered_transfer,
  mock_header_runtime,
  profile,
)

if TYPE_CHECKING:
  from collections.abc import Callable, Mapping


class LiveStackGuardrailTests(unittest.TestCase):
  def setUp(self) -> None:
    self.temporary = tempfile.TemporaryDirectory()
    self.addCleanup(self.temporary.cleanup)
    with mock.patch.object(HARNESS.Sandbox, 'start_thread'):
      self.sandbox = HARNESS.Sandbox(
        time.monotonic() + 60,
        512 * HARNESS.MIB,
        Path(self.temporary.name) / 'profiles',
      )
    self.addCleanup(self.sandbox.close)
    process = mock.Mock()
    process.poll.return_value = None
    self.sandbox.processes['server'] = process

  def sample(self, stacks: bytes, symbols: Mapping[str, bytes | Exception]) -> list[str]:
    requests: list[str] = []

    def fetch(_port: int, url: str) -> bytes:
      requests.append(url)
      if url.startswith('/debug/pprof/heap?'):
        return HEAP
      if url.startswith('/debug/pprof/goroutine?'):
        return stacks
      result = symbols[url]
      if isinstance(result, Exception):
        raise result
      return result

    with mock.patch.object(self.sandbox, 'fetch_profile', side_effect=fetch), \
        mock.patch.object(self.sandbox, 'observe_rss', return_value=1234):
      self.last_sample = self.sandbox.sample(1234, 'test')
    return requests

  def test_depth_truncated_leaf_and_false_terminal_witness_fail_closed(self) -> None:
    leaf = (
      b'goroutine profile: total 1\n1 @ 0x10\n'
      b'# 0xf time.Sleep+0x1 /time.go:1\n\n'
    )
    false_witness = (
      b'goroutine profile: total 2\n1 @ 0x10 0x30\n'
      b'# 0xf time.Sleep+0x1 /time.go:1\n\n1 @ 0x30\n\n'
    )
    for stacks, terminal in ((leaf, '0xf'), (false_witness, '0x2f')):
      symbols = {
        f'/debug/pprof/symbol?{terminal}':
          (f'num_symbols: 1\n{terminal} time.Sleep\n'.encode()),
      }
      with self.subTest(stacks=stacks), self.assertRaises(RuntimeError):
        self.sample(stacks, symbols)

  def test_live_resolver_accepts_labels_goexit_only_and_caches_all_roots(self) -> None:
    stacks = (
      b'goroutine profile: total 4\n'
      b'2 @ 0x10 0x20\n# labels: {"tag":"ready"}\n'
      b'# 0xf github.com/xtls/xray-core/transport/internet/'
      b'kcp.(*Updater).run+0x1 /file.go:3\n\n'
      b'1 @ 0x20\n# labels: {"tag":"foo/kcp.(*Updater).run+0x1"}\n\n'
      b'1 @ 0x40\n\n'
    )
    symbols = {
      '/debug/pprof/symbol?0x1f': b'num_symbols: 1\n0x1f runtime.goexit\n',
      '/debug/pprof/symbol?0x3f': b'num_symbols: 1\n0x3f runtime.goexit\n',
    }
    first = self.sample(stacks, symbols)
    second = self.sample(stacks, symbols)
    self.assertEqual(self.last_sample['goroutines'], 4)
    self.assertEqual(self.last_sample['updater_goroutines'], 2)
    self.assertEqual(first.count('/debug/pprof/symbol?0x1f'), 1)
    self.assertEqual(first.count('/debug/pprof/symbol?0x3f'), 1)
    self.assertFalse(any('/symbol?' in url for url in second))

  def test_symbol_failure_or_truncation_cannot_establish_a_root(self) -> None:
    stacks = (
      b'goroutine profile: total 1\n1 @ 0x10 0x20\n'
      b'# 0xf time.Sleep+0x1 /time.go:1\n\n'
    )
    endpoint = '/debug/pprof/symbol?0x1f'
    responses: list[bytes | Exception] = [
      OSError('symbol endpoint unavailable'),
      http.client.IncompleteRead(b'num_symbols: 1'),
      RuntimeError('symbol HTTP status 500'),
      b'',
      b'num_symbols: 1\n',
      b'num_symbols: 1\n0x1f runtime.goexit',
      b'num_symbols: 1\n0x1e runtime.goexit\n',
      b'num_symbols: 1\n0x1f runtime.goexit.fake\n',
      b'num_symbols: 1\n0x1f runtime.goexit\ntrailing garbage\n',
    ]
    for response in responses:
      with self.subTest(response=response), \
          self.assertRaises((OSError, RuntimeError, http.client.HTTPException)):
        self.sample(stacks, {
          endpoint: response,
        })
    self.sample(stacks, {
      endpoint: b'num_symbols: 1\n0x1f runtime.goexit\n',
    })
    self.assertEqual(self.last_sample['updater_goroutines'], 0)

  def test_all_groups_need_their_own_confirmed_root(self) -> None:
    stacks = (
      b'goroutine profile: total 2\n'
      b'1 @ 0x10 0x20\n# 0xf time.Sleep+0x1 /time.go:1\n\n'
      b'1 @ 0x11 0x30\n# 0x10 time.Sleep+0x1 /time.go:1\n\n'
    )
    symbols = {
      '/debug/pprof/symbol?0x1f': b'num_symbols: 1\n0x1f runtime.goexit\n',
      '/debug/pprof/symbol?0x2f': b'num_symbols: 1\n0x2f time.Sleep\n',
    }
    with self.assertRaises(RuntimeError):
      self.sample(stacks, symbols)

  def test_truncated_profile_text_is_rejected_even_with_a_valid_terminal(self) -> None:
    stacks = (
      b'goroutine profile: total 1\n1 @ 0x10 0x20\n'
      b'# 0xf time.Sleep+0x1 /time.go:1\n'
    )
    symbols = {
      '/debug/pprof/symbol?0x1f': b'num_symbols: 1\n0x1f runtime.goexit\n',
    }
    with self.assertRaises(RuntimeError):
      self.sample(stacks, symbols)

  def test_http_content_length_truncation_cannot_hide_behind_valid_data(self) -> None:
    body = b'num_symbols: 1\n0x1f runtime.goexit\n'
    raw = b'HTTP/1.1 200 OK\r\nContent-Length: ' + str(len(body) + 10).encode('ascii')
    sock = mock.Mock()
    sock.makefile.return_value = io.BytesIO(raw + b'\r\n\r\n' + body)
    response = http.client.HTTPResponse(sock)
    response.begin()
    self.addCleanup(response.close)
    connection = mock.Mock()
    connection.getresponse.return_value = response
    http_patch = mock.patch.object(
      HARNESS.http.client,
      'HTTPConnection',
      return_value=connection,
    )
    with http_patch, self.assertRaisesRegex(RuntimeError, 'truncated|incomplete'):
      self.sandbox.fetch_profile(1234, '/debug/pprof/symbol?0x1f')
    connection.close.assert_called_once_with()


class BarrierGuardrailTests(unittest.TestCase):
  def test_signals_and_timeout_release_ready_workers_and_keep_reason(self) -> None:
    for failure in ('signal', 'timeout'):
      for all_ready in ((False, True) if failure == 'signal' else (False, )):
        for number in ((signal.SIGINT, signal.SIGTERM) if failure == 'signal' else (0, )):
          with self.subTest(failure=failure, all_ready=all_ready, number=number):
            self.check_failure(failure, all_ready=all_ready, number=number)

  # The test coordinates the real waiters and injects the failure on the main thread.
  def check_failure(  # ruff: ignore[complex-structure, too-many-statements]
    self, failure: str, *, all_ready: bool, number: int,
  ) -> None:
    with tempfile.TemporaryDirectory() as temporary, \
        mock.patch.object(HARNESS, 'CANCELLED_SIGNAL', 0, create=True):
      with mock.patch.object(HARNESS.Sandbox, 'start_thread'):
        sandbox = HARNESS.Sandbox(
          time.monotonic() + 60,
          512 * HARNESS.MIB,
          Path(temporary) / 'profiles',
        )
      transfer = HARNESS.Transfer(sandbox, mock.Mock(), 1, 'upload', [1], 1, 1)
      release = threading.Event()
      jumped = threading.Event()
      main_thread = threading.current_thread()
      real_monotonic = time.monotonic
      original_rendezvous = transfer.rendezvous

      def rendezvous() -> None:
        if all_ready and threading.current_thread() is main_thread:
          HARNESS.interrupt(number, None)
          sandbox.check()
        original_rendezvous()

      def endpoint() -> None:
        transfer.rendezvous()

      def accept() -> None:
        transfer.spawn(endpoint)

      def client(_flow: int) -> None:
        if not all_ready:
          release.wait(2)
        transfer.rendezvous()

      def sleep(_seconds: float) -> None:
        deadline = real_monotonic() + 2
        target = 2 if all_ready else 1
        while transfer.barrier.n_waiting < target and real_monotonic() < deadline:
          time.sleep(0.001)
        if transfer.barrier.n_waiting < target:
          msg = 'test workers did not reach the barrier'
          raise RuntimeError(msg)
        if not all_ready:
          if failure == 'signal':
            HARNESS.interrupt(number, None)
            sandbox.check()
          jumped.set()

      clock = mock.Mock()
      clock.monotonic.side_effect = lambda: real_monotonic(
      ) + (11 if jumped.is_set() and threading.current_thread() is main_thread else 0)
      transfer.accept = accept
      transfer.client = client
      transfer.rendezvous = rendezvous
      reason = f'signal {number}' if failure == 'signal' else 'connections did not reach'
      try:
        with mock.patch.object(HARNESS, 'time', clock), \
            mock.patch.object(sandbox, 'sleep', side_effect=sleep), \
            self.assertRaisesRegex((RuntimeError, TimeoutError), reason):
          transfer.run()
        release.set()
        for thread in transfer.threads:
          thread.join(timeout=0.2)
        self.assertTrue(all(not thread.is_alive() for thread in transfer.threads))
        self.assertIn(reason, sandbox.error or '')
      finally:
        release.set()
        transfer.barrier.abort()
        for thread in transfer.threads:
          thread.join(timeout=2)
        sandbox.close()


class ReconnectHeapGuardrailTests(unittest.TestCase):
  def test_mid_churn_and_final_breaches_fail_before_clean_drain(self) -> None:
    for breach, count in (('in-flight', 8), ('middle', 8), ('final', 8), ('final', 1)):
      with self.subTest(breach=breach, count=count):
        self.check_reconnect(breach, count)

  def test_bounded_reconnect_samples_and_clean_drain_pass(self) -> None:
    for count in (1, 2, 8, 120):
      with self.subTest(count=count):
        self.check_reconnect('none', count)

  def test_short_and_slow_reconnects_sample_without_a_minimum(self) -> None:
    for completion, expected in ((0.1, 0), (0.7, 0), (4.2, 2)):
      with self.subTest(completion=completion):
        self.check_transfer_samples(completion, expected)

  def check_transfer_samples(self, completion: float, expected: int) -> None:
    clock = mock.Mock()
    clock.seconds = 0.0
    clock.monotonic.side_effect = lambda: clock.seconds
    sandbox = mock.Mock(deadline=60)
    checked: list[dict[str, Any]] = []

    def sleep(seconds: float) -> None:
      clock.seconds += seconds

    sandbox.sleep.side_effect = sleep
    sandbox.sample.side_effect = lambda _port, point: profile(point)
    with mock.patch.object(HARNESS, 'time', clock):
      transfer = HARNESS.Transfer(
        sandbox,
        mock.Mock(),
        1,
        'upload',
        [32768],
        250000,
        1,
        1,
        sample_check=checked.append,
        require_samples=False,
        sample_interval=2,
      )
      mock_delivered_transfer(transfer, sandbox, clock, completion, 32768)
      transfer.run()
    self.assertEqual(len(transfer.samples), expected)
    self.assertEqual(checked, transfer.samples)

  # The report and failures are checked against the same mocked header lifecycle.
  def check_reconnect(  # ruff: ignore[too-many-statements]
    self, breach: str, count: int,
  ) -> None:
    with tempfile.TemporaryDirectory() as temporary:
      args = HARNESS.parse_args([
        *arguments(temporary),
        '--directions',
        'upload',
        '--reconnect',
        str(count),
      ])
      report: dict[str, Any] = {}
      sockets = header_sockets()

      def sample(_sandbox: object, _port: int, point: str) -> dict[str, Any]:
        heap = 1000
        if (breach == 'middle' and point.startswith('reconnect-steady-')
            ) or (breach == 'final' and point == 'after-reconnect'):
          heap += 32 * HARNESS.MIB + 1
        return profile(point, heap=heap)

      def make_transfer(*constructor: object, **options: object) -> mock.Mock:
        transfer = mock.Mock()
        transfer.samples = []

        def run() -> dict[str, Any]:
          if breach == 'in-flight' and options.get('sample_check'):
            self.assertEqual(options['sample_interval'], 2)
            steady = profile('steady-1', heap=1000 + 32 * HARNESS.MIB + 1)
            transfer.samples.append(steady)
            callback = cast('Callable[[dict[str, Any]], None]', options['sample_check'])
            callback(steady)
          return {
            'bytes': sum(cast('list[int]', constructor[4])),
            'verified_mbps': args.rate_mbps,
          }

        transfer.run.side_effect = run
        return transfer

      with contextlib.ExitStack() as stack:
        mock_header_runtime(stack, sample)
        stack.enter_context(mock.patch.object(HARNESS, 'reserve', side_effect=sockets))
        stack.enter_context(mock.patch.object(HARNESS, 'wait_for_socks'))
        transfer_patch = mock.patch.object(HARNESS, 'Transfer', side_effect=make_transfer)
        stack.enter_context(transfer_patch)
        metrics = mock.patch.object(
          HARNESS,
          'wait_for_metrics',
          return_value=profile('initial'),
        )
        stack.enter_context(metrics)
        if breach != 'none':
          expected_error = self.assertRaisesRegex(RuntimeError, 'profile checks failed')
          stack.enter_context(expected_error)
        binaries = {
          'server': Path('server'),
          'client': Path('client'),
        }
        HARNESS.run_header(args, 'srtp', binaries, time.monotonic() + 60, report)
      reconnect = report['reconnect']
      checked = [
        item for item in reconnect['samples']
        if item['point'].startswith('reconnect-steady-')
      ]
      if breach == 'in-flight':
        inflight = next(
          item for item in reconnect['samples'] if item['point'] == 'steady-1'
        )
        self.assertFalse(inflight['checks']['heap_bytes']['passed'])
        self.assertEqual(reconnect['connections'], 0)
      else:
        self.assertTrue(all('heap_bytes' in item['checks'] for item in checked))
        if breach == 'middle':
          self.assertTrue(checked)
          self.assertLess(reconnect['connections'], args.reconnect)
          self.assertFalse(checked[-1]['checks']['heap_bytes']['passed'])
        else:
          interval = max(1, min(10, count // 4))
          points = [
            f'reconnect-steady-{index}' for index in range(interval, count, interval)
          ]
          self.assertEqual([item['point'] for item in checked], points)
          self.assertEqual(reconnect['connections'], args.reconnect)
          final = next(
            item for item in reconnect['samples'] if item['point'] == 'after-reconnect'
          )
          self.assertEqual(final['checks']['heap_bytes']['passed'], breach == 'none')
      clean = profile('after-drain')
      HARNESS.check_profile(clean, report['limits'], 'drained')
      self.assertTrue(clean['checks']['heap_bytes']['passed'])
      if breach == 'none':
        self.assertEqual(reconnect['bytes'], args.reconnect * 32768)
        self.assertEqual(reconnect['samples'][-1]['point'], 'after-drain')
        self.assertTrue(reconnect['samples'][-1]['checks']['heap_bytes']['passed'])
