# Opt-in canonicalization for the two random outputs of archive naming.
#
# A case names the index files whose new backup name and the sessions whose appended
# `session_info` entries carry random values; everything else keeps a literal
# comparison. Every replacement is validated first, and a failure is reported as a
# difference instead of being hidden, so a broken command cannot pass by accident.
# The modules of this directory are scripts, not a package, so there is no __init__.py.

# cspell:ignore ufeff noncanonical
# ruff: noqa: INP001
from __future__ import annotations

import json
import re
import stat
from contextlib import closing
from datetime import UTC, datetime
from typing import TYPE_CHECKING

# MegaLinter runs pyright with no search path to the modules of this directory.
from inputs import (  # pyright: ignore[reportMissingImports]
  CaseError,
  accessible,
  entries,
  path_list,
  path_map,
  relative_path,
)

if TYPE_CHECKING:
  from pathlib import Path

  from inputs import Result  # pyright: ignore[reportMissingImports]

STAMP = re.compile(r'([0-9]{8}T[0-9]{6}Z)(.*)', re.ASCII)
ENTRY_ID = re.compile(
  r'(?:[0-9a-f]{8}|[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})',
)
DECODER = json.JSONDecoder()
NS = 1_000_000_000


class OutputError(Exception):
  pass


def member_spans(line: str) -> dict[str, tuple[int, int]]:
  # Spans of the top-level string members of one JSON line.
  # Only lines that json.loads already accepted reach this, so raw_decode skips whole
  # nested values and a nested or quoted id is never rewritten.
  spans: dict[str, tuple[int, int]] = {}
  index = len(line) - len(line.lstrip())
  index += 1
  while True:
    index += len(line[index:]) - len(line[index:].lstrip())
    if line[index] == '}':
      return spans
    key, end = DECODER.raw_decode(line, index)
    start = line.index(':', end) + 1
    start += len(line[start:]) - len(line[start:].lstrip())
    _, index = DECODER.raw_decode(line, start)
    if key in spans and key in {'type', 'id', 'parentId'}:
      message = f'duplicate {key} in a session entry'
      raise OutputError(message)
    spans[key] = start, index
    index += len(line[index:]) - len(line[index:].lstrip())
    if line[index] == ',':
      index += 1


def parsed_records(text: str) -> list[tuple[int, dict[str, object]]]:
  found = []
  for line_number, line in enumerate(text.split('\n')):
    try:
      # A BOM before the header would hide it, and its id with it.
      value = json.loads(line.removeprefix('\ufeff') if line_number == 0 else line)
    except ValueError:
      continue
    if isinstance(value, dict):
      found.append((line_number, value))
  return found


def canonical_id(line: str, start: int, end: int) -> str:
  token = line[start:end]
  if token != json.dumps(json.loads(token)):
    # An escape or a space inside the value is a difference of the command.
    message = f'noncanonical string token {token}'
    raise OutputError(message)
  return token


def check_new(
  record: dict[str, object],
  ids: list[object],
  prior: set[object],
  parent: object,
) -> None:
  entry_id = record.get('id')
  if not isinstance(entry_id, str) or not ENTRY_ID.fullmatch(entry_id):
    message = f'invalid new session_info id {entry_id!r}'
    raise OutputError(message)
  if entry_id in prior or ids.count(entry_id) != 1:
    message = f'non-unique new session_info id {entry_id}'
    raise OutputError(message)
  if 'parentId' not in record or record['parentId'] != parent:
    message = f'wrong parentId {record.get("parentId")!r} of {entry_id}'
    raise OutputError(message)


def canon_entries(original: str, output: str) -> str:
  # Replaces the ids of the `session_info` entries appended to a named session.
  before = parsed_records(original)
  after = parsed_records(output)
  if len(after) <= len(before):
    # Nothing was appended: keep the literal comparison, an in-place rewrite of an
    # existing entry must not turn into an accepted difference.
    return output
  ids = [record['id'] for _, record in after if isinstance(record.get('id'), str)]
  # editorconfig-checker-disable
  prior = {record['id']
           for _, record in before if isinstance(record.get('id'), str)}
  # editorconfig-checker-enable
  lines = output.split('\n')
  parent: str | None = None
  tokens: dict[str, str] = {}
  for position, (line_number, record) in enumerate(after):
    kind, entry_id = record.get('type'), record.get('id')
    if kind == 'session':
      continue
    if position >= len(before) and kind == 'session_info':
      check_new(record, ids, prior, parent)
      entry_id = str(entry_id)
      line = lines[line_number]
      spans = member_spans(line)
      tokens[entry_id] = f'<new-id:{len(tokens) + 1}>'
      changes = [(spans['id'], tokens[entry_id])]
      if parent is not None and parent in tokens:
        changes.append((spans['parentId'], tokens[parent]))
      for (start, end), token in sorted(changes, reverse=True):
        canonical_id(line, start, end)
        line = line[:start] + json.dumps(token) + line[end:]
      lines[line_number] = line
    if isinstance(entry_id, str):
      parent = entry_id
  return '\n'.join(lines)


