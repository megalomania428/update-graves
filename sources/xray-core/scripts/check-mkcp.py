#!/usr/bin/env python3
# cspell:ignore abfnrtv
from __future__ import annotations

import argparse
import contextlib
import hashlib
import http.client
import json
import operator
import os
import re
import select
import signal
import socket
import struct

# The selected Xray binaries must be launched.
import subprocess  # nosec B404  # ruff: ignore[suspicious-subprocess-import]
import sys
import tempfile
import threading
import time
import uuid
from collections import deque
from http import HTTPStatus
from pathlib import Path
from typing import TYPE_CHECKING, Any, Callable, TypedDict, cast

if TYPE_CHECKING:
  from types import FrameType
  from typing import IO

# The stand must never expose its listeners outside loopback.
HOST = '127.0.0.1'  # DevSkim: ignore DS162092
MIB = 1024 * 1024
CHUNK = 16 * 1024
PROFILE_LIMIT = 8 * MIB
LOG_LIMIT = 16 * 1024
RSS_FIELDS = 3
RELAY_CLIENT_LIMIT = 16
RELAY_QUEUE_LIMIT = 2048
RELAY_DRAIN_BATCH = 64
RELAY_DRAIN_SECONDS = 0.0005
RELAY_SEND_BATCH = 32
RELAY_RXQ_OVFL = 40
SOCKS_DOMAIN = 3
SOCKS_IPV6 = 4
MIN_DURATION = 4
MAX_DURATION = 600
CANCELLED_SIGNAL = 0


class ProfileMetrics(TypedDict):
  server_heap_alloc_bytes_after_gc: int
  goroutines: int
  updater_goroutines: int


class ProfileDetails(TypedDict, total=False):
  elapsed_seconds: float
  server_rss_bytes: int
  checks: dict[str, dict[str, int | bool]]


class ProfileSample(ProfileMetrics, ProfileDetails):
  point: str


class SentFlow(TypedDict):
  bytes: int
  sha256: str


class ReceivedFlow(SentFlow):
  end: float


class TransferResult(TypedDict):
  bytes: int
  flow_bytes: list[int]
  elapsed_seconds: float
  verified_mbps: float
  flow_sha256: list[str]


def check_cancellation() -> None:
  if CANCELLED_SIGNAL:
    msg = f'signal {CANCELLED_SIGNAL}'
    raise RuntimeError(msg)


def digest_file(path: Path, deadline: float) -> str:
  digest = hashlib.sha256()
  with Path(path).open('rb') as stream:
    while True:
      check_cancellation()
      if time.monotonic() >= deadline:
        msg = 'overall deadline exceeded while hashing binaries'
        raise TimeoutError(msg)
      chunk = stream.read(MIB)
      check_cancellation()
      if not chunk:
        return digest.hexdigest()
      digest.update(chunk)


def reserve(kind: int) -> socket.socket:
  sock = socket.socket(socket.AF_INET, kind)
  try:
    sock.bind((HOST, 0))
  except BaseException:
    sock.close()
    raise
  else:
    return sock


def rss_bytes(pid: int) -> int:
  with Path(f'/proc/{pid}/status').open(encoding='ascii') as stream:
    for line in stream:
      if line.startswith('VmRSS:'):
        fields = line.split()
        if len(fields) == RSS_FIELDS and fields[2] == 'kB':
          return int(fields[1]) * 1024
  msg = f'VmRSS unavailable for PID {pid}'
  raise RuntimeError(msg)


def partition_bytes(total: int, flows: int) -> list[int]:
  if flows < 1 or total < flows:
    msg = 'each flow must receive at least one byte'
    raise ValueError(msg)
  size, remainder = divmod(total, flows)
  return [size + (index < remainder) for index in range(flows)]


def _profile_pcs(header: bytes) -> list[int]:
  match = re.fullmatch(rb'[1-9]\d* @((?:[ \t]+0x[0-9a-fA-F]+)+)[ \t]*', header)
  if match is None:
    msg = 'goroutine profile has a malformed stack group'
    raise RuntimeError(msg)
  return [int(pc, 16) for pc in match.group(1).split()]


def _profile_frames(stack: bytes) -> list[int]:
  frame = re.compile(rb'^#\s+(0x[0-9a-fA-F]+)\s+\S+.*$')
  quoted = (
    rb'"(?:[^"\\\x00-\x1f]|\\(?:[abfnrtv"\\]|x[0-9a-fA-F]{2}|'
    rb'u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}))*"'
  )
  pair = quoted + b':' + quoted
  labels = re.compile(rb'^# labels: \{(?:' + pair + rb'(?:, ' + pair + rb')*)?\}$')
  frames: list[int] = []
  seen_labels = False
  for line in stack.splitlines():
    if not line.strip():
      continue
    if not frames and not seen_labels and labels.fullmatch(line):
      seen_labels = True
      continue
    symbol = frame.fullmatch(line)
    if symbol is None:
      msg = 'goroutine profile has a malformed stack frame'
      raise RuntimeError(msg)
    frames.append(int(symbol.group(1), 16))
  return frames


def parse_profiles(
  heap: bytes,
  stacks: bytes,
  resolve_terminal: Callable[[int], bool] | None = None,
) -> ProfileMetrics:
  if resolve_terminal is not None and not stacks.endswith(b'\n\n'):
    msg = 'goroutine profile has a truncated final stack'
    raise RuntimeError(msg)
  allocation = re.search(rb'^# HeapAlloc = (\d+)\s*$', heap, re.MULTILINE)
  total = re.search(rb'^goroutine profile: total (\d+)\s*$', stacks, re.MULTILINE)
  if allocation is None:
    msg = 'heap profile has no runtime.MemStats HeapAlloc'
    raise RuntimeError(msg)
  if total is None or int(total.group(1)) < 1:
    msg = 'goroutine profile has no valid count'
    raise RuntimeError(msg)
  groups = list(re.finditer(rb'^(\d+) @[^\n]*', stacks, re.MULTILINE))
  if (
    sum(int(group.group(1)) for group in groups) != int(total.group(1)) or not groups
    or stacks[total.end():groups[0].start()].strip()
  ):
    msg = 'goroutine profile has incomplete stack groups'
    raise RuntimeError(msg)
  return {
    'server_heap_alloc_bytes_after_gc': int(allocation.group(1)),
    'goroutines': int(total.group(1)),
    'updater_goroutines': _count_profile_updaters(stacks, groups, resolve_terminal),
  }


