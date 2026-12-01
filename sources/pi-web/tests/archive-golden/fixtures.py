#!/usr/bin/env python3
# Writes the results of functions of convert-session-archive.py as JSONL fixtures for
# the vitest tests of pi-web-archive. Inputs come only from the forms pi, pi-web and
# opencode write, since the command reads other forms by the rules of Node.

# cspell:ignore jsonl
from __future__ import annotations

import argparse
import copy
import importlib
import importlib.util
import json
import sys
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
  from collections.abc import Callable, Sequence
  from types import ModuleType

HERE = Path(__file__).resolve().parent
SCRIPT = HERE.parents[1] / 'scripts' / 'convert-session-archive.py'
MODULE_NAME = 'convert_session_archive'
# Functions that change their first argument: the result is that argument after the call.
MUTATING = frozenset({'put_path', 'drop_path'})


def load_script() -> ModuleType:
  spec = importlib.util.spec_from_file_location(MODULE_NAME, SCRIPT)
  if spec is None or spec.loader is None:
    message = f'cannot load {SCRIPT}'
    raise ImportError(message)
  module = importlib.util.module_from_spec(spec)
  # Dataclasses of the script look their module up in sys.modules.
  sys.modules[MODULE_NAME] = module
  spec.loader.exec_module(module)
  return module


def encode(value: object, missing: object) -> object:
  # JSON has no MISSING and no bytes: they become tagged objects the tests decode.
  if value is missing:
    return {
      '$missing': True,
    }
  if isinstance(value, bytes):
    return {
      '$bytes': value.hex(),
    }
  if isinstance(value, (list, tuple)):
    return [encode(item, missing) for item in value]
  if isinstance(value, dict):
    return {
      str(key): encode(item, missing)
      for key, item in value.items()
    }
  return value


class Writer:
  def __init__(self, script: ModuleType) -> None:
    self.script = script
    self.lines: list[str] = []

  def call(self, name: str, *given: object) -> None:
    function: Callable[..., object] = getattr(self.script, name)
    line: dict[str, object] = {
      'fn': name,
      'args': self.encode(given),
    }
    # A copy keeps the constants of this script whole when a function changes them.
    args = copy.deepcopy(given)
    try:
      result = function(*args)
    except (TypeError, ValueError) as error:
      line['error'] = type(error).__name__
    else:
      line['result'] = self.encode(args[0] if name in MUTATING else result)
    self.lines.append(json.dumps(line, sort_keys=True))

  def encode(self, value: object) -> object:
    return encode(value, self.script.MISSING)

  def save(self, path: Path) -> None:
    path.write_text(''.join(f'{line}\n' for line in self.lines), encoding='utf-8')
    self.lines = []


def load_fixtures() -> dict[str, Callable[[Writer], None]]:
  # Every steps/s*.py adds its FIXTURES; a file name two steps give is a mistake.
  merged: dict[str, Callable[[Writer], None]] = {}
  owners: dict[str, str] = {}
  for path in sorted((HERE / 'steps').glob('s*.py')):
    module = importlib.import_module(f'steps.{path.stem}')
    for name, fill in module.FIXTURES.items():
      if name in owners:
        message = f'fixtures file {name!r} is in {owners[name]} and {path.stem}'
        raise ValueError(message)
      owners[name] = path.stem
      merged[name] = fill
  return merged


def main(argv: Sequence[str] | None = None) -> int:
  parser = argparse.ArgumentParser(description='Write the vitest fixtures.')
  parser.add_argument('out', type=Path, help='fixtures directory of sessionArchiveCli')
  options = parser.parse_args(argv)
  options.out.mkdir(parents=True, exist_ok=True)
  writer = Writer(load_script())
  for name, fill in load_fixtures().items():
    fill(writer)
    writer.save(options.out / name)
  return 0


if __name__ == '__main__':
  sys.exit(main())
