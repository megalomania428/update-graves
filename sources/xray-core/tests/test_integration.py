# Standard-library assertions remain effective when Python optimization is enabled.
# ruff: file-ignore[pytest-unittest-assertion]
# ruff: file-ignore[pytest-unittest-raises-assertion]
from __future__ import annotations

import contextlib
import hashlib
import importlib.util
import io
import json
import signal
import socket

# TimeoutExpired models subprocess cleanup races.
import subprocess  # nosec B404  # ruff: ignore[suspicious-subprocess-import]
import tempfile
import time
import unittest
from itertools import product
from pathlib import Path
from typing import TYPE_CHECKING, Any, Callable, Protocol, cast
from unittest import mock

if TYPE_CHECKING:
  from importlib.machinery import ModuleSpec, SourceFileLoader
  from threading import Barrier

SCRIPT = Path(__file__).resolve().parents[1] / 'scripts' / 'check-mkcp.py'
SPEC = cast('ModuleSpec', importlib.util.spec_from_file_location('check_mkcp', SCRIPT))
HARNESS = importlib.util.module_from_spec(SPEC)
cast('SourceFileLoader', SPEC.loader).exec_module(HARNESS)
CLIENT_HASH = '2' * 64
SERVER_HASH = '1' * 64
HEAP = b'heap profile\n# HeapAlloc = 1000\n'
STACKS = (
  b'goroutine profile: total 3\n'
  b'2 @ 0x1\n# 0x1 github.com/xtls/xray-core/transport/internet/'
  b'kcp.(*Updater).run+0x1 /file.go:3\n\n'
  b'1 @ 0x2\n# 0x2 runtime.main+0x1 /runtime.go:4\n'
)


def arguments(output_dir: str | Path = 'output') -> list[str]:
  return [
    '--server',
    'server',
    '--client',
    'client',
    '--expect-client-sha256',
    CLIENT_HASH,
    '--output-dir',
    str(output_dir),
  ]


def profile(
  point: str,
  heap: int = 1000,
  goroutines: int = 10,
  updaters: int = 0,
) -> dict[str, Any]:
  return {
    'point': point,
    'server_heap_alloc_bytes_after_gc': heap,
    'goroutines': goroutines,
    'updater_goroutines': updaters,
  }


def header_sockets() -> list[mock.Mock]:
  sockets = [mock.Mock() for _ in range(4)]
  for index, sock in enumerate(sockets):
    sock.getsockname.return_value = (HARNESS.HOST, 10000 + index)
  return sockets


def mock_header_runtime(
  stack: contextlib.ExitStack,
  sample: Callable[..., dict[str, Any]],
) -> None:
  for name in ('start_thread', 'launch', 'sleep'):
    stack.enter_context(mock.patch.object(HARNESS.Sandbox, name))
  stack.enter_context(mock.patch.object(HARNESS.Sandbox, 'sample', new=sample))


class TransferWorkers(Protocol):
  spawn: Callable[..., None]
  rendezvous: Callable[..., None]
  barrier: Barrier
  sent: dict[int, dict[str, Any]]
  received: dict[int, dict[str, Any]]


def mock_delivered_transfer(
  transfer: TransferWorkers,
  sandbox: mock.Mock,
  clock: mock.Mock,
  completion: float,
  size: int,
) -> None:
  transfer.spawn = mock.Mock()
  transfer.rendezvous = mock.Mock()
  transfer.barrier = mock.Mock(n_waiting=2)

  def check() -> None:
    if clock.seconds >= completion:
      transfer.sent[0] = {
        'bytes': size,
        'sha256': 'verified',
      }
      transfer.received[0] = {
        'bytes': size,
        'sha256': 'verified',
        'end': clock.seconds,
      }

  sandbox.check.side_effect = check