def _count_profile_updaters(
  stacks: bytes,
  groups: list[re.Match[bytes]],
  resolve_terminal: Callable[[int], bool] | None,
) -> int:
  updater = re.compile(
    rb'^#[ \t]+0x[0-9a-fA-F]+[ \t]+(?:\S*/)?kcp\.\(\*Updater\)\.run'
    rb'(?:\+|\(|[ \t]|$)',
    re.MULTILINE,
  )
  terminals: set[int] = set()
  unresolved: list[int] = []
  updater_count = 0
  for index, group in enumerate(groups):
    end = groups[index + 1].start() if index + 1 < len(groups) else len(stacks)
    stack = stacks[group.end():end]
    pcs = _profile_pcs(group.group())
    frames = _profile_frames(stack)
    if resolve_terminal is not None and not resolve_terminal(pcs[-1]):
      msg = 'goroutine profile has a stack without a confirmed runtime.goexit root'
      raise RuntimeError(msg)
    if frames:
      # Without live metadata, this witness supports only the pure parser fixtures.
      if (
        resolve_terminal is None and len(pcs) > 1 and pcs[-1] not in frames
        and pcs[-1] - 1 not in frames
      ):
        terminals.add(pcs[-1])
      if updater.search(stack):
        updater_count += int(group.group(1))
    elif len(pcs) == 1:
      if resolve_terminal is None:
        unresolved.append(pcs[0])
    else:
      msg = 'goroutine profile has a stack without symbol frames'
      raise RuntimeError(msg)
  if any(pc not in terminals for pc in unresolved):
    msg = 'goroutine profile has a stack without symbol frames'
    raise RuntimeError(msg)
  return updater_count


def check_profile(sample: ProfileSample, limits: dict[str, int], phase: str) -> None:
  checks: dict[str, dict[str, int | bool]] = {
    'heap_bytes': {
      'actual': sample['server_heap_alloc_bytes_after_gc'],
      'limit': limits[f'{phase}_heap_bytes'],
    },
  }
  if phase == 'drained':
    checks['goroutines'] = {
      'actual': sample['goroutines'],
      'limit': limits['drained_goroutines'],
    }
    checks['updater_goroutines'] = {
      'actual': sample['updater_goroutines'],
      'limit': limits['drained_updater_goroutines'],
    }
  sample['checks'] = checks
  for check in checks.values():
    check['passed'] = check['actual'] <= check['limit']
  failed = [name for name, check in checks.items() if not check['passed']]
  if failed:
    details = ', '.join(failed)
    msg = f'{sample["point"]} {phase} profile checks failed: {details}'
    raise RuntimeError(msg)


def configs(header: str, ports: dict[str, int], identity: str) -> dict[str, Any]:
  stream = {
    'network': 'kcp',
    'security': 'none',
    'kcpSettings': {
      'tti': 20,
      'uplinkCapacity': 5,
      'downlinkCapacity': 20,
      'readBufferSize': 2,
      'writeBufferSize': 2,
      'congestion': False,
      'header': {
        'type': header,
      },
    },
  }
  destination = {
    'type': 'field',
    'ip': ['127.0.0.1/32'],  # DevSkim: ignore DS162092
    'port': str(ports['target']),
    'network': 'tcp',
  }
  server = {
    'log': {
      'loglevel': 'error',
      'access': 'none',
    },
    'metrics': {
      'tag': 'metrics-out',
    },
    'inbounds': [
      {
        'tag': 'vless-in',
        'listen': HOST,
        'port': ports['kcp'],
        'protocol': 'vless',
        'settings': {
          'clients': [{
            'id': identity,
          }],
          'decryption': 'none',
        },
        'streamSettings': stream,
      },
      {
        'tag': 'metrics-in',
        'listen': HOST,
        'port': ports['metrics'],
        'protocol': 'dokodemo-door',
        'settings': {
          'address': HOST,
          'port': 1,
          'network': 'tcp',
        },
      },
    ],
    'outbounds': [
      {
        'tag': 'blocked',
        'protocol': 'blackhole',
        'settings': {},
      },
      {
        'tag': 'direct',
        'protocol': 'freedom',
        'settings': {},
      },
    ],
    'routing': {
      'rules': [
        {
          'type': 'field',
          'inboundTag': ['metrics-in'],
          'outboundTag': 'metrics-out',
        },
        {
          **destination,
          'inboundTag': ['vless-in'],
          'outboundTag': 'direct',
        },
      ],
    },
  }
  client = {
    'log': {
      'loglevel': 'error',
      'access': 'none',
    },
    'inbounds': [{
      'tag': 'socks-in',
      'listen': HOST,
      'port': ports['socks'],
      'protocol': 'socks',
      'settings': {
        'auth': 'noauth',
        'udp': False,
      },
    }],
    'outbounds': [
      {
        'tag': 'blocked',
        'protocol': 'blackhole',
        'settings': {},
      },
      {
        'tag': 'tunnel',
        'protocol': 'vless',
        'settings': {
          'vnext': [{
            'address': HOST,
            'port': ports.get('relay', ports['kcp']),
            'users': [{
              'id': identity,
              'encryption': 'none',
            }],
          }],
        },
        'streamSettings': stream,
      },
    ],
    'routing': {
      'rules': [{
        **destination,
        'inboundTag': ['socks-in'],
        'outboundTag': 'tunnel',
      }],
    },
  }
  return {
    'client': client,
    'server': server,
  }


