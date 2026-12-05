# Cases of step 074: the messages of EmptyAssistantTest, CompactionTailTest,
# ImageTypeTest and LosslessTest through --opencode.

# Each input has the form opencode 1.15.13 writes: a reply without parts is the one
# its API deletePart or a run stopped before the first step leaves, a tail on no
# message is the one deleteMessage leaves.

# Image types in another case or with parameters and percent data URLs come only from
# a client of the API, so they stay in the vitest tests of the command.

# cspell:ignore cfuvid
from __future__ import annotations

import base64
import json
import struct
import zlib

# MegaLinter runs pyright with no search path to the modules of this directory.
from opencode_sql import (  # pyright: ignore[reportMissingImports]
  BASE_MS,
  CWD,
  OpencodeSql,
  text,
)

from .s063_assistant import reasoning, step
from .s064_transcription import full_tools
from .s073_import_new import import_case

SESSION = 'ses_a'
SHARE_LINK = 'https://share.example/s/abc123'
HIDDEN_VALUE = 'share-secret-1f2e3d'
SVG = b'<svg xmlns="http://www.w3.org/2000/svg"/>'


def message_id(number: int) -> str:
  # opencode ids sort by time; the number is the offset of the message.
  return f'msg_a{number:02d}'


def usage(
  input_tokens: int = 0,
  output_tokens: int = 0,
  total: int | None = None,
) -> dict[str, object]:
  # The tokens of a message as opencode stores them: total only when the provider
  # gives it.
  counts: dict[str, object] = {} if total is None else {'total': total}
  counts.update(
    input=input_tokens,
    output=output_tokens,
    reasoning=0,
    cache={
      'read': 0,
      'write': 0,
    },
  )
  return counts


def user(offset: int, model: str = 'm1') -> dict[str, object]:
  return {
    'role': 'user',
    'time': {
      'created': BASE_MS + offset,
    },
    'agent': 'build',
    'model': {
      'providerID': 'p',
      'modelID': model,
    },
  }


def reply(parent: int, offset: int, **fields: object) -> dict[str, object]:
  # An assistant message as opencode creates it before its first step, with no usage;
  # the fields add what its steps wrote.
  return {
    'role': 'assistant',
    'time': {
      'created': BASE_MS + offset,
    },
    'parentID': message_id(parent),
    'modelID': 'm1',
    'providerID': 'p',
    'mode': 'build',
    'agent': 'build',
    'path': {
      'cwd': CWD,
      'root': CWD,
    },
    'cost': 0,
    'tokens': usage(),
    **fields,
  }


def finished(
  input_tokens: int,
  output_tokens: int,
  cost: float,
  reasoning_tokens: int = 0,
  reason: str = 'stop',
) -> dict[str, object]:
  # step() of the tests with the reason opencode always writes.
  return {**step(input_tokens, output_tokens, cost, reasoning_tokens), 'reason': reason}


def add(
  rows: OpencodeSql,
  offset: int,
  data: dict[str, object],
  *parts: dict[str, object],
) -> None:
  # A message of the session at the offset, its id made of the offset.
  rows.message(SESSION, message_id(offset), offset, data, list(parts))


def project(rows: OpencodeSql) -> None:
  rows.insert('project', {
    'id': 'prj_a',
    'worktree': CWD,
    'vcs': 'git',
    'name': 'demo',
    'time_created': BASE_MS,
    'time_updated': BASE_MS,
    'sandboxes': '[]',
  })


def started() -> OpencodeSql:
  rows = OpencodeSql()
  project(rows)
  rows.session(SESSION, 0, version='1.15.13')
  return rows


def step_finish_only() -> dict[str, object]:
  # T:703: opencode stores on the message the tokens of the last step and the
  # cost of all steps.
  rows = started()
  add(rows, 10, user(10), text('hi'))
  data = reply(10, 11, finish='stop', cost=0.75, tokens=usage(20, 7))
  add(rows, 11, data, finished(10, 5, 0.25, 2), finished(20, 7, 0.5))
  add(rows, 12, user(12), text('more'))
  data = reply(12, 13, finish='length', cost=1, tokens=usage(3, 4))
  add(rows, 13, data, finished(3, 4, 1, reason='length'))
  return import_case(rows.database())


def without_parts(**fields: object) -> dict[str, object]:
  # T:724, T:754, T:765: a finished reply whose parts deletePart removed.
  rows = started()
  add(rows, 10, user(10), text('hi'))
  add(rows, 11, reply(10, 11, finish='stop', **fields))
  return import_case(rows.database())


def empty_replies() -> dict[str, object]:
  # T:776: of a reply whose parts were deleted, one of a zero step and one stopped
  # before its first step, only the zero step is written.
  rows = started()
  add(rows, 10, user(10), text('hi'))
  add(rows, 11, reply(10, 11, finish='stop'))
  add(rows, 12, reply(10, 12, finish='unknown'), finished(0, 0, 0, reason='unknown'))
  add(rows, 13, reply(10, 13))
  return import_case(rows.database())