class ArgumentTests(unittest.TestCase):
  def test_defaults_and_exact_byte_partition(self) -> None:
    args = HARNESS.parse_args(arguments())
    self.assertEqual(args.duration, 12)
    self.assertEqual(args.case_bytes, 132000000)
    self.assertEqual(args.parallel, 3)
    self.assertEqual(args.rss_mib, 512)
    self.assertEqual(args.drained_heap_budget_mib, 4)
    self.assertEqual(args.steady_heap_budget_mib, 32)
    self.assertEqual(args.drained_goroutine_budget, 4)
    self.assertFalse(args.rtt_throughput_report_only)
    args = HARNESS.parse_args([
      *arguments(),
      '--bytes-per-case',
      '500003',
      '--rate-mbps',
      '1',
      '--parallel',
      '3',
    ])
    self.assertEqual(args.case_bytes, 500003)
    self.assertAlmostEqual(args.duration, 4.000024)
    sizes = HARNESS.partition_bytes(args.case_bytes, 3)
    self.assertEqual(sizes, [166668, 166668, 166667])

  def test_generated_argument_validation_cases(self) -> None:
    cases = [
      ['--expect-client-sha256', 'not-a-digest'],
      ['--reference-server'],
      ['--root', 'old-root'],
      ['--headers', 'srtp', 'srtp'],
      ['--directions', 'upload', 'upload'],
      ['--parallel', '0'],
      ['--rate-mbps', 'nan'],
      ['--duration', 'nan'],
      ['--drain', 'inf'],
      ['--rtt-ms', '50'],
      ['--rtt-ms', '50', '--parallel', '1'],
      ['--rtt-throughput-report-only'],
      ['--bytes-per-case', '0'],
      ['--bytes-per-case', '499999', '--rate-mbps', '1'],
      ['--bytes-per-case', '75000001', '--rate-mbps', '1'],
      ['--bytes-per-case', '500000', '--rate-mbps', '1', '--duration', '4'],
      ['--drained-heap-budget-mib', '33'],
      ['--steady-heap-budget-mib', '129'],
      ['--drained-goroutine-budget', '17'],
      ['--rss-mib', '1025'],
    ]
    for case in cases:
      with self.subTest(case=case), contextlib.redirect_stderr(io.StringIO()):
        with self.assertRaises(SystemExit) as caught:
          HARNESS.parse_args(arguments() + case)
        self.assertNotEqual(caught.exception.code, 0)

  def test_required_arguments_and_valid_relay(self) -> None:
    for missing in ('--server', '--client', '--expect-client-sha256', '--output-dir'):
      base = arguments()
      index = base.index(missing)
      del base[index:index + 2]
      with self.subTest(missing=missing), contextlib.redirect_stderr(io.StringIO()), \
          self.assertRaises(SystemExit):
        HARNESS.parse_args(base)
    args = HARNESS.parse_args([
      *arguments(),
      '--rtt-ms',
      '50',
      '--parallel',
      '1',
      '--reconnect',
      '0',
    ])
    self.assertEqual(args.rtt_ms, 50)
    self.assertFalse(args.rtt_throughput_report_only)
    args = HARNESS.parse_args([
      *arguments(),
      '--rtt-ms',
      '100',
      '--parallel',
      '1',
      '--reconnect',
      '0',
      '--rtt-throughput-report-only',
    ])
    self.assertTrue(args.rtt_throughput_report_only)

  def test_generated_partition_cases(self) -> None:
    cases = [
      (9, 3, [3, 3, 3]),
      (11, 3, [4, 4, 3]),
      (6, 6, [1, 1, 1, 1, 1, 1]),
      (17, 1, [17]),
    ]
    for total, flows, expected in cases:
      with self.subTest(total=total, flows=flows):
        sizes = HARNESS.partition_bytes(total, flows)
        self.assertEqual(sizes, expected)
        self.assertEqual(sum(sizes), total)
    for total, flows in ((0, 1), (2, 3), (10, 0), (10, -1)):
      with self.subTest(total=total, flows=flows), self.assertRaises(ValueError):
        HARNESS.partition_bytes(total, flows)