class Sandbox:
  def __init__(self, deadline: float, rss_limit: int, profile_dir: Path) -> None:
    self.profile_dir = profile_dir
    self.profile_dir.mkdir(parents=True, exist_ok=False)
    self.sample_index = 0
    self.goexit_pcs: set[int] = set()
    self.deadline = deadline
    self.started = time.monotonic()
    self.rss_limit = rss_limit
    self.stop = threading.Event()
    self.capture_stop = threading.Event()
    self.lock = threading.Lock()
    self.sockets: set[socket.socket] = set()
    self.processes: dict[str, subprocess.Popen[bytes]] = {}
    self.logs: dict[str, bytearray] = {}
    self.threads: list[threading.Thread] = []
    self.peak_rss: dict[str, int] = {}
    self.error: str | None = None
    self.closing = False
    self.closed = False
    self.cleanup_signaled: set[str] = set()
    self.start_thread(self.watch)

  def start_thread(
    self,
    function: Callable[..., None],
    *args: object,
  ) -> threading.Thread:
    thread = threading.Thread(target=function, args=args, daemon=True)
    with self.lock:
      if self.stop.is_set():
        raise RuntimeError(self.error or 'run stopped')
      thread.start()
      self.threads.append(thread)
    return thread

  def register(self, sock: socket.socket) -> socket.socket:
    with self.lock:
      if self.stop.is_set():
        sock.close()
        raise RuntimeError(self.error or 'run stopped')
      self.sockets.add(sock)
    return sock

  def close_socket(self, sock: socket.socket) -> None:
    with contextlib.suppress(OSError):
      sock.shutdown(socket.SHUT_RDWR)
    sock.close()
    with self.lock:
      self.sockets.discard(sock)

  def abort(self, message: str) -> None:
    with self.lock:
      if self.closing or self.error is not None:
        return
      self.error = message
      self.stop.set()
      sockets = list(self.sockets)
      processes = list(self.processes.values())
    for sock in sockets:
      with contextlib.suppress(OSError):
        self.close_socket(sock)
    for proc in processes:
      with contextlib.suppress(OSError):
        if proc.poll() is None:
          proc.terminate()

  def check(self) -> None:
    if CANCELLED_SIGNAL:
      self.abort(f'signal {CANCELLED_SIGNAL}')
    if self.stop.is_set():
      raise RuntimeError(self.error or 'run stopped')
    if time.monotonic() >= self.deadline:
      self.abort('overall deadline exceeded')
      raise RuntimeError(self.error)

  def capture(self, name: str, proc: subprocess.Popen[bytes]) -> None:
    try:
      self._capture(name, proc)
    except (OSError, ValueError) as exc:
      if not self.closing:
        self.abort(f'{name} log capture failed: {exc}')

  def _capture(self, name: str, proc: subprocess.Popen[bytes]) -> None:
    while True:
      ready, _, _ = select.select([cast('IO[bytes]', proc.stdout)], [], [], 0.1)
      if not ready:
        if self.capture_stop.is_set():
          return
        continue
      data = os.read(cast('IO[bytes]', proc.stdout).fileno(), 4096)
      if not data:
        return
      with self.lock:
        self.logs[name].extend(data)
        del self.logs[name][:-LOG_LIMIT]

  def launch(
    self,
    name: str,
    binary: Path,
    config: Path,
    cwd: str,
  ) -> subprocess.Popen[bytes]:
    self.check()
    # The caller selects the binaries; both are hashed and no shell is used.
    proc = (
      subprocess.Popen(  # nosec B603 # ruff: ignore[subprocess-without-shell-equals-true]
        [str(binary), 'run', '-c', str(config)],
        cwd=cwd,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        close_fds=True,
      )
    )
    with self.lock:
      self.processes[name] = proc
      self.logs[name] = bytearray()
    self.check()
    self.start_thread(self.capture, name, proc)
    self.check()
    return proc

  def observe_rss(self, name: str, proc: subprocess.Popen[bytes]) -> int:
    size = rss_bytes(proc.pid)
    with self.lock:
      self.peak_rss[name] = max(size, self.peak_rss.get(name, 0))
    if size > self.rss_limit:
      self.abort(f'{name} RSS {size} exceeded limit {self.rss_limit}')
      raise RuntimeError(self.error)
    return size

  def watch(self) -> None:
    while not self.stop.wait(0.2):
      if CANCELLED_SIGNAL:
        self.abort(f'signal {CANCELLED_SIGNAL}')
        return
      with self.lock:
        processes = list(self.processes.items())
      if time.monotonic() >= self.deadline:
        self.abort('overall deadline exceeded')
        return
      for name, proc in processes:
        code = proc.poll()
        if code is not None:
          self.abort(f'{name} exited unexpectedly with status {code}')
          return
        try:
          self.observe_rss(name, proc)
        except (OSError, RuntimeError) as exc:
          self.abort(f'{name} RSS monitoring failed: {exc}')
          return

  def fetch_profile(self, port: int, url: str) -> bytes:
    self.check()
    timeout = min(3, max(0.01, self.deadline - time.monotonic()))
    conn = http.client.HTTPConnection(HOST, port, timeout=timeout)
    try:
      conn.request('GET', url)
      response = conn.getresponse()
      data = response.read(PROFILE_LIMIT + 1)
      if response.status != HTTPStatus.OK or len(data) > PROFILE_LIMIT:
        msg = f'profile HTTP status {response.status}, size {len(data)}'
        raise RuntimeError(msg)
      if isinstance(response.length, int) and response.length > 0:
        msg = f'profile HTTP response truncated: {response.length} bytes missing'
        raise RuntimeError(msg)
      return data
    finally:
      conn.close()

  def resolve_goexit(self, port: int, pc: int) -> bool:
    if pc in self.goexit_pcs:
      return True
    if pc <= 1:
      return False
    address = f'0x{pc - 1:x}'
    data = self.fetch_profile(port, f'/debug/pprof/symbol?{address}')
    if data != f'num_symbols: 1\n{address} runtime.goexit\n'.encode('ascii'):
      return False
    self.goexit_pcs.add(pc)
    return True

  def sample(self, port: int, label: str) -> ProfileSample:
    self.sample_index += 1
    profile_path = self.profile_dir / f'{self.sample_index:03d}-{label}'
    heap = self.fetch_profile(port, '/debug/pprof/heap?gc=1&debug=1')
    profile_path.with_suffix('.heap.txt').write_bytes(heap)
    stacks = self.fetch_profile(port, '/debug/pprof/goroutine?debug=1')
    profile_path.with_suffix('.goroutines.txt').write_bytes(stacks)
    result = parse_profiles(heap, stacks, lambda pc: self.resolve_goexit(port, pc))
    self.check()
    cast('dict[str, Any]', result).update({
      'point': label,
      'elapsed_seconds': round(time.monotonic() - self.started, 3),
      'server_rss_bytes': self.observe_rss('server', self.processes['server']),
    })
    return cast('ProfileSample', result)

  def sleep(self, seconds: float) -> None:
    if self.stop.wait(seconds):
      self.check()
    self.check()

  def save_logs(self, output_dir: Path, header: str) -> dict[str, str]:
    paths = {}
    with self.lock:
      logs = {
        name: bytes(data)
        for name, data in self.logs.items()
      }
    for name, data in logs.items():
      path = output_dir / f'{header}-{name}.log'
      with path.open('xb') as stream:
        stream.write(data)
      paths[name] = path.name
    return paths

  def close(self) -> None:
    with self.lock:
      if self.closed:
        return
      self.closing = True
      self.stop.set()
      sockets = list(self.sockets)
      processes = list(self.processes.items())
      threads = list(self.threads)
    errors: list[str] = []
    exit_errors: list[str] = []
    for sock in sockets:
      self._close_socket_for_cleanup(sock, errors)
    for name, proc in processes:
      self._terminate_for_cleanup(name, proc, errors, exit_errors)
    for _, proc in processes:
      self._reap_for_cleanup(proc, errors)
    self.capture_stop.set()
    join_deadline = time.monotonic() + 3
    for thread in threads:
      thread.join(timeout=max(0, join_deadline - time.monotonic()))
      if thread.is_alive():
        errors.append('worker thread did not stop')
    for _, proc in processes:
      self._close_stdout_for_cleanup(proc, errors)
    if not errors:
      with self.lock:
        self.closed = True
    errors.extend(exit_errors)
    if errors:
      msg = f'cleanup failed: {"; ".join(errors)}'
      raise RuntimeError(msg)

  def _close_socket_for_cleanup(self, sock: socket.socket, errors: list[str]) -> None:
    try:
      self.close_socket(sock)
    except OSError as exc:
      errors.append(str(exc))

  def _terminate_for_cleanup(
    self,
    name: str,
    proc: subprocess.Popen[bytes],
    errors: list[str],
    exit_errors: list[str],
  ) -> None:
    try:
      if (code := proc.poll()) is None:
        self.cleanup_signaled.add(name)
        proc.terminate()
      elif self.error is None and name not in self.cleanup_signaled:
        exit_errors.append(f'{name} exited unexpectedly with status {code}')
    except ProcessLookupError:
      if self.error is None:
        exit_errors.append(f'{name} exited during cleanup')
    except OSError as exc:
      errors.append(str(exc))

  @staticmethod
  def _reap_for_cleanup(proc: subprocess.Popen[bytes], errors: list[str]) -> None:
    try:
      proc.wait(timeout=2)
    except subprocess.TimeoutExpired:
      try:
        proc.kill()
      except ProcessLookupError:
        pass
      except OSError as exc:
        errors.append(str(exc))
      try:
        proc.wait(timeout=2)
      except (OSError, subprocess.TimeoutExpired) as exc:
        errors.append(str(exc))
    except OSError as exc:
      errors.append(str(exc))

  @staticmethod
  def _close_stdout_for_cleanup(proc: subprocess.Popen[bytes], errors: list[str]) -> None:
    try:
      cast('IO[bytes]', proc.stdout).close()
    except OSError as exc:
      errors.append(str(exc))