def migrated_name(name: str, started: int, ended: int) -> str | None:
  # The canonical name of a fresh backup, or None if it stays literal.
  match = STAMP.fullmatch(name)
  if match is None:
    return None
  stamp, suffix = match.groups()
  try:
    parsed = datetime.strptime(stamp, '%Y%m%dT%H%M%SZ').replace(tzinfo=UTC)
  except ValueError:
    return None
  dashes = str.maketrans('', '', '-:')
  second_text = parsed.isoformat(timespec='seconds')[:19]
  if f'{second_text.translate(dashes)}Z' != stamp:
    return None
  second = int(parsed.timestamp())
  return f'<utc>{suffix}' if started // NS <= second <= ended // NS else None


def input_files(root: Path, case: dict[str, object]) -> set[Path]:
  # The regular files the compared call starts with: those of the case, and with a
  # history those it made too.
  files = set(path_map(case, 'files'))
  if case.get('history'):
    with closing(entries(root)) as walked:
      files.update(
        path.relative_to(root) for path, info in walked if stat.S_ISREG(info.st_mode)
      )
  return files


class Normalizations:
  def __init__(self, root: Path, case: dict[str, object]) -> None:
    self.indexes = path_list(case, 'migrated_indexes')
    self.sessions: dict[str, str] = {}
    self.existing: set[str] = set()
    sessions = path_map(case, 'named_sessions')
    if not self.indexes and not sessions:
      return
    files = input_files(root, case)
    for index in self.indexes:
      if index.name != 'archived-sessions.json' or index not in files:
        message = f'migrated_indexes lists {index}, which is no input index file'
        raise CaseError(message)
    sources = {
      target: relative_path(source)
      for target, source in sessions.items()
    }
    for target, source in sources.items():
      if target.suffix != '.jsonl' or source.suffix != '.jsonl' or source not in files:
        message = f'named_sessions maps {target} to {source}, which is no input session'
        raise CaseError(message)
    by_source: dict[Path, list[Path]] = {}
    for target, source in sources.items():
      by_source.setdefault(source, []).append(target)
    with closing(entries(root)) as walked:
      for path, info in walked:
        relative = path.relative_to(root)
        self.existing.add(relative.as_posix())
        if relative not in by_source:
          continue
        with accessible(path, stat.S_IMODE(info.st_mode), stat.S_IRUSR):
          original = path.read_bytes().decode('utf-8')
        for target in by_source[relative]:
          self.sessions[target.as_posix()] = original

  def content(self, name: str, text: str) -> str:
    if name not in self.sessions:
      return text
    try:
      return canon_entries(self.sessions[name], text)
    except OutputError as error:
      message = f'{name}: {error}'
      raise OutputError(message) from error

  def names(self, tree: dict[str, Result], started: int, ended: int) -> dict[str, Result]:
    # Renames the fresh backups of the declared indexes, keeping every other name.
    prefixes = {index.as_posix() + '.migrated-'
                for index in self.indexes}
    renamed: dict[str, str] = {}
    for name, entry in tree.items():
      if name in self.existing or entry.get('kind') != 'file':
        continue
      for prefix in prefixes:
        # Only a file next to the index is its backup, a path below a directory
        # of that name stays literal.
        if name.startswith(prefix) and '/' not in name[len(prefix):]:
          canonical = migrated_name(name[len(prefix):], started, ended)
          if canonical is None:
            message = f'{name}: invalid migrated UTC stamp or outside the run window'
            raise OutputError(message)
          renamed[name] = prefix + canonical
    result: dict[str, Result] = {}
    for name, entry in tree.items():
      key = renamed.get(name, name)
      if key in result:
        message = f'{key}: one path twice after normalization'
        raise OutputError(message)
      item = entry
      links = entry.get('links')
      if isinstance(links, list):
        names = (str(other) for other in links)
        item = {
          **entry,
          'links': sorted(renamed.get(other, other) for other in names),
        }
      result[key] = item
    return result