class TransferTests(unittest.TestCase):
  def test_generated_flow_payloads_are_streamed_and_exact(self) -> None:
    sandbox = mock.Mock()
    sandbox.deadline = time.monotonic() + 60
    sizes = HARNESS.partition_bytes(3 * HARNESS.CHUNK + 20, 3)
    transfer = HARNESS.Transfer(sandbox, mock.Mock(), 1, 'upload', sizes, 1000000, 4)
    transfer.start = time.monotonic()
    for flow, size in enumerate(sizes):
      blocks: list[bytes] = []

      def send(
        _sock: object,
        data: bytes,
        _sandbox: object,
        _deadline: float,
        *,
        captured: list[bytes] = blocks,
      ) -> None:
        captured.append(bytes(data))

      def receive(
        _sock: object,
        _size: int,
        _sandbox: object,
        _deadline: float,
        *,
        captured: list[bytes] = blocks,
      ) -> bytes:
        return hashlib.sha256(b''.join(captured)).digest()

      with self.subTest(flow=flow,
                        ), mock.patch.object(HARNESS, 'send_all', side_effect=send):
        with mock.patch.object(HARNESS, 'receive_exact', side_effect=receive):
          transfer.produce(mock.Mock(), flow)
        payload = b''.join(blocks[:-1])
        self.assertEqual(blocks[-1], b'\x06')
        self.assertEqual(len(payload), size)
        self.assertTrue(all(len(block) <= HARNESS.CHUNK for block in blocks[:-1]))
        self.assertEqual(transfer.sent[flow]['bytes'], size)
        digest = hashlib.sha256(payload).hexdigest()
        self.assertEqual(transfer.sent[flow]['sha256'], digest)
    self.assertEqual(sum(item['bytes'] for item in transfer.sent.values()), sum(sizes))

  def test_generated_nominal_and_late_sample_coverage(self) -> None:
    for completion, expected in ((8.5, None), (9.5, 3), (18.1, 6)):
      with self.subTest(completion=completion):
        self.check_sample_coverage(completion, expected)

  def check_sample_coverage(self, completion: float, expected: int | None) -> None:
    clock = mock.Mock()
    clock.seconds = 0.0
    sandbox = mock.Mock()
    sandbox.deadline = 60

    def sleep(seconds: float) -> None:
      clock.seconds += seconds

    sandbox.sleep.side_effect = sleep
    harness_time = mock.Mock()
    harness_time.monotonic.side_effect = lambda: clock.seconds
    with mock.patch.object(HARNESS, 'time', harness_time):
      transfer = HARNESS.Transfer(
        sandbox,
        mock.Mock(),
        1,
        'upload',
        [132000000],
        11000000,
        12,
        1,
      )
      mock_delivered_transfer(transfer, sandbox, clock, completion, 132000000)
      sandbox.sample.side_effect = lambda _port, point: profile(point)
      if expected is None:
        with self.assertRaisesRegex(RuntimeError, 'steady-state samples'):
          transfer.run()
      else:
        transfer.run()
        self.assertEqual(len(transfer.samples), expected)

  def test_receiver_limits_reads_and_verifies_digest(self) -> None:
    sandbox = mock.Mock()
    sandbox.deadline = time.monotonic() + 60
    payload = b'a' * HARNESS.CHUNK + b'xyz'
    transfer = HARNESS.Transfer(sandbox, mock.Mock(), 1, 'download', [len(payload)], 1, 4)
    sock = mock.Mock()
    sock.recv.side_effect = [payload[:HARNESS.CHUNK], payload[HARNESS.CHUNK:]]
    with mock.patch.object(HARNESS, 'send_all') as send, \
        mock.patch.object(HARNESS, 'receive_exact', return_value=b'\x06'):
      transfer.consume(sock, 0)
    self.assertEqual(sock.recv.call_args_list, [mock.call(HARNESS.CHUNK), mock.call(3)])
    self.assertEqual(send.call_args.args[1], hashlib.sha256(payload).digest())
    self.assertEqual(transfer.received[0]['bytes'], len(payload))