class DelayRelay:
  def __init__(
    self,
    sandbox: Sandbox,
    sock: socket.socket,
    server_port: int,
    rtt_ms: float,
  ) -> None:
    self.sandbox = sandbox
    self.sock = sock
    self.server = (HOST, server_port)
    self.delay = rtt_ms / 2000
    self.clients: dict[tuple[str, int], socket.socket] = {}
    self.backends: dict[socket.socket, tuple[str, int]] = {}
    self.pending: dict[
      str,
      deque[tuple[float, socket.socket, bytes, tuple[str, int]]],
    ] = {
      'upload': deque(),
      'download': deque(),
    }
    self.queued = 0
    self.peak_queued = 0
    self.read_cursor = 0
    self.send_turn = 'upload'
    self.socket_stats: dict[socket.socket, dict[str, Any]] = {}
    self.direction_stats: dict[str, dict[str, int | float]] = {
      direction: {
        'sent_packets': 0,
        'sent_payload_bytes': 0,
        'max_send_lateness_ms': 0.0,
      }
      for direction in self.pending
    }
    self._configure_socket(self.sock, 'front')

  def _configure_socket(self, sock: socket.socket, role: str) -> None:
    # The socket API requires this boolean as a positional argument.
    sock.setblocking(False)  # ruff: ignore[boolean-positional-value-in-call]
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4 * MIB)
    overflow: int | None = None
    if sys.platform == 'linux':
      try:
        sock.setsockopt(socket.SOL_SOCKET, RELAY_RXQ_OVFL, 1)
      except OSError:
        pass
      else:
        overflow = 0
    self.socket_stats[sock] = {
      'role': role,
      'receive_buffer_bytes': sock.getsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF),
      'received_packets': 0,
      'received_payload_bytes': 0,
      # Linux reports cumulative drops only on a subsequently received datagram.
      'observed_rx_drops': overflow,
    }

  def diagnostics(self) -> dict[str, Any]:
    return {
      'mode': 'propagation-delay-only',
      'propagation_rtt_ms': self.delay * 2000,
      'queue_limit_packets': RELAY_QUEUE_LIMIT,
      'peak_pending_packets': self.peak_queued,
      'pending_packets': self.queued,
      'directions': {
        key: dict(value)
        for key, value in self.direction_stats.items()
      },
      'sockets': [dict(value) for value in self.socket_stats.values()],
    }

  def run(self) -> None:
    try:
      self._run()
    # Any worker failure must stop the run, including unexpected exceptions.
    except Exception as exc:  # ruff: ignore[blind-except]
      if not self.sandbox.stop.is_set():
        self.sandbox.abort(f'delay relay: {exc}')

  def _head_due(self, direction: str) -> float | None:
    if not self.pending[direction]:
      return None
    return self.pending[direction][0][0]

  def _next_due(self) -> float | None:
    deadlines = [
      due for direction in self.pending if (due := self._head_due(direction)) is not None
    ]
    return min(deadlines) if deadlines else None

  def _send_due(self) -> None:
    for _ in range(RELAY_SEND_BATCH):
      other = 'download' if self.send_turn == 'upload' else 'upload'
      candidates = [(due, direction) for direction in (self.send_turn, other)
                    if (due := self._head_due(direction)) is not None]
      if not candidates:
        return
      due, direction = min(candidates, key=operator.itemgetter(0))
      now = time.monotonic()
      if due > now:
        return
      _, sender, data, peer = self.pending[direction].popleft()
      self.queued -= 1
      sender.sendto(data, peer)
      stats = self.direction_stats[direction]
      stats['sent_packets'] += 1
      stats['sent_payload_bytes'] += len(data)
      lateness = now - due
      stats['max_send_lateness_ms'] = max(stats['max_send_lateness_ms'], lateness * 1000)
      self.send_turn = 'download' if direction == 'upload' else 'upload'

  def _run(self) -> None:
    while not self.sandbox.stop.is_set():
      self._send_due()
      now = time.monotonic()
      due = self._next_due()
      wait = min(0.005, max(0, due - now)) if due is not None else 0.005
      receivers = [self.sock, *self.backends]
      readable, _, _ = select.select(receivers, [], [], wait)
      self._drain_readable(receivers, readable)

  def _drain_readable(
    self,
    receivers: list[socket.socket],
    readable: list[socket.socket],
  ) -> None:
    active = set(readable)
    deadline = time.monotonic() + RELAY_DRAIN_SECONDS
    attempts = 0
    while active and attempts < RELAY_DRAIN_BATCH and not self.sandbox.stop.is_set():
      now = time.monotonic()
      due = self._next_due()
      # One receive per send batch prevents a due queue from starving ingress.
      if now >= deadline or (attempts and due is not None and due <= now):
        return
      receiver = receivers[self.read_cursor % len(receivers)]
      self.read_cursor = (self.read_cursor + 1) % len(receivers)
      if receiver not in active:
        continue
      attempts += 1
      try:
        self._queue_packet(receiver)
      except BlockingIOError:
        active.remove(receiver)

  def _queue_packet(self, receiver: socket.socket) -> None:
    data, ancillary, flags, peer = receiver.recvmsg(8192, socket.CMSG_SPACE(4))
    if flags & socket.MSG_TRUNC:
      msg = 'delay relay received a truncated datagram'
      raise RuntimeError(msg)
    stats = self.socket_stats.get(receiver)
    if stats is not None:
      stats['received_packets'] += 1
      stats['received_payload_bytes'] += len(data)
      for level, kind, value in ancillary:
        if (
          level == socket.SOL_SOCKET and kind == RELAY_RXQ_OVFL
          and len(value) >= struct.calcsize('=I')
        ):
          stats['observed_rx_drops'] = struct.unpack('=I', value[:4])[0]
    if receiver is self.sock:
      direction = 'upload'
      if peer not in self.clients:
        if len(self.clients) >= RELAY_CLIENT_LIMIT:
          msg = 'delay relay exceeded its client limit'
          raise RuntimeError(msg)
        backend = self.sandbox.register(reserve(socket.SOCK_DGRAM))
        self._configure_socket(backend, 'backend')
        self.clients[peer] = backend
        self.backends[backend] = peer
      sender = self.clients[peer]
      destination = self.server
    else:
      direction = 'download'
      sender = self.sock
      destination = self.backends[receiver]
    if self.queued >= RELAY_QUEUE_LIMIT:
      msg = 'delay relay exceeded its bounded packet queue'
      raise RuntimeError(msg)
    self.pending[direction].append((
      time.monotonic() + self.delay,
      sender,
      data,
      destination,
    ))
    self.queued += 1
    self.peak_queued = max(self.peak_queued, self.queued)


def send_all(sock: socket.socket, data: bytes, sandbox: Sandbox, deadline: float) -> None:
  view = memoryview(data)
  while view:
    sandbox.check()
    if time.monotonic() >= deadline:
      msg = 'send deadline exceeded'
      raise TimeoutError(msg)
    try:
      count = sock.send(view)
    except TimeoutError:
      continue
    if not count:
      msg = 'socket closed while sending'
      raise ConnectionError(msg)
    view = view[count:]


