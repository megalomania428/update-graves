# The method skeleton is generated from DelayRelay and filled with deterministic cases.
# ruff: file-ignore[boolean-type-hint-positional-argument]
# ruff: file-ignore[private-member-access]
# ruff: file-ignore[pytest-unittest-assertion]
# ruff: file-ignore[pytest-unittest-raises-assertion]
from __future__ import annotations

import contextlib
import json
import socket
import struct
import tempfile
import threading
import unittest
from collections import deque
from pathlib import Path
from typing import Any
from unittest import mock

from .test_integration import HARNESS, arguments, header_sockets


class Clock:
  def __init__(self) -> None:
    self.now = 10.0

  def monotonic(self) -> float:
    return self.now


class DatagramSocket:
  def __init__(self, clock: Clock, name: str) -> None:
    self.clock = clock
    self.name = name
    self.incoming: deque[tuple[bytes, tuple[str, int], int | None, int]] = deque()
    self.sent: list[tuple[float, bytes, tuple[str, int]]] = []
    self.reads = 0
    self.read_seconds = 0.0
    self.on_send: Any = None

  def setblocking(self, _blocking: bool) -> None:
    pass

  def setsockopt(self, _level: int, _option: int, _value: int) -> None:
    pass

  @staticmethod
  def getsockopt(_level: int, _option: int) -> int:
    return 425984

  def recvfrom(self, _size: int) -> tuple[bytes, tuple[str, int]]:
    data, peer, _, _ = self._receive()
    return data, peer

  def recvmsg(
    self,
    _size: int,
    _ancillary_size: int,
  ) -> tuple[bytes, list[tuple[int, int, bytes]], int, tuple[str, int]]:
    data, peer, drops, flags = self._receive()
    ancillary = [] if drops is None else [
      (socket.SOL_SOCKET, 40, struct.pack('=I', drops)),
    ]
    return data, ancillary, flags, peer

  def _receive(self) -> tuple[bytes, tuple[str, int], int | None, int]:
    if not self.incoming:
      raise BlockingIOError
    self.reads += 1
    self.clock.now += self.read_seconds
    return self.incoming.popleft()

  def sendto(self, data: bytes, peer: tuple[str, int]) -> int:
    self.sent.append((self.clock.now, data, peer))
    if self.on_send is not None:
      self.on_send()
    return len(data)