class ProfileTests(unittest.TestCase):
  def setUp(self) -> None:
    self.limits = {
      'steady_heap_bytes': 1200,
      'drained_heap_bytes': 1100,
      'drained_goroutines': 14,
      'drained_updater_goroutines': 0,
    }

  def test_grouped_updater_stacks_are_counted(self) -> None:
    result = HARNESS.parse_profiles(HEAP, STACKS)
    self.assertEqual(result['server_heap_alloc_bytes_after_gc'], 1000)
    self.assertEqual(result['goroutines'], 3)
    self.assertEqual(result['updater_goroutines'], 2)
    other = STACKS.replace(b'kcp.(*Updater).run', b'other.(*Updater).run')
    self.assertEqual(HARNESS.parse_profiles(HEAP, other)['updater_goroutines'], 0)

  def test_generated_malformed_profiles_are_rejected(self) -> None:
    cases = [
      (b'heap profile\n', STACKS),
      (HEAP, b'goroutine profile: total 0\n'),
      (HEAP, STACKS.replace(b'total 3', b'total 4')),
      (HEAP, STACKS.replace(b'1 @ 0x2', b'not a group')),
      (HEAP, b'goroutine profile: total 1\n1 @ 0x1\n'),
      (HEAP, b'not a profile'),
    ]
    for heap, stacks in cases:
      with self.subTest(heap=heap, stacks=stacks), self.assertRaises(RuntimeError):
        HARNESS.parse_profiles(heap, stacks)

  def test_generated_elided_terminal_pc_cases(self) -> None:
    witness = (
      b'2 @ 0x473f8e 0xf6b967 0x47c0e1\n'
      b'# 0xf6b966 github.com/xtls/xray-core/transport/internet/'
      b'kcp.(*Updater).run+0x166 /file.go:171\n\n'
    )
    partial = b'goroutine profile: total 3\n1 @ 0x47c0e1\n\n' + witness
    result = HARNESS.parse_profiles(HEAP, partial)
    self.assertEqual(result['goroutines'], 3)
    self.assertEqual(result['updater_goroutines'], 2)
    malformed = (
      b'1 @ 0x47c0e1 garbage\n',
      b'1 @ 0x47c0e1\n# invalid frame\n',
      b'1 @ 0x111 0x47c0e1\n',
      b'1 @ 0x111\n',
      b'1 @\n',
    )
    for group in malformed:
      with self.subTest(group=group), self.assertRaises(RuntimeError):
        HARNESS.parse_profiles(HEAP, b'goroutine profile: total 3\n' + witness + group)
    symbolized_terminal = (
      b'goroutine profile: total 2\n1 @ 0x20\n'
      b'# 0x1f runtime.main+0x1 /file.go:3\n\n1 @ 0x20\n'
    )
    with self.assertRaises(RuntimeError):
      HARNESS.parse_profiles(HEAP, symbolized_terminal)

  def test_generated_labeled_runtime_stacks(self) -> None:
    header = b'goroutine profile: total 3\n'
    empty = b'1 @ 0x20\n# labels: {"tag":"foo/kcp.(*Updater).run+0x1"}\n\n'
    witness = b'2 @ 0x10 0x20\n# labels: {"phase":"ready"}\n'
    witness += b'# 0x10 runtime.main+0x1 /file.go:3\n\n'
    result = HARNESS.parse_profiles(HEAP, header + empty + witness)
    self.assertEqual(result['goroutines'], 3)
    self.assertEqual(result['updater_goroutines'], 0)
    escaped = rb'{"nul":"\x00", "escape":"\n", "quote":"\"", "wide":"\u1234"}'
    for label in (b'{}', escaped):
      with self.subTest(label=label):
        labeled = b'1 @ 0x20\n# labels: ' + label + b'\n\n'
        self.assertEqual(HARNESS.parse_profiles(HEAP, header + labeled + witness), result)
    for label in (
      b'# labels: invalid\n',
      b'# labels: {"tag":broken}\n',
      b'# labels: {"tag":"\\z"}\n',
      b'# labels: {}\n# labels: {}\n',
    ):
      with self.subTest(label=label), self.assertRaises(RuntimeError):
        HARNESS.parse_profiles(HEAP, header + b'1 @ 0x20\n' + label + witness)

  def test_label_text_cannot_inflate_updater_count(self) -> None:
    stacks = (
      b'goroutine profile: total 1\n1 @ 0x10\n'
      b'# labels: {"tag":"foo/kcp.(*Updater).run+0x1"}\n'
      b'# 0x10 runtime.main+0x1 /file.go:3\n'
    )
    self.assertEqual(HARNESS.parse_profiles(HEAP, stacks)['updater_goroutines'], 0)

  def test_generated_threshold_boundaries(self) -> None:
    cases = [
      ('steady', profile('steady', heap=1200), True, 'heap_bytes'),
      ('steady', profile('steady', heap=1201), False, 'heap_bytes'),
      ('drained', profile('drained', heap=1100, goroutines=14), True, 'heap_bytes'),
      ('drained', profile('drained', heap=1101), False, 'heap_bytes'),
      ('drained', profile('drained', goroutines=15), False, 'goroutines'),
      ('drained', profile('drained', updaters=1), False, 'updater_goroutines'),
    ]
    for phase, sample, passed, name in cases:
      with self.subTest(phase=phase, sample=sample):
        if passed:
          HARNESS.check_profile(sample, self.limits, phase)
        else:
          with self.assertRaisesRegex(RuntimeError, name):
            HARNESS.check_profile(sample, self.limits, phase)
        self.assertEqual(sample['checks'][name]['passed'], passed)