def receive_exact(
  sock: socket.socket,
  size: int,
  sandbox: Sandbox,
  deadline: float,
) -> bytes:
  data = bytearray()
  while len(data) < size:
    sandbox.check()
    if time.monotonic() >= deadline:
      msg = 'receive deadline exceeded'
      raise TimeoutError(msg)
    try:
      chunk = sock.recv(size - len(data))
    except TimeoutError:
      continue
    if not chunk:
      msg = f'early EOF after {len(data)} of {size} bytes'
      raise ConnectionError(msg)
    data.extend(chunk)
  return bytes(data)


def connect_socks(
  sandbox: Sandbox,
  socks_port: int,
  target_port: int,
  deadline: float,
) -> socket.socket:
  sock = sandbox.register(socket.socket(socket.AF_INET, socket.SOCK_STREAM))
  sock.settimeout(0.5)
  try:
    sock.connect((HOST, socks_port))
    _negotiate_socks(sock, sandbox, target_port, deadline)
  except BaseException:
    sandbox.close_socket(sock)
    raise
  else:
    return sock


def _negotiate_socks(
  sock: socket.socket,
  sandbox: Sandbox,
  target_port: int,
  deadline: float,
) -> None:
  send_all(sock, b'\x05\x01\x00', sandbox, deadline)
  if receive_exact(sock, 2, sandbox, deadline) != b'\x05\x00':
    msg = 'SOCKS5 authentication negotiation failed'
    raise ConnectionError(msg)
  request = b'\x05\x01\x00\x01' + socket.inet_aton(HOST)
  request += struct.pack('!H', target_port)
  send_all(sock, request, sandbox, deadline)
  head = receive_exact(sock, 4, sandbox, deadline)
  if head[:3] != b'\x05\x00\x00':
    msg = f'SOCKS5 CONNECT failed: {head.hex()}'
    raise ConnectionError(msg)
  if head[3] == 1:
    address_size = 4
  elif head[3] == SOCKS_IPV6:
    address_size = 16
  elif head[3] == SOCKS_DOMAIN:
    address_size = receive_exact(sock, 1, sandbox, deadline)[0]
  else:
    msg = f'invalid SOCKS5 address type {head[3]}'
    raise ConnectionError(msg)
  receive_exact(sock, address_size + 2, sandbox, deadline)