def compacted(rows: OpencodeSql, tail: str, offset: int = 20) -> None:
  # The compaction of CompactionTailTest: its user message with the tail opencode
  # keeps and the summary after it.
  part = {
    'type': 'compaction',
    'auto': True,
    'tail_start_id': tail,
  }
  add(rows, offset, user(offset), part)
  summary = reply(
    offset,
    offset + 1,
    summary=True,
    mode='compaction',
    agent='compaction',
    finish='stop',
  )
  add(rows, offset + 1, summary, text('the summary'), finished(1, 1, 0.1))


def tail_rows() -> OpencodeSql:
  # The first turn of CompactionTailTest T:820-824 with the step its reply has in
  # opencode.
  rows = started()
  add(rows, 10, user(10), text('first'))
  add(rows, 11, reply(10, 11, finish='stop'), text('answer'), finished(1, 1, 0))
  return rows


def tail_case(rows: OpencodeSql, tail: int) -> dict[str, object]:
  compacted(rows, message_id(tail))
  return import_case(rows.database())


def after_user(model: str, follower: bool = True) -> dict[str, object]:
  # T:832, T:839, T:876: the tail on a user message whose part was deleted, then a
  # reply of the model given or nothing.
  rows = tail_rows()
  add(rows, 12, user(12, model))
  if follower:
    add(rows, 13, reply(12, 13, finish='stop', modelID=model), text('tail'))
  return tail_case(rows, 12)


def ordinary() -> dict[str, object]:
  # T:846: splitTurn of opencode keeps the tail from the middle of a turn.
  rows = tail_rows()
  add(rows, 12, user(12), text('second'))
  add(rows, 13, reply(12, 13, finish='stop'), text('tail'))
  return tail_case(rows, 11)


def empty_reply() -> dict[str, object]:
  # T:851: a reply of a step without text.
  rows = tail_rows()
  data = reply(10, 12, finish='stop', cost=0.1, tokens=usage(1, 1))
  add(rows, 12, data, finished(1, 1, 0.1))
  return tail_case(rows, 12)


def after_reply(follower: str | None) -> dict[str, object]:
  # T:860, T:865, T:870: the tail on a reply stopped before its first step, then a
  # reply of another model, a user message or nothing.
  rows = tail_rows()
  add(rows, 12, reply(10, 12))
  if follower == 'model':
    add(rows, 13, user(13, 'm2'))
    add(rows, 14, reply(13, 14, finish='stop', modelID='m2'), text('tail'))
  if follower == 'user':
    add(rows, 13, user(13), text('tail'))
  return tail_case(rows, 12)


def deleted_tail() -> dict[str, object]:
  # T:882: deleteMessage removed the message the tail starts at, an id between
  # msg_a11 and msg_a12.
  rows = tail_rows()
  add(rows, 12, user(12), text('second'))
  compacted(rows, 'msg_a115')
  return import_case(rows.database())


def custom_tail() -> dict[str, object]:
  # T:886: the custom entries of the tail stay out of what the compaction keeps.
  rows = tail_rows()
  add(rows, 12, user(12), text('second'))
  add(rows, 13, reply(12, 13, finish='stop'), text('tail'), finished(1, 1, 0))
  compacted(rows, message_id(13))
  add(rows, 30, user(30), text('after'))
  return import_case(rows.database())


def chunk(kind: bytes, body: bytes) -> bytes:
  crc = zlib.crc32(kind + body)
  return struct.pack('>I', len(body)) + kind + body + struct.pack('>I', crc)


def png() -> bytes:
  # One grey pixel. The deflate block is stored, so the bytes do not depend on the
  # version of zlib.
  row = b'\x00\x80'
  stored = b'\x01' + struct.pack('<HH', len(row), len(row) ^ 0xFFFF) + row
  data = b'\x78\x01' + stored + struct.pack('>I', zlib.adler32(row))
  header = struct.pack('>IIBBBBB', 1, 1, 8, 0, 0, 0, 0)
  chunks = chunk(b'IHDR', header) + chunk(b'IDAT', data) + chunk(b'IEND', b'')
  return b'\x89PNG\r\n\x1a\n' + chunks


def bmp() -> bytes:
  # One grey pixel of 24 bits, its row padded to four bytes.
  pixel = b'\x80\x80\x80\x00'
  info = struct.pack('<IiiHHIIiiII', 40, 1, 1, 1, 24, 0, len(pixel), 2835, 2835, 0, 0)
  start = 14 + len(info)
  return b'BM' + struct.pack('<IHHI', start + len(pixel), 0, 0, start) + info + pixel


def huffman(table: int) -> bytes:
  # A table of the one code 0 of length 1 for the symbol 0: category 0 for DC, the
  # end of block for AC.
  return b'\xff\xc4\x00\x14' + bytes([table, 1]) + b'\x00' * 15 + b'\x00'