class SandboxTests(unittest.TestCase):
  def setUp(self) -> None:
    self.temp = tempfile.TemporaryDirectory()
    self.addCleanup(self.temp.cleanup)
    self.root = Path(self.temp.name)
    with mock.patch.object(HARNESS.Sandbox, 'start_thread'):
      self.sandbox = HARNESS.Sandbox(
        time.monotonic() + 60,
        512 * HARNESS.MIB,
        self.root / 'profiles',
      )
    self.addCleanup(self.sandbox.close)

  def test_bind_failure_closes_new_socket(self) -> None:
    sock = mock.Mock()
    sock.bind.side_effect = OSError('bind failed')
    with mock.patch.object(HARNESS.socket, 'socket', return_value=sock), \
        self.assertRaisesRegex(OSError, 'bind failed'):
      HARNESS.reserve(socket.SOCK_STREAM)
    sock.close.assert_called_once_with()

  def test_stopped_registration_closes_new_socket(self) -> None:
    self.sandbox.stop.set()
    sock = mock.Mock()
    with self.assertRaisesRegex(RuntimeError, 'run stopped'):
      self.sandbox.register(sock)
    sock.close.assert_called_once_with()

  def test_cleanup_escalates_and_reaps_process(self) -> None:
    proc = mock.Mock()
    proc.poll.return_value = None
    proc.wait.side_effect = [subprocess.TimeoutExpired('xray', 2), 0]
    self.sandbox.processes['server'] = proc
    sock = self.sandbox.register(mock.Mock())
    self.sandbox.close()
    sock.shutdown.assert_called_once_with(socket.SHUT_RDWR)
    sock.close.assert_called_once_with()
    proc.terminate.assert_called_once_with()
    proc.kill.assert_called_once_with()
    self.assertEqual(proc.wait.call_count, 2)
    proc.stdout.close.assert_called_once_with()
    self.sandbox.close()
    proc.terminate.assert_called_once_with()

  def test_generated_exit_races_still_reap_processes(self) -> None:
    for race in ('terminate', 'kill'):
      with self.subTest(race=race), mock.patch.object(HARNESS.Sandbox, 'start_thread'):
        sandbox = HARNESS.Sandbox(
          time.monotonic() + 60,
          512 * HARNESS.MIB,
          self.root / f'profiles-{race}',
        )
        proc = mock.Mock()
        proc.poll.return_value = None
        if race == 'terminate':
          sandbox.error = 'watchdog'
          proc.terminate.side_effect = ProcessLookupError()
          proc.wait.return_value = 0
        else:
          proc.wait.side_effect = [subprocess.TimeoutExpired('xray', 2), 0]
          proc.kill.side_effect = ProcessLookupError()
        sandbox.processes['server'] = proc
        sandbox.close()
        self.assertEqual(proc.wait.call_count, 1 if race == 'terminate' else 2)
        proc.stdout.close.assert_called_once_with()

  def test_unobserved_process_exit_is_a_failure_and_is_reaped(self) -> None:
    proc = mock.Mock()
    proc.poll.return_value = 7
    proc.wait.return_value = 7
    self.sandbox.processes['server'] = proc
    with self.assertRaisesRegex(RuntimeError, 'server exited unexpectedly with status 7'):
      self.sandbox.close()
    proc.wait.assert_called_once_with(timeout=2)
    proc.stdout.close.assert_called_once_with()

  def test_generated_partial_cleanup_is_retryable(self) -> None:
    for stage in ('shutdown', 'socket-close', 'stdout-close'):
      with self.subTest(stage=stage), mock.patch.object(HARNESS.Sandbox, 'start_thread'):
        sandbox = HARNESS.Sandbox(
          time.monotonic() + 60,
          512 * HARNESS.MIB,
          self.root / f'partial-{stage}',
        )
        proc = mock.Mock()
        proc.poll.side_effect = [None, 0]
        proc.wait.return_value = 0
        sandbox.processes['server'] = proc
        sock = sandbox.register(mock.Mock())
        if stage == 'shutdown':
          sock.shutdown.side_effect = [RuntimeError('shutdown failed'), None]
        elif stage == 'socket-close':
          sock.close.side_effect = [OSError('close failed'), None]
        else:
          proc.stdout.close.side_effect = [RuntimeError('stdout failed'), None]
        with self.assertRaisesRegex(RuntimeError, 'failed'):
          sandbox.close()
        sandbox.close()
        self.assertEqual(sock.close.call_count, 2 if stage == 'socket-close' else 1)
        proc.wait.assert_called_with(timeout=2)
        expected = 2 if stage == 'stdout-close' else 1
        self.assertGreaterEqual(proc.stdout.close.call_count, expected)
        self.assertTrue(sandbox.closed)

  def test_launch_capture_failure_is_cleaned_up(self) -> None:
    proc = mock.Mock()
    proc.poll.return_value = None
    proc.wait.return_value = 0
    with mock.patch.object(HARNESS.subprocess, 'Popen', return_value=proc):
      thread_failure = mock.patch.object(
        self.sandbox,
        'start_thread',
        side_effect=RuntimeError('thread'),
      )
      with thread_failure, self.assertRaisesRegex(RuntimeError, 'thread'):
        self.sandbox.launch('server', Path('server'), Path('config'), self.root)
    self.sandbox.close()
    proc.terminate.assert_called_once_with()
    proc.wait.assert_called_once_with(timeout=2)
    proc.stdout.close.assert_called_once_with()

  def test_log_capture_is_bounded_and_exclusive(self) -> None:
    proc = mock.Mock()
    blocks = [bytes([index]) * 4096 for index in range(5)]
    self.sandbox.logs['server'] = bytearray()
    ready: list[tuple[list[Any], list[Any], list[Any]]] = [([proc.stdout], [], [])] * 6
    with mock.patch.object(HARNESS.select, 'select', side_effect=ready), \
        mock.patch.object(HARNESS.os, 'read', side_effect=[*blocks, b'']):
      self.sandbox.capture('server', proc)
    expected = b''.join(blocks)[-HARNESS.LOG_LIMIT:]
    self.assertEqual(self.sandbox.logs['server'], expected)
    paths = self.sandbox.save_logs(self.root, 'srtp')
    self.assertEqual((self.root / paths['server']).read_bytes(), expected)
    with self.assertRaises(FileExistsError):
      self.sandbox.save_logs(self.root, 'srtp')

  def test_sample_saves_and_parses_profiles(self) -> None:
    proc = mock.Mock()
    proc.poll.return_value = None
    self.sandbox.processes['server'] = proc
    stacks = STACKS.replace(b'@ 0x1\n', b'@ 0x1 0x20\n')
    stacks = stacks.replace(b'@ 0x2\n', b'@ 0x2 0x20\n') + b'\n'
    symbols = b'num_symbols: 1\n0x1f runtime.goexit\n'
    fetch = mock.patch.object(
      self.sandbox,
      'fetch_profile',
      side_effect=[HEAP, stacks, symbols],
    )
    with fetch, mock.patch.object(self.sandbox, 'observe_rss', return_value=1234):
      sample = self.sandbox.sample(1, 'initial')
    self.assertEqual(sample['updater_goroutines'], 2)
    self.assertEqual(sample['server_rss_bytes'], 1234)
    self.assertEqual((self.root / 'profiles/001-initial.heap.txt').read_bytes(), HEAP)
    goroutines = self.root / 'profiles/001-initial.goroutines.txt'
    self.assertEqual(goroutines.read_bytes(), stacks)

  def test_generated_bad_http_profiles_close_connections(self) -> None:
    cases = [(500, b'bad'), (200, b'x' * (HARNESS.PROFILE_LIMIT + 1))]
    for status, data in cases:
      connection = mock.Mock()
      connection.getresponse.return_value.status = status
      connection.getresponse.return_value.read.return_value = data
      with self.subTest(status=status), mock.patch.object(
        HARNESS.http.client,
        'HTTPConnection',
        return_value=connection,
      ):
        with self.assertRaises(RuntimeError):
          self.sandbox.fetch_profile(1234, '/debug/pprof/heap')
        connection.close.assert_called_once_with()
        connection.getresponse.return_value.read.assert_called_once_with(
          HARNESS.PROFILE_LIMIT + 1,
        )

  def test_watchdog_cooperatively_aborts_on_signals(self) -> None:
    for number in (signal.SIGINT, signal.SIGTERM):
      patch_thread = mock.patch.object(HARNESS.Sandbox, 'start_thread')
      with self.subTest(number=number), patch_thread:
        sandbox = HARNESS.Sandbox(
          time.monotonic() + 60,
          512 * HARNESS.MIB,
          self.root / f'watch-signal-{number}',
        )
        sock = sandbox.register(mock.Mock())
        with mock.patch.object(HARNESS, 'CANCELLED_SIGNAL', number, create=True), \
            mock.patch.object(sandbox.stop, 'wait', side_effect=[False, True]):
          sandbox.watch()
        self.assertTrue(sandbox.stop.is_set())
        self.assertIn('signal', sandbox.error or '')
        sock.close.assert_called_once_with()
        sandbox.close()

  def test_rss_limit_aborts(self) -> None:
    proc = mock.Mock(pid=123)
    with mock.patch.object(HARNESS, 'rss_bytes', return_value=512 * HARNESS.MIB + 1), \
        self.assertRaisesRegex(RuntimeError, 'RSS'):
      self.sandbox.observe_rss('server', proc)
    self.assertTrue(self.sandbox.stop.is_set())
    self.assertEqual(self.sandbox.peak_rss['server'], 512 * HARNESS.MIB + 1)

  def test_setup_failure_retries_interrupted_cleanup(self) -> None:
    listener = mock.Mock()
    listener.shutdown.side_effect = [RuntimeError('shutdown failed'), None]
    args = HARNESS.parse_args(arguments(self.root))
    report: dict[str, Any] = {}
    deadline = time.monotonic() + 60
    with mock.patch.object(HARNESS, 'Sandbox', return_value=self.sandbox), \
        mock.patch.object(HARNESS, 'reserve', side_effect=[listener, OSError('bind')]), \
        self.assertRaisesRegex(RuntimeError, 'shutdown failed'):
      HARNESS.run_header(args, 'srtp', {}, deadline, report)
    listener.close.assert_called_once_with()
    self.assertTrue(self.sandbox.closed)
    self.assertEqual(report['logs'], {})

  def test_setup_failure_closes_already_reserved_sockets(self) -> None:
    listener, kcp = mock.Mock(), mock.Mock()
    args = HARNESS.parse_args(arguments(self.root))
    report: dict[str, Any] = {}
    deadline = time.monotonic() + 60
    with mock.patch.object(HARNESS, 'Sandbox', return_value=self.sandbox):
      reserved = [listener, kcp, OSError('bind')]
      with mock.patch.object(HARNESS, 'reserve', side_effect=reserved), \
          self.assertRaisesRegex(OSError, 'bind'):
        HARNESS.run_header(args, 'srtp', {}, deadline, report)
    listener.close.assert_called_once_with()
    kcp.close.assert_called_once_with()
    self.assertEqual(report['logs'], {})
    remaining = [
      path for path in self.root.iterdir() if path.name.startswith('.xray-mkcp-')
    ]
    self.assertEqual(remaining, [])