class RelayTests(unittest.TestCase):
  def setUp(self) -> None:
    self.clock = Clock()
    self.time_patch = mock.patch.object(HARNESS, 'time', self.clock)
    self.time_patch.start()
    self.addCleanup(self.time_patch.stop)
    self.sandbox = mock.Mock()
    self.sandbox.stop = threading.Event()
    self.sandbox.register.side_effect = lambda value: value
    self.client = (HARNESS.HOST, 2222)
    self.server = (HARNESS.HOST, 3333)
    self.setUpRelay()

  def select_result(
    self,
    readable: list[DatagramSocket],
    *,
    stop: bool,
  ) -> tuple[list[DatagramSocket], list, list]:
    if stop:
      self.sandbox.stop.set()
      return [], [], []
    return readable, [], []

  def enqueue(
    self,
    receiver: DatagramSocket,
    payload: bytes,
    *,
    drops: int | None = None,
    flags: int = 0,
  ) -> None:
    peer = self.client if receiver is self.front else self.server
    receiver.incoming.append((payload, peer, drops, flags))
    self.relay._queue_packet(receiver)

  def flush(self, expected: int, *, oversleep: float = 0.0) -> None:
    attempts = expected * 4
    for _ in range(attempts + 20):
      self.relay._send_due()
      if len(self.front.sent) + len(self.backend.sent) == expected:
        return
      due = self.relay._next_due()
      self.assertIsNotNone(due)
      if due > self.clock.now:
        self.clock.now = due + oversleep + 0.00000001
    self.fail('relay did not finish its finite packet queue')

  def test_generated_drain_is_batched_bounded_and_fair(self) -> None:
    for front_count, back_count in ((200, 200), (200, 1), (1, 200)):
      with self.subTest(front_count=front_count, back_count=back_count):
        self.setUpRelay()
        for _ in range(front_count):
          self.front.incoming.append((b'front', self.client, None, 0))
        for _ in range(back_count):
          self.backend.incoming.append((b'back', self.server, None, 0))
        calls = 0

        def select_once(*_args: object) -> tuple[list[DatagramSocket], list, list]:
          nonlocal calls
          calls += 1
          if calls == 1:
            return [self.front, self.backend], [], []
          self.sandbox.stop.set()
          return [], [], []

        with mock.patch.object(HARNESS.select, 'select', side_effect=select_once):
          self.relay._run()
        self.assertLessEqual(self.front.reads + self.backend.reads, 64)
        self.assertGreater(self.front.reads + self.backend.reads, 2)
        self.assertGreaterEqual(self.front.reads, 1)
        self.assertGreaterEqual(self.backend.reads, 1)
        if front_count == back_count:
          self.assertLessEqual(abs(self.front.reads - self.backend.reads), 1)

  def test_ingress_progresses_between_due_send_batches(self) -> None:
    for _ in range(120):
      self.enqueue(self.backend, b'x')
    for _ in range(10):
      self.front.incoming.append((b'front', self.client, None, 0))
    self.clock.now += 0.025
    calls = 0

    def ready(*_args: object) -> tuple[list[DatagramSocket], list, list]:
      nonlocal calls
      calls += 1
      return self.select_result([self.front], stop=calls > 1)

    with mock.patch.object(HARNESS.select, 'select', side_effect=ready):
      self.relay._run()
    self.assertGreater(self.front.reads, 0)
    self.assertGreaterEqual(len(self.front.sent), 32)
    self.assertLessEqual(len(self.front.sent), 64)

  def test_fair_cursor_survives_a_time_limit_after_each_read(self) -> None:
    self.front.read_seconds = self.backend.read_seconds = 0.001
    for _ in range(10):
      self.front.incoming.append((b'front', self.client, None, 0))
      self.backend.incoming.append((b'back', self.server, None, 0))
    calls = 0
    select_limit = 5

    def ready(*_args: object) -> tuple[list[DatagramSocket], list, list]:
      nonlocal calls
      calls += 1
      if calls == select_limit:
        self.sandbox.stop.set()
        return [], [], []
      return [self.front, self.backend], [], []

    with mock.patch.object(HARNESS.select, 'select', side_effect=ready):
      self.relay._run()
    self.assertEqual((self.front.reads, self.backend.reads), (2, 2))

  def setUpRelay(self) -> None:  # ruff: ignore[invalid-function-name]
    self.clock.now = 10.0
    self.sandbox.stop.clear()
    self.front = DatagramSocket(self.clock, 'front')
    self.backend = DatagramSocket(self.clock, 'backend')
    self.relay = HARNESS.DelayRelay(self.sandbox, self.front, self.server[1], 50)
    self.relay.clients[self.client] = self.backend
    self.relay.backends[self.backend] = self.client

  def test_time_budget_and_due_send_preempt_hot_ingress(self) -> None:
    for already_queued in (False, True):
      with self.subTest(already_queued=already_queued):
        self.setUpRelay()
        if already_queued:
          self.enqueue(self.front, b'due')
          self.clock.now += 0.024
        self.front.read_seconds = 0.0003
        for _ in range(200):
          self.front.incoming.append((b'hot', self.client, None, 0))
        selects = 0
        select_limit = 2
        max_selects = 20

        def ready(
          *_args: object,
          single: bool = not already_queued,
          limit: int = select_limit,
          maximum: int = max_selects,
        ) -> tuple[list[DatagramSocket], list, list]:
          nonlocal selects
          selects += 1
          stop = bool(self.backend.sent) or (single and selects == limit)
          return self.select_result([self.front], stop=stop or selects > maximum)

        with mock.patch.object(HARNESS.select, 'select', side_effect=ready):
          self.relay._run()
        self.assertGreaterEqual(self.front.reads, 2)
        self.assertLessEqual(self.front.reads, 4 if not already_queued else 5)
        if already_queued:
          self.assertEqual(self.backend.sent[0][1], b'due')
          self.assertLessEqual(self.backend.sent[0][0] - 10.025, 0.002)

  def test_generated_propagation_delay_and_full_duplex_integrity(self) -> None:
    for rtt in (50, 100):
      for length in (256, 1300, 8192):
        with self.subTest(rtt=rtt, length=length):
          self.setUpRelay()
          half_rtt = rtt / 2000
          self.relay.delay = half_rtt
          start = self.clock.now
          payload = bytes(index % 251 for index in range(length))
          count = 80
          for _ in range(count):
            self.enqueue(self.front, payload)
            self.enqueue(self.backend, payload[::-1])
          delivery_time = start + half_rtt
          self.clock.now = delivery_time
          self.flush(2 * count, oversleep=0.0004)
          self.assertEqual(self.front.sent[0][0], delivery_time)
          self.assertEqual(self.backend.sent[0][0], delivery_time)
          self.assertEqual([item[1] for item in self.front.sent], [payload[::-1]] * count)
          self.assertEqual([item[1] for item in self.backend.sent], [payload] * count)
          self.assertTrue(all(item[2] == self.client for item in self.front.sent))
          self.assertTrue(all(item[2] == self.server for item in self.backend.sent))
          for sent in (self.front.sent, self.backend.sent):
            self.assertEqual([item[0] for item in sent], [delivery_time] * count)

  def test_late_scheduler_keeps_send_batches_bounded(self) -> None:
    count = 120
    call_limit = 500
    for _ in range(count):
      self.enqueue(self.front, b'x' * 1300)
    self.clock.now += 1
    calls = 0
    previous_sent = 0

    def no_readable(_sockets: object, _write: object, _error: object,
                    wait: float) -> tuple[list, list, list]:
      nonlocal calls, previous_sent
      calls += 1
      current_sent = len(self.backend.sent)
      self.assertLessEqual(current_sent - previous_sent, 32)
      previous_sent = current_sent
      if len(self.backend.sent) == count or calls > call_limit:
        self.sandbox.stop.set()
      else:
        self.clock.now += max(wait, 0.00000001)
      return [], [], []

    with mock.patch.object(HARNESS.select, 'select', side_effect=no_readable):
      self.relay._run()
    self.assertEqual(len(self.backend.sent), count)
    self.assertLessEqual(calls, 4)

  def test_generated_integrity_queue_cap_and_truncation(self) -> None:
    payloads = [
      bytes(index % 256 for index in range(size)) for size in (0, 1, 1200, 8192)
    ]
    for payload in payloads:
      self.enqueue(self.front, payload)
      self.enqueue(self.backend, payload[::-1])
    self.clock.now += 0.05
    self.flush(2 * len(payloads))
    self.assertEqual([item[1] for item in self.backend.sent], payloads)
    self.assertEqual([item[1] for item in self.front.sent], [p[::-1] for p in payloads])
    self.setUpRelay()
    for index in range(2048):
      self.enqueue(self.front if index % 2 else self.backend, b'x')
    with self.assertRaisesRegex(RuntimeError, 'bounded packet queue'):
      self.enqueue(self.front, b'overflow')
    self.assertEqual(self.relay.queued, 2048)
    self.setUpRelay()
    with self.assertRaisesRegex(RuntimeError, 'truncated'):
      self.enqueue(self.front, b'truncated', flags=socket.MSG_TRUNC)
    self.assertEqual(self.relay.queued, 0)

  def test_socket_diagnostics_are_serializable_and_expose_observed_drops(self) -> None:
    self.enqueue(self.front, b'front', drops=7)
    self.clock.now += 0.025
    self.flush(1)
    diagnostics = self.relay.diagnostics()
    json.dumps(diagnostics)
    self.assertEqual(diagnostics['mode'], 'propagation-delay-only')
    self.assertEqual(diagnostics['propagation_rtt_ms'], 50)
    self.assertNotIn('wire_rate_bps', diagnostics)
    self.assertEqual(diagnostics['queue_limit_packets'], 2048)
    self.assertEqual(diagnostics['peak_pending_packets'], 1)
    front = diagnostics['sockets'][0]
    self.assertEqual(front['receive_buffer_bytes'], 425984)
    self.assertEqual(front['observed_rx_drops'], 7)

  def test_backend_diagnostics_capture_its_own_buffer_and_drops(self) -> None:
    self.relay.clients.clear()
    self.relay.backends.clear()
    with mock.patch.object(HARNESS, 'reserve', return_value=self.backend):
      self.enqueue(self.front, b'connect', drops=3)
      self.enqueue(self.backend, b'reply', drops=9)
    self.clock.now += 0.025
    self.flush(2)
    front, backend = self.relay.diagnostics()['sockets']
    self.assertEqual((front['role'], front['observed_rx_drops']), ('front', 3))
    self.assertEqual((backend['role'], backend['observed_rx_drops']), ('backend', 9))
    self.assertEqual(backend['receive_buffer_bytes'], 425984)
    self.assertEqual(backend['received_packets'], 1)

  def test_relay_diagnostics_survive_header_failure(self) -> None:
    with tempfile.TemporaryDirectory() as temp, contextlib.ExitStack() as stack:
      args = HARNESS.parse_args([
        *arguments(temp),
        '--rtt-ms',
        '50',
        '--parallel',
        '1',
        '--reconnect',
        '0',
        '--rtt-throughput-report-only',
      ])
      sockets = [*header_sockets(), mock.Mock()]
      sockets[-1].getsockopt.return_value = 425984
      sockets[-1].getsockname.return_value = (HARNESS.HOST, 10004)
      stack.enter_context(mock.patch.object(HARNESS.Sandbox, 'start_thread'))
      stack.enter_context(mock.patch.object(HARNESS.Sandbox, 'launch'))
      stack.enter_context(mock.patch.object(HARNESS, 'reserve', side_effect=sockets))
      stack.enter_context(
        mock.patch.object(
          HARNESS,
          'wait_for_metrics',
          side_effect=RuntimeError('test failure'),
        ),
      )
      report: dict[str, Any] = {}
      binaries = {
        'server': Path('server'),
        'client': Path('client'),
      }
      with self.assertRaisesRegex(RuntimeError, 'test failure'):
        HARNESS.run_header(args, 'srtp', binaries, self.clock.now + 60, report)
      self.assertEqual(report['relay']['sockets'][0]['receive_buffer_bytes'], 425984)


if __name__ == '__main__':
  unittest.main()