class Transfer:
  # The existing call shape keeps the workload parameters explicit at each call site.
  def __init__(  # ruff: ignore[too-many-arguments, too-many-positional-arguments]
      self, sandbox: Sandbox, listener: socket.socket, socks_port: int, direction: str,
      sizes: list[int], rate: float, duration: float, metrics_port: int | None = None,
      pause_reader: float = 0,
      sample_check: Callable[[ProfileSample], None] | None = None,
      *,
      require_samples: bool = True,
      sample_interval: float | None = None,
  ) -> None:
    self.sandbox = sandbox
    self.listener = listener
    self.socks_port = socks_port
    self.direction = direction
    self.sizes = sizes
    self.flows = len(sizes)
    self.total_size = sum(sizes)
    self.rate = rate
    self.duration = duration
    self.metrics_port = metrics_port
    self.pause_reader = pause_reader
    self.sample_check = sample_check
    self.require_samples = require_samples
    self.sample_interval = sample_interval
    paced_budget = duration * 1.25
    self.deadline = min(sandbox.deadline, time.monotonic() + paced_budget + 20)
    self.barrier = threading.Barrier(2 * self.flows + 1)
    self.seed = os.urandom(16)
    self.start: float | None = None
    self.sent: dict[int, SentFlow] = {}
    self.received: dict[int, ReceivedFlow] = {}
    self.samples: list[ProfileSample] = []
    self.seen: set[int] = set()
    self.lock = threading.Lock()
    self.threads: list[threading.Thread] = []

  def spawn(self, function: Callable[..., None], *args: object) -> None:
    thread = self.sandbox.start_thread(self.wrap, function, *args)
    self.threads.append(thread)

  def wrap(self, function: Callable[..., None], *args: object) -> None:
    try:
      function(*args)
    # Worker failures must be reported and release every barrier waiter.
    except Exception as exc:  # ruff: ignore[blind-except]
      self.sandbox.abort(f'{self.direction} transfer: {type(exc).__name__}: {exc}')
      self.barrier.abort()

  def rendezvous(self) -> None:
    self.barrier.wait(timeout=max(0.1, self.deadline - time.monotonic()))
    self.sandbox.check()

  def produce(self, sock: socket.socket, flow: int) -> None:
    digest = hashlib.sha256()
    sent = 0
    index = 0
    scheduled = cast('float', self.start)
    size = self.sizes[flow]
    rate = self.rate * size / self.total_size
    while sent < size:
      self.sandbox.check()
      now = time.monotonic()
      if now < scheduled:
        self.sandbox.sleep(scheduled - now)
      if time.monotonic() >= self.deadline:
        msg = 'paced transfer deadline exceeded'
        raise TimeoutError(msg)
      start = time.monotonic()
      block_hash = hashlib.sha256(self.seed + struct.pack('!II', flow, index)).digest()
      block = (block_hash * (CHUNK // len(block_hash)))[:min(CHUNK, size - sent)]
      send_all(sock, block, self.sandbox, self.deadline)
      digest.update(block)
      sent += len(block)
      index += 1
      scheduled = max(scheduled, start) + len(block) / rate
    if receive_exact(sock, 32, self.sandbox, self.deadline) != digest.digest():
      msg = f'flow {flow} receiver digest mismatch'
      raise ValueError(msg)
    send_all(sock, b'\x06', self.sandbox, self.deadline)
    self.sandbox.sleep(0.2)
    with self.lock:
      self.sent[flow] = {
        'bytes': sent,
        'sha256': digest.hexdigest(),
      }

  def consume(self, sock: socket.socket, flow: int) -> None:
    if self.pause_reader:
      self.sandbox.sleep(self.pause_reader)
    digest = hashlib.sha256()
    received = 0
    size = self.sizes[flow]
    while received < size:
      self.sandbox.check()
      if time.monotonic() >= self.deadline:
        msg = 'payload receive deadline exceeded'
        raise TimeoutError(msg)
      try:
        chunk = sock.recv(min(CHUNK, size - received))
      except TimeoutError:
        continue
      if not chunk:
        msg = f'payload EOF after {received} of {size} bytes'
        raise ConnectionError(msg)
      digest.update(chunk)
      received += len(chunk)
    end = time.monotonic()
    send_all(sock, digest.digest(), self.sandbox, self.deadline)
    if receive_exact(sock, 1, self.sandbox, self.deadline) != b'\x06':
      msg = f'flow {flow} confirmation mismatch'
      raise ValueError(msg)
    with self.lock:
      self.received[flow] = {
        'bytes': received,
        'sha256': digest.hexdigest(),
        'end': end,
      }

  def endpoint(self, sock: socket.socket) -> None:
    try:
      sock.settimeout(0.5)
      flow = struct.unpack('!I', receive_exact(sock, 4, self.sandbox, self.deadline))[0]
      with self.lock:
        if flow >= self.flows or flow in self.seen:
          msg = f'invalid or duplicate flow {flow}'
          raise ValueError(msg)
        self.seen.add(flow)
      self.rendezvous()
      if self.direction == 'upload':
        self.consume(sock, flow)
      else:
        self.produce(sock, flow)
    finally:
      self.sandbox.close_socket(sock)

  def accept(self) -> None:
    for _ in range(self.flows):
      while True:
        self.sandbox.check()
        if time.monotonic() >= self.deadline:
          msg = 'TCP source/sink accept deadline exceeded'
          raise TimeoutError(msg)
        try:
          sock, peer = self.listener.accept()
          break
        except TimeoutError:
          continue
      if peer[0] != HOST:
        sock.close()
        msg = f'non-loopback source/sink peer {peer[0]}'
        raise ConnectionError(msg)
      self.spawn(self.endpoint, self.sandbox.register(sock))

  def client(self, flow: int) -> None:
    sock = connect_socks(
      self.sandbox,
      self.socks_port,
      self.listener.getsockname()[1],
      self.deadline,
    )
    try:
      send_all(sock, struct.pack('!I', flow), self.sandbox, self.deadline)
      self.rendezvous()
      if self.direction == 'upload':
        self.produce(sock, flow)
      else:
        self.consume(sock, flow)
    finally:
      self.sandbox.close_socket(sock)

  def run(self) -> TransferResult:
    try:
      return self._run()
    except BaseException as exc:
      self.sandbox.abort(f'{self.direction} transfer: {type(exc).__name__}: {exc}')
      raise
    finally:
      self.barrier.abort()

  def _run(self) -> TransferResult:
    self.spawn(self.accept)
    for flow in range(self.flows):
      self.spawn(self.client, flow)
    ready_deadline = min(self.deadline, time.monotonic() + 10)
    while self.barrier.n_waiting < 2 * self.flows:
      self.sandbox.check()
      if time.monotonic() >= ready_deadline:
        msg = 'connections did not reach the start barrier'
        raise TimeoutError(msg)
      self.sandbox.sleep(0.02)
    self.start = time.monotonic()
    self.rendezvous()
    interval = self.sample_interval
    if interval is None:
      interval = min(30, self.duration / 4)
    sample_count = 0
    if self.require_samples:
      sample_count = len(range(1, int(self.duration / interval)))
    self._wait_for_completion(interval)
    return self._result(sample_count)

  def _wait_for_completion(self, interval: float) -> None:
    next_sample = cast('float', self.start) + interval
    while True:
      self.sandbox.check()
      if time.monotonic() >= self.deadline:
        msg = 'transfer completion deadline exceeded'
        raise TimeoutError(msg)
      with self.lock:
        complete = len(self.sent) == self.flows and len(self.received) == self.flows
      if complete:
        break
      if self.metrics_port is not None and time.monotonic() >= next_sample:
        next_sample += interval
        label = f'steady-{len(self.samples) + 1}'
        sample = self.sandbox.sample(self.metrics_port, label)
        self.samples.append(sample)
        if self.sample_check is not None:
          self.sample_check(sample)
      else:
        self.sandbox.sleep(0.02)

  def _result(self, sample_count: int) -> TransferResult:
    for thread in self.threads:
      thread.join(timeout=1)
      if thread.is_alive():
        msg = 'transfer worker did not stop'
        raise RuntimeError(msg)
    self.sandbox.check()
    if self.metrics_port is not None and len(self.samples) < sample_count:
      msg = f'only {len(self.samples)} steady-state samples were collected'
      raise RuntimeError(msg)
    for flow in range(self.flows):
      sent = self.sent[flow]
      received = self.received[flow]
      if sent['bytes'] != self.sizes[flow] or received['bytes'] != self.sizes[flow]:
        msg = f'flow {flow} has an incorrect byte count'
        raise RuntimeError(msg)
      if sent['sha256'] != received['sha256']:
        msg = f'flow {flow} payload SHA-256 mismatch'
        raise RuntimeError(msg)
    elapsed = max(item['end'] for item in self.received.values())
    elapsed -= cast('float', self.start)
    return {
      'bytes': self.total_size,
      'flow_bytes': self.sizes,
      'elapsed_seconds': round(elapsed, 3),
      'verified_mbps': round(self.total_size * 8 / elapsed / 1_000_000, 3),
      'flow_sha256': [self.received[flow]['sha256'] for flow in range(self.flows)],
    }


def wait_for_metrics(sandbox: Sandbox, port: int) -> ProfileSample:
  deadline = min(sandbox.deadline, time.monotonic() + 10)
  last_error = None
  while time.monotonic() < deadline:
    sandbox.check()
    try:
      return sandbox.sample(port, 'initial')
    except (OSError, http.client.HTTPException, RuntimeError) as exc:
      last_error = exc
      sandbox.sleep(0.1)
  msg = f'metrics endpoint did not become ready: {last_error}'
  raise RuntimeError(msg)


def wait_for_socks(sandbox: Sandbox, port: int) -> None:
  deadline = min(sandbox.deadline, time.monotonic() + 10)
  while time.monotonic() < deadline:
    sandbox.check()
    sock = sandbox.register(socket.socket(socket.AF_INET, socket.SOCK_STREAM))
    sock.settimeout(0.5)
    try:
      sock.connect((HOST, port))
    except OSError:
      sandbox.sleep(0.1)
    else:
      return
    finally:
      sandbox.close_socket(sock)
  msg = 'SOCKS listener did not become ready'
  raise TimeoutError(msg)


def _run_reconnect(  # ruff: ignore[too-many-arguments, too-many-positional-arguments]
    sandbox: Sandbox, listener: socket.socket, ports: dict[str, int],
    args: argparse.Namespace, limits: dict[str, int], report: dict[str, Any],
) -> None:
  reconnect: dict[str, Any] = {
    'connections': 0,
    'bytes': 0,
    'samples': [],
  }
  report['reconnect'] = reconnect
  before_reconnect = sandbox.sample(ports['metrics'], 'before-reconnect')
  reconnect['samples'].append(before_reconnect)
  sample_interval = max(1, min(10, args.reconnect // 4))
  for index in range(args.reconnect):
    direction = args.directions[index % len(args.directions)]
    transfer = Transfer(
      sandbox,
      listener,
      ports['socks'],
      direction,
      [32768],
      250000,
      1,
      ports['metrics'],
      sample_check=lambda sample: check_profile(sample, limits, 'steady'),
      require_samples=False,
      sample_interval=2,
    )
    try:
      result = transfer.run()
    finally:
      reconnect['samples'].extend(transfer.samples)
    reconnect['connections'] += 1
    reconnect['bytes'] += result['bytes']
    sandbox.sleep(0.25)
    completed = index + 1
    if completed % sample_interval == 0 and completed < args.reconnect:
      label = f'reconnect-steady-{completed}'
      sample = sandbox.sample(ports['metrics'], label)
      reconnect['samples'].append(sample)
      check_profile(sample, limits, 'steady')
  after_reconnect = sandbox.sample(ports['metrics'], 'after-reconnect')
  reconnect['samples'].append(after_reconnect)
  check_profile(after_reconnect, limits, 'steady')
  sandbox.sleep(args.drain)
  drained = sandbox.sample(ports['metrics'], 'after-drain')
  reconnect['samples'].append(drained)
  check_profile(drained, limits, 'drained')


def check_throughput(
  args: argparse.Namespace,
  case: dict[str, Any],
  header: str,
  direction: str,
) -> None:
  low = args.rate_mbps * args.min_rate_ratio
  high = args.rate_mbps * 1.05
  within_target = low <= case['verified_mbps'] <= high
  required = not args.rtt_throughput_report_only
  case['throughput'] = {
    'minimum_mbps': low,
    'maximum_mbps': high,
    'within_target': within_target,
    'required': required,
  }
  if required and not within_target:
    msg = (
      f'{header} {direction} verified rate {case["verified_mbps"]} Mbps '
      f'outside [{low}, {high}] Mbps'
    )
    raise RuntimeError(msg)


# One scope keeps resource acquisition, partial reports, and cleanup ordered together.
def run_header(  # ruff: ignore[too-many-locals, too-many-statements]
    args: argparse.Namespace, header: str, binaries: dict[str, Path], deadline: float,
    report: dict[str, Any],
) -> None:
  profiles = args.output_dir / f'profiles-{header}'
  sandbox = Sandbox(deadline, args.rss_mib * MIB, profiles)
  report['profiles'] = profiles.name
  relay: DelayRelay | None = None
  try:
    with tempfile.TemporaryDirectory(prefix='.xray-mkcp-', dir=args.output_dir) as temp:
      try:
        listener = sandbox.register(reserve(socket.SOCK_STREAM))
        listener.listen(args.parallel + 4)
        listener.settimeout(0.5)
        kcp = sandbox.register(reserve(socket.SOCK_DGRAM))
        metrics = sandbox.register(reserve(socket.SOCK_STREAM))
        socks = sandbox.register(reserve(socket.SOCK_STREAM))
        ports = {
          'target': listener.getsockname()[1],
          'kcp': kcp.getsockname()[1],
          'metrics': metrics.getsockname()[1],
          'socks': socks.getsockname()[1],
        }
        if args.rtt_ms:
          relay_socket = sandbox.register(reserve(socket.SOCK_DGRAM))
          ports['relay'] = relay_socket.getsockname()[1]
          relay = DelayRelay(sandbox, relay_socket, ports['kcp'], args.rtt_ms)
          sandbox.start_thread(relay.run)
        conf = configs(header, ports, str(uuid.uuid4()))
        paths = {}
        for name, value in conf.items():
          paths[name] = Path(temp) / f'{name}.json'
          paths[name].write_text(json.dumps(value), encoding='utf-8')
        sandbox.close_socket(kcp)
        sandbox.close_socket(metrics)
        sandbox.launch('server', binaries['server'], paths['server'], temp)
        initial = wait_for_metrics(sandbox, ports['metrics'])
        report['initial'] = initial
        baseline_heap = initial['server_heap_alloc_bytes_after_gc']
        limits = {
          'drained_heap_bytes': baseline_heap + args.drained_heap_budget_mib * MIB,
          'steady_heap_bytes': baseline_heap + args.steady_heap_budget_mib * MIB,
          'drained_goroutines': initial['goroutines'] + args.drained_goroutine_budget,
          'drained_updater_goroutines': 0,
        }
        report['limits'] = limits
        sandbox.close_socket(socks)
        sandbox.launch('client', binaries['client'], paths['client'], temp)
        wait_for_socks(sandbox, ports['socks'])
        report['cases'] = []
        rate = args.rate_mbps * 1_000_000 / 8
        sizes = partition_bytes(args.case_bytes, args.parallel)
        for direction in args.directions:
          case: dict[str, Any] = {
            'direction': direction,
            'samples': [],
          }
          report['cases'].append(case)
          case['samples'].append(sandbox.sample(ports['metrics'], 'before'))
          transfer = Transfer(
            sandbox,
            listener,
            ports['socks'],
            direction,
            sizes,
            rate,
            args.duration,
            ports['metrics'],
            args.pause_reader,
            lambda sample: check_profile(sample, limits, 'steady'),
          )
          try:
            result = transfer.run()
          finally:
            case['samples'].extend(transfer.samples)
          case.update(result)
          after_transfer = sandbox.sample(ports['metrics'], 'after-transfer')
          case['samples'].append(after_transfer)
          check_profile(after_transfer, limits, 'steady')
          sandbox.sleep(args.drain)
          drained = sandbox.sample(ports['metrics'], 'after-drain')
          case['samples'].append(drained)
          check_profile(drained, limits, 'drained')
          check_throughput(args, case, header, direction)
        if args.reconnect:
          _run_reconnect(sandbox, listener, ports, args, limits, report)
        sandbox.check()
      finally:
        sandbox.close()
  finally:
    try:
      if not sandbox.closed:
        sandbox.close()
    finally:
      if relay is not None:
        report['relay'] = relay.diagnostics()
      report['peak_rss_bytes'] = dict(sandbox.peak_rss)
      report['logs'] = sandbox.save_logs(args.output_dir, header)
  if sandbox.error:
    raise RuntimeError(sandbox.error)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
  parser = argparse.ArgumentParser(
    description='Bounded loopback VLESS/mKCP verification',
    allow_abbrev=False,
  )
  parser.add_argument('--server', type=Path, required=True, help='patched server binary')
  parser.add_argument(
    '--client',
    type=Path,
    required=True,
    help='distinct legacy client binary',
  )
  parser.add_argument('--expect-client-sha256', required=True)
  parser.add_argument(
    '--output-dir',
    type=Path,
    required=True,
    help='artifact directory; report.json must not already exist',
  )
  parser.add_argument(
    '--headers',
    nargs='+',
    choices=('srtp', 'dtls'),
    default=['srtp', 'dtls'],
  )
  parser.add_argument(
    '--directions',
    nargs='+',
    choices=('upload', 'download'),
    default=['upload', 'download'],
  )
  amount = parser.add_mutually_exclusive_group()
  amount.add_argument('--duration', type=float, help='transfer seconds (default: 12)')
  amount.add_argument(
    '--bytes-per-case',
    type=int,
    help='exact bytes per case; pacing takes 4 to 600 s',
  )
  parser.add_argument('--drain', type=float, default=10)
  parser.add_argument('--parallel', type=int, default=3)
  parser.add_argument('--rate-mbps', type=float, default=88)
  parser.add_argument('--min-rate-ratio', type=float, default=0.85)
  parser.add_argument('--rss-mib', type=int, default=512)
  parser.add_argument(
    '--drained-heap-budget-mib',
    type=int,
    default=4,
    help='post-drain heap growth: 0 to 32 MiB (default: 4)',
  )
  parser.add_argument(
    '--steady-heap-budget-mib',
    type=int,
    default=32,
    help='steady heap growth: 1 to 128 MiB (default: 32)',
  )
  parser.add_argument(
    '--drained-goroutine-budget',
    type=int,
    default=4,
    help='post-drain goroutine growth: 0 to 16 (default: 4)',
  )
  parser.add_argument('--timeout', type=float, default=240)
  parser.add_argument('--reconnect', type=int, default=6)
  parser.add_argument('--pause-reader', type=float, default=0)
  parser.add_argument('--rtt-ms', type=float, default=0)
  parser.add_argument(
    '--rtt-throughput-report-only',
    action='store_true',
    help='report throughput without a rate gate; requires a nonzero artificial RTT',
  )
  args = parser.parse_args(argv)
  for name, value, low, high in (
    ('drain', args.drain, 0.5, 30),
    ('parallel', args.parallel, 1, 6),
    ('rate-mbps', args.rate_mbps, 1, 100),
    ('min-rate-ratio', args.min_rate_ratio, 0.5, 1),
    ('rss-mib', args.rss_mib, 64, 1024),
    ('drained-heap-budget-mib', args.drained_heap_budget_mib, 0, 32),
    ('steady-heap-budget-mib', args.steady_heap_budget_mib, 1, 128),
    ('drained-goroutine-budget', args.drained_goroutine_budget, 0, 16),
    ('timeout', args.timeout, 20, 1800),
    ('reconnect', args.reconnect, 0, 120),
    ('pause-reader', args.pause_reader, 0, 10),
    ('rtt-ms', args.rtt_ms, 0, 100),
  ):
    if not low <= value <= high:
      parser.error(f'--{name} must be between {low} and {high}')
  rate = args.rate_mbps * 1_000_000 / 8
  if args.bytes_per_case is not None:
    if not 1 <= args.bytes_per_case <= rate * 600:
      parser.error('--bytes-per-case is outside the bounded transfer size')
    args.duration = args.bytes_per_case / rate
  elif args.duration is None:
    args.duration = 12
  if not MIN_DURATION <= args.duration <= MAX_DURATION:
    parser.error('transfer duration must be between 4 and 600 seconds')
  args.case_bytes = (
    args.bytes_per_case if args.bytes_per_case is not None else int(rate * args.duration)
  )
  if args.rtt_ms and (args.parallel != 1 or args.reconnect):
    parser.error('delay relay requires --parallel 1 --reconnect 0')
  if args.rtt_throughput_report_only and not args.rtt_ms:
    parser.error('--rtt-throughput-report-only requires --rtt-ms above zero')
  if not re.fullmatch(r'[0-9a-fA-F]{64}', args.expect_client_sha256):
    parser.error('--expect-client-sha256 must be a SHA-256 hexadecimal digest')
  _validate_selections(parser, args)
  return args


def _validate_selections(
  parser: argparse.ArgumentParser,
  args: argparse.Namespace,
) -> None:
  if len(set(args.headers)) != len(args.headers):
    parser.error('--headers must not contain duplicates')
  if len(set(args.directions)) != len(args.directions):
    parser.error('--directions must not contain duplicates')


def main(argv: list[str] | None = None) -> int:
  args = parse_args(argv)
  report: dict[str, Any] = {
    'status': 'failed',
    'target_mbps': args.rate_mbps,
    'min_rate_ratio': args.min_rate_ratio,
    'duration_seconds': args.duration,
    'bytes_per_case': args.case_bytes,
    'drain_seconds': args.drain,
    'timeout_seconds': args.timeout,
    'parallel': args.parallel,
    'pause_reader_seconds': args.pause_reader,
    'relay_rtt_ms': args.rtt_ms,
    'throughput_policy': 'report-only' if args.rtt_throughput_report_only else 'required',
    'directions': args.directions,
    'reconnect_per_header': args.reconnect,
    'thresholds': {
      'rss_bytes_per_process': args.rss_mib * MIB,
      'drained_heap_increase_bytes': args.drained_heap_budget_mib * MIB,
      'steady_heap_increase_bytes': args.steady_heap_budget_mib * MIB,
      'drained_goroutine_increase': args.drained_goroutine_budget,
      'drained_updater_goroutines': 0,
    },
    'kcp': {
      'tti': 20,
      'up': 5,
      'down': 20,
      'read_mib': 2,
      'write_mib': 2,
    },
    'headers': {},
  }
  try:
    args.output_dir = args.output_dir.expanduser().resolve()
    args.output_dir.mkdir(parents=True, exist_ok=True)
    encoded = _save_report(args, report)
    # The JSON line is the command's public stdout interface.
    print(encoded, flush=True)  # ruff: ignore[print]
    return 0 if report['status'] == 'passed' else 1
  except (OSError, ValueError) as exc:
    # Report creation failures are part of the command's stderr interface.
    message = f'cannot save integration report: {exc}'
    print(message, file=sys.stderr, flush=True)  # ruff: ignore[print]
    return 1


def _write_success_report(output: IO[str], report: dict[str, Any]) -> str:
  check_cancellation()
  report['status'] = 'passed'
  encoded = json.dumps(report, separators=(',', ':'), sort_keys=True)
  check_cancellation()
  output.write(encoded + '\n')
  output.flush()
  check_cancellation()
  return encoded


def _save_report(args: argparse.Namespace, report: dict[str, Any]) -> str:
  with (args.output_dir / 'report.json').open('x', encoding='utf-8') as output:
    deadline = time.monotonic() + args.timeout
    try:
      _verify(args, report, deadline)
      encoded = _write_success_report(output, report)
      check_cancellation()
    # Unexpected errors and interrupts must still produce a failed JSON report.
    except (Exception, KeyboardInterrupt) as exc:  # ruff: ignore[blind-except]
      report['status'] = 'failed'
      report['error'] = f'{type(exc).__name__}: {exc}'
      encoded = json.dumps(report, separators=(',', ':'), sort_keys=True)
      output.seek(0)
      output.truncate()
      output.write(encoded + '\n')
  return encoded


def _verify(args: argparse.Namespace, report: dict[str, Any], deadline: float) -> None:
  binaries = {
    'server': args.server.expanduser().resolve(),
    'client': args.client.expanduser().resolve(),
  }
  for name, path in binaries.items():
    check_cancellation()
    if not path.is_file() or not os.access(path, os.X_OK):
      msg = f'{name} binary is not executable: {path}'
      raise RuntimeError(msg)
  hashes = {}
  for name, path in binaries.items():
    check_cancellation()
    hashes[name] = digest_file(path, deadline)
  check_cancellation()
  report['binary_sha256'] = hashes
  if hashes['client'] != args.expect_client_sha256.lower():
    msg = 'client binary SHA-256 does not match the baseline'
    raise RuntimeError(msg)
  if hashes['server'] == hashes['client']:
    msg = 'server and legacy client binaries must differ'
    raise RuntimeError(msg)
  for header in args.headers:
    check_cancellation()
    report['headers'][header] = {}
    run_header(args, header, binaries, deadline, report['headers'][header])
    check_cancellation()
  for name, path in binaries.items():
    check_cancellation()
    if digest_file(path, deadline) != hashes[name]:
      msg = f'{name} binary changed during verification'
      raise RuntimeError(msg)
  check_cancellation()


def interrupt(signum: int, _frame: FrameType | None) -> None:
  global CANCELLED_SIGNAL  # ruff: ignore[global-statement]
  if not CANCELLED_SIGNAL:
    CANCELLED_SIGNAL = signum


if __name__ == '__main__':
  signal.signal(signal.SIGINT, interrupt)
  signal.signal(signal.SIGTERM, interrupt)
  sys.exit(main())