class HeaderChecksTests(unittest.TestCase):
  def test_generated_steady_and_drained_failures_are_reported(self) -> None:
    cases = product(('steady', 'drained_heap', 'goroutines', 'updater'), (False, True))
    for failure, report_only in cases:
      subtest = self.subTest(failure=failure, report_only=report_only)
      with subtest, tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        args = HARNESS.parse_args([
          *arguments(root),
          '--directions',
          'upload',
          '--reconnect',
          '0',
        ])
        args.rtt_throughput_report_only = report_only
        initial = profile('initial')
        drained = profile('after-drain')
        steady = profile('steady-1')
        if failure == 'steady':
          steady['server_heap_alloc_bytes_after_gc'] += 32 * HARNESS.MIB + 1
        elif failure == 'drained_heap':
          drained['server_heap_alloc_bytes_after_gc'] += 4 * HARNESS.MIB + 1
        elif failure == 'goroutines':
          drained['goroutines'] += 5
        else:
          drained['updater_goroutines'] = 1
        sockets = header_sockets()

        def sample(
          _sandbox: object,
          _port: int,
          label: str,
          *,
          current_drained: dict[str, Any] = drained,
        ) -> dict[str, Any]:
          return current_drained if label == 'after-drain' else profile(label)

        def make_transfer(
          *constructor: object,
          current_steady: dict[str, Any] = steady,
          case_bytes: int = args.case_bytes,
          rate_mbps: float = args.rate_mbps,
        ) -> mock.Mock:
          transfer = mock.Mock()
          transfer.samples = []

          def run() -> dict[str, Any]:
            transfer.samples.append(current_steady)
            cast('Callable[[dict[str, Any]], None]', constructor[-1])(current_steady)
            return {
              'bytes': case_bytes,
              'verified_mbps': rate_mbps,
            }

          transfer.run.side_effect = run
          return transfer

        report: dict[str, Any] = {}
        with contextlib.ExitStack() as stack:
          mock_header_runtime(stack, sample)
          stack.enter_context(mock.patch.object(HARNESS, 'reserve', side_effect=sockets))
          metrics = mock.patch.object(HARNESS, 'wait_for_metrics', return_value=initial)
          stack.enter_context(metrics)
          stack.enter_context(mock.patch.object(HARNESS, 'wait_for_socks'))
          transfer_patch = mock.patch.object(
            HARNESS,
            'Transfer',
            side_effect=make_transfer,
          )
          stack.enter_context(transfer_patch)
          binaries = {
            'server': Path('server'),
            'client': Path('client'),
          }
          with self.assertRaisesRegex(RuntimeError, 'profile checks failed'):
            HARNESS.run_header(args, 'srtp', binaries, time.monotonic() + 60, report)
        sample_result = steady if failure == 'steady' else drained
        checks = sample_result['checks'].values()
        self.assertTrue(any(not check['passed'] for check in checks))
        self.assertIn(sample_result, report['cases'][0]['samples'])
        self.assertEqual(report['limits']['drained_updater_goroutines'], 0)
        for sock in sockets:
          sock.close.assert_called_once_with()


