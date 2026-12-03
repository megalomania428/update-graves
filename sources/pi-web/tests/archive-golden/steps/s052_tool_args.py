# Fixtures of step 052: the pi names and arguments of opencode tool calls and the
# blocks of attachments.

# cspell:ignore Csvg QUJD QUJDRA QUJDREU QUJDREVG todowrite
from __future__ import annotations

import json
from typing import TYPE_CHECKING, Protocol

if TYPE_CHECKING:
  from collections.abc import Callable
  from types import ModuleType

# The arguments have no mode of their own until the opencode import, so the step adds
# no golden case.
CASES: dict[str, dict[str, object]] = {}

DONE = 'done'
NEW = '1.2.16'
OLD = '1.1.53'
OLD_OUTPUT = '<file>\n00011| x'
NEW_OUTPUT = '<path>/w/a.py</path>\n<content>\n10: x'


class ScriptWriter(Protocol):
  # The step uses only script, encode and lines of Writer. Writer.call takes only
  # positional script functions, but PiArguments takes output and version by name and
  # Attachment is a class, so the step writes the lines itself.
  script: ModuleType
  lines: list[str]

  def encode(self, value: object) -> object:
    ...


def read(
  offset: object,
  output: str | None,
  version: str | None,
) -> tuple[str, dict[str, object], str | None, str | None]:
  return ('read', {
    'filePath': 'a.py',
    'limit': 5,
    'offset': offset,
  }, output, version)


def part(url: object, mime: object = 'image/x') -> dict[str, object]:
  return {
    'mime': mime,
    'type': 'file',
    'url': url,
  }


# The keys of an input go in sorted order, as the line writes them, so that the order
# of kept is the same in Python and TypeScript.
CALLS: tuple[tuple[str, dict[str, object], str | None, str | None], ...] = (
  # The translation tests of the script.
  (
    'edit',
    {
      'filePath': 'a.py',
      'newString': 'y',
      'oldString': 'x',
      'replaceAll': True,
    },
    DONE,
    NEW,
  ),
  ('write', {
    'content': 'z',
    'filePath': 'b.py',
  }, DONE, NEW),
  ('bash', {
    'command': 'ls',
    'description': 'list',
    'timeout': 120000,
  }, DONE, NEW),
  ('bash', {
    'command': 'ls',
    'timeout': 1500,
  }, DONE, NEW),
  ('grep', {
    'include': '*.py',
    'path': 'src',
    'pattern': 'x',
  }, DONE, NEW),
  ('glob', {
    'path': 'docs',
    'pattern': '*.md',
  }, DONE, NEW),
  ('list', {
    'ignore': ['dist'],
    'path': 'src',
  }, DONE, NEW),
  ('todowrite', {
    'todos': [{
      'content': 'a',
    }],
  }, DONE, NEW),
  ('mcp_search', {
    'query': 'q',
  }, DONE, NEW),
  # A key pi uses stays only in the custom entry.
  ('grep', {
    'glob': '*.md',
    'include': '*.py',
    'pattern': 'x',
  }, DONE, NEW),
  read(10, OLD_OUTPUT, NEW),
  read(10, NEW_OUTPUT, OLD),
  read(0, '<path>/w/a.py</path>', NEW),
  read(10, None, OLD),
  read(10, None, 'v1.2.16'),
  # The last release that read from 0, the first one from 1, one with a shorter part,
  # a suffix, versions that do not parse and the output of an image read of 1.1.59
  # without a mark.
  read(10, None, '1.1.59'),
  read(10, None, '1.1.60'),
  read(10, None, '1.1.9'),
  read(10, None, 'v1.1.59-beta.1'),
  read(0, None, '1.1.59'),
  read(0, None, 'local'),
  read(10, None, None),
  read(10, 'Image read successfully', OLD),
  # Offsets that are no integer stay as they are, a string of old opencode included.
  read('10', None, OLD),
  read(offset=True, output=None, version=OLD),
  read(None, None, OLD),
  ('read', {
    'filePath': 'a.py',
  }, DONE, NEW),
  ('read', {}, DONE, NEW),
  # Timeouts: zero, fractions of a second and values that are no number.
  ('bash', {
    'command': 'ls',
    'timeout': 0,
  }, DONE, NEW),
  ('bash', {
    'command': 'ls',
    'timeout': 999,
  }, DONE, NEW),
  ('bash', {
    'command': 'ls',
    'timeout': 2500.5,
  }, DONE, NEW),
  ('bash', {
    'command': 'ls',
    'timeout': True,
  }, DONE, NEW),
  ('bash', {
    'command': 'ls',
    'timeout': '60',
  }, DONE, NEW),
  ('bash', {
    'command': 'ls',
    'timeout': None,
  }, DONE, NEW),
  # Part of an edit, and keys pi uses: a key the table fills wins, an unused one stays.
  ('edit', {
    'filePath': 'a.py',
    'oldString': 'x',
  }, DONE, NEW),
  (
    'edit',
    {
      'edits': 5,
      'filePath': 'a.py',
      'newString': 'y',
      'path': 'z',
    },
    DONE,
    NEW,
  ),
  ('edit', {
    'edits': [{
      'oldText': 'x',
    }],
    'path': 'z',
  }, DONE, NEW),
  ('grep', {
    'glob': '*.md',
    'pattern': 'x',
  }, DONE, NEW),
  # Tools without a pi counterpart, keys of the prototype of objects included.
  ('apply_patch', {
    'patchText': '*** Begin Patch',
  }, DONE, NEW),
  (
    'task',
    {
      'description': 'd',
      'prompt': 'p',
      'subagent_type': 'general',
    },
    DONE,
    NEW,
  ),
  (
    'toString',
    {
      '__proto__': {
        'a': 1,
      },
      'constructor': 'x',
      'hasOwnProperty': 1,
    },
    DONE,
    NEW,
  ),
)