def jpeg() -> bytes:
  # One grey pixel of a baseline JPEG: a DC difference of 0 and the end of block, the
  # two bits 00 of the scan padded with ones.
  jfif = b'\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00'
  tables = b'\xff\xdb\x00\x43\x00' + b'\x01' * 64 + huffman(0x00) + huffman(0x10)
  frame = b'\xff\xc0\x00\x0b\x08\x00\x01\x00\x01\x01\x01\x11\x00'
  scan = b'\xff\xda\x00\x08\x01\x01\x00\x00\x3f\x00\x3f'
  return jfif + tables + frame + scan + b'\xff\xd9'


def attachment(mime: str, name: str, data: bytes) -> dict[str, object]:
  # A file part opencode makes of a file the prompt names.
  encoded = base64.b64encode(data).decode('ascii')
  return {
    'type': 'file',
    'mime': mime,
    'filename': name,
    'url': f'data:{mime};base64,{encoded}',
  }


def images(*parts: dict[str, object]) -> dict[str, object]:
  rows = started()
  add(rows, 10, user(10), *parts)
  return import_case(rows.database())


def event(rows: OpencodeSql, number: int, kind: str, data: dict[str, object]) -> None:
  moment = BASE_MS + number * 10 - 5
  rows.insert('session_message', {
    'id': f'evt_{number}',
    'session_id': SESSION,
    'type': kind,
    'time_created': moment,
    'time_updated': moment,
    'data': json.dumps({
      **data,
      'time': {
        'created': moment,
      },
    }),
  })


def shared(rows: OpencodeSql) -> None:
  # The project, the share with its secret and the todo of LosslessTest.full_session.
  project(rows)
  rows.session(SESSION, 0, share_url=SHARE_LINK, version='1.1.53')
  rows.insert('session_share', {
    'session_id': SESSION,
    'id': 'abc123',
    'secret': HIDDEN_VALUE,
    'url': SHARE_LINK,
    'time_created': BASE_MS,
    'time_updated': BASE_MS,
  })
  rows.insert('todo', {
    'session_id': SESSION,
    'content': 'write tests',
    'status': 'pending',
    'priority': 'high',
    'position': 0,
    'time_created': BASE_MS,
    'time_updated': BASE_MS,
  })


def lossless() -> dict[str, object]:
  # T:1504, T:1522, T:1530: LosslessTest.full_session T:1374-1475 of opencode 1.1.53,
  # with the events before the first and the second message.
  rows = OpencodeSql()
  shared(rows)
  event(rows, 1, 'agent-switched', {
    'agent': 'build',
  })
  event(rows, 2, 'model-switched', {
    'model': {
      'id': 'm2',
      'providerID': 'p',
    },
  })
  diffs = {
    'diffs': [{
      'file': 'a.py',
      'before': 'x\n',
      'after': 'y\n',
      'additions': 1,
      'deletions': 1,
    }],
  }
  image = attachment('image/png', 'pixel.png', png())
  add(rows, 10, {**user(10), 'summary': diffs}, text('please'), image)
  data = reply(10, 20, finish='tool-calls', cost=0.25, tokens=usage(10, 5))
  add(rows, 20, data, *full_tools())
  error = {
    'name': 'APIError',
    'data': {
      'message': 'bad gateway',
      'isRetryable': False,
      'responseHeaders': {
        'Set-Cookie': '_cfuvid=1',
        'request-id': 'req_1',
      },
    },
  }
  add(rows, 30, reply(10, 30, error=error), finished(1, 1, 0))
  add(rows, 40, user(40), {'type': 'compaction', 'auto': True})
  summary = reply(
    40,
    41,
    summary=True,
    mode='compaction',
    agent='compaction',
    finish='stop',
  )
  add(rows, 41, summary, text('summary text'), reasoning('why'))
  return import_case(rows.database())


CASES = {
  'import-step-finish-only': step_finish_only(),
  'import-tokens-without-parts': without_parts(cost=0.5, tokens=usage(5, 6)),
  'import-cost-without-parts': without_parts(cost=0.5),
  'import-total-without-parts': without_parts(tokens=usage(total=9)),
  'import-empty-replies': empty_replies(),
  'import-tail-user-model-change': after_user('m2'),
  'import-tail-user-text': after_user('m1'),
  'import-tail-ordinary': ordinary(),
  'import-tail-empty-reply': empty_reply(),
  'import-tail-reply-model-change': after_reply('model'),
  'import-tail-reply-text': after_reply('user'),
  'import-tail-reply-last': after_reply(None),
  'import-tail-user-last': after_user('m1', follower=False),
  'import-tail-deleted': deleted_tail(),
  'import-tail-custom': custom_tail(),
  'import-images': images(
    attachment('image/png', 'pixel.png', png()),
    attachment('image/jpeg', 'pixel.jpg', jpeg()),
  ),
  'import-image-bmp': images(attachment('image/bmp', 'pixel.bmp', bmp())),
  'import-image-svg': images(attachment('image/svg+xml', 'pixel.svg', SVG)),
  'import-lossless': lossless(),
}

FIXTURES: dict[str, object] = {}