class MainTests(unittest.TestCase):
  def run_main(
    self,
    output: Path,
    hashes: list[str],
    error: BaseException | Callable[..., None] | None = None,
  ) -> None:
    stdout = io.StringIO()
    with contextlib.ExitStack() as stack:
      stack.enter_context(contextlib.redirect_stdout(stdout))
      stack.enter_context(mock.patch.object(Path, 'is_file', return_value=True))
      stack.enter_context(mock.patch.object(HARNESS.os, 'access', return_value=True))
      stack.enter_context(mock.patch.object(HARNESS, 'digest_file', side_effect=hashes))
      self.run_header_mock = stack.enter_context(mock.patch.object(HARNESS, 'run_header'))
      self.run_header_mock.side_effect = error
      self.status = HARNESS.main(arguments(output))
    self.report = json.loads((output / 'report.json').read_text(encoding='utf-8'))
    self.assertEqual(json.loads(stdout.getvalue()), self.report)

  def test_generated_main_failure_paths(self) -> None:
    cases = [
      ([SERVER_HASH, '3' * 64], None, 'does not match'),
      ([CLIENT_HASH, CLIENT_HASH], None, 'must differ'),
      ([SERVER_HASH, CLIENT_HASH], RuntimeError('watchdog'), 'watchdog'),
      ([SERVER_HASH, CLIENT_HASH], KeyboardInterrupt('signal'), 'signal'),
      ([SERVER_HASH, CLIENT_HASH, '3' * 64], None, 'server binary changed'),
      ([SERVER_HASH, CLIENT_HASH, SERVER_HASH, '3' * 64], None, 'client binary changed'),
    ]
    for hashes, error, message in cases:
      with self.subTest(message=message), tempfile.TemporaryDirectory() as temp:
        self.run_main(Path(temp) / 'output', hashes, error)
        self.assertEqual(self.status, 1)
        self.assertEqual(self.report['status'], 'failed')
        self.assertIn(message, self.report['error'])
        rss_limit = self.report['thresholds']['rss_bytes_per_process']
        self.assertEqual(rss_limit, 512 * HARNESS.MIB)

  def test_cancellation_during_report_serialization_fails_the_report(self) -> None:
    for number in (signal.SIGINT, signal.SIGTERM):
      with self.subTest(number=number):
        self.check_report_serialization_cancellation(number)

  def check_report_serialization_cancellation(self, number: int) -> None:
    encode_json = json.dumps

    def encode(report: object, *, separators: tuple[str, str], sort_keys: bool) -> str:
      result = encode_json(report, separators=separators, sort_keys=sort_keys)
      HARNESS.__dict__['CANCELLED_SIGNAL'] = number
      return result

    with tempfile.TemporaryDirectory() as temp, \
        mock.patch.object(HARNESS, 'CANCELLED_SIGNAL', 0, create=True), \
        mock.patch.object(HARNESS.json, 'dumps', side_effect=encode):
      self.run_main(Path(temp) / 'output', [SERVER_HASH, CLIENT_HASH] * 2)
    self.assertEqual(self.status, 1)
    self.assertEqual(self.report['status'], 'failed')
    self.assertIn('signal', self.report['error'])

  def test_cancellation_during_final_hashes_fails_the_report(self) -> None:
    for number in (signal.SIGINT, signal.SIGTERM):
      for cancel_at in (3, 4):
        with self.subTest(number=number, cancel_at=cancel_at):
          self.check_hash_cancellation(number, cancel_at)

  def check_hash_cancellation(self, number: int, cancel_at: int) -> None:
    with tempfile.TemporaryDirectory() as temp, contextlib.ExitStack() as stack:
      stack.enter_context(mock.patch.object(HARNESS, 'CANCELLED_SIGNAL', 0, create=True))
      stack.enter_context(mock.patch.object(Path, 'is_file', return_value=True))
      stack.enter_context(mock.patch.object(HARNESS.os, 'access', return_value=True))
      stack.enter_context(mock.patch.object(HARNESS, 'run_header'))
      stdout = io.StringIO()
      stack.enter_context(contextlib.redirect_stdout(stdout))
      hashes = [SERVER_HASH, CLIENT_HASH, SERVER_HASH, CLIENT_HASH]

      def digest(_path: Path, _deadline: float) -> str:
        result = hashes.pop(0)
        if len(hashes) == 4 - cancel_at:
          HARNESS.__dict__['CANCELLED_SIGNAL'] = number
        return result

      stack.enter_context(mock.patch.object(HARNESS, 'digest_file', new=digest))
      status = HARNESS.main(arguments(Path(temp) / 'output'))
      report = json.loads(stdout.getvalue())
      self.assertEqual(status, 1)
      self.assertEqual(report['status'], 'failed')
      self.assertIn('signal', report['error'])
      self.assertEqual(len(hashes), 4 - cancel_at)

  def test_success_and_unchanged_binary_hashes(self) -> None:
    hashes = [SERVER_HASH, CLIENT_HASH, SERVER_HASH, CLIENT_HASH]
    with tempfile.TemporaryDirectory() as temp:
      self.run_main(Path(temp) / 'output', hashes)
    self.assertEqual(self.status, 0)
    self.assertEqual(self.report['status'], 'passed')
    self.assertEqual(self.run_header_mock.call_count, 2)

  def test_existing_report_is_not_overwritten(self) -> None:
    with tempfile.TemporaryDirectory() as temp:
      output = Path(temp)
      report = output / 'report.json'
      report.write_text('existing', encoding='utf-8')
      with contextlib.redirect_stderr(io.StringIO()):
        self.assertEqual(HARNESS.main(arguments(output)), 1)
      self.assertEqual(report.read_text(encoding='utf-8'), 'existing')


if __name__ == '__main__':
  unittest.main()