# Only canonical base64 here: the size of other base64 and the case of the scheme
# differ from Python by the answers of the user, which toolArgs.test.ts checks.
PARTS = (
  # The image type tests of the script.
  part('data:image/png;base64,QUJD'),
  part('data:image/jpeg;base64,QUJD'),
  part('data:IMAGE/PNG;charset=x;base64,QUJD'),
  part('data:image/bmp;base64,QUJDRA=='),
  part('data:image/svg+xml,%3Csvg%2F%3E'),
  part('data:image/svg+xml;base64,PHN2Zz4='),
  # The other image types of pi, the type of the part and spaces around the type.
  part('data:image/gif;base64,R0lGOA=='),
  part('data:image/webp;base64,UklGRg=='),
  part('data:;base64,QUJD', 'IMAGE/PNG'),
  part('data: image/png ;base64,QUJD'),
  # Base64 of other types with two, one and no padding signs and with nothing.
  part('data:application/pdf;base64,QUJDRA==', 'application/pdf'),
  part('data:application/pdf;base64,QUJDREU=', 'application/pdf'),
  part('data:application/pdf;base64,QUJDREVG', 'application/pdf'),
  part('data:application/pdf;base64,', 'application/pdf'),
  # Percent data: an escape is one byte, a broken one and + stay, other characters
  # take their UTF-8 bytes.
  part('data:text/plain,a%2Cb%zz%4', 'text/plain'),
  part('data:text/plain;charset=utf-8,\u0444%41+x', 'text/plain'),
  part('data:text/plain,%%41', 'text/plain'),
  part('data:,abc', ''),
  part('data:image/png,%89PNG', 'image/png'),
  part('data:text/plain;base64;x=y,QUJD', 'text/plain'),
  # Links, a URL without data and parts without usable fields.
  part('file:///w/a.pdf', 'application/pdf'),
  part('https://example.com/a,b.png', 'image/png'),
  part('data:text/plain', 'text/plain'),
  part('', 'text/plain'),
  {
    'type': 'file',
  },
  part(5, 7),
)


def pi_arguments(
  script: ModuleType,
  tool: str,
  given: dict[str, object],
  output: object,
  version: str | None,
) -> object:
  arguments = script.PiArguments(tool, given, output=output, version=version)
  return {
    'name': arguments.name,
    'values': arguments.values,
    'kept': arguments.kept,
  }


def attachment_block(script: ModuleType, item: dict[str, object]) -> object:
  return script.Attachment.of(item).block()


def record(
  writer: ScriptWriter,
  name: str,
  adapter: Callable[..., object],
  *given: object,
) -> None:
  # The line Writer.call writes; no input here raises.
  line = {
    'fn': name,
    'args': writer.encode(given),
    'result': writer.encode(adapter(writer.script, *given)),
  }
  writer.lines.append(json.dumps(line, sort_keys=True))


def tool_args_fixtures(writer: ScriptWriter) -> None:
  for call in CALLS:
    record(writer, 'pi_arguments', pi_arguments, *call)
  for item in PARTS:
    record(writer, 'attachment_block', attachment_block, item)


# File name in the fixtures directory -> function that fills it.
FIXTURES = {
  'tool-args.jsonl': tool_args_fixtures,
}
