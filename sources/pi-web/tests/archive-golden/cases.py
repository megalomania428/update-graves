#!/usr/bin/env python3
# Writes the case.json files of the golden cases. An existing case.json with other
# contents is never overwritten: its expected.json was captured for it.

from __future__ import annotations

import argparse
import importlib
import json
import sys
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
  from collections.abc import Sequence

HERE = Path(__file__).resolve().parent
STEPS = HERE / 'steps'


def load_cases() -> dict[str, dict[str, object]]:
  # Every steps/s*.py adds its CASES; a name two steps give is a mistake.
  merged: dict[str, dict[str, object]] = {}
  owners: dict[str, str] = {}
  for path in sorted(STEPS.glob('s*.py')):
    module = importlib.import_module(f'steps.{path.stem}')
    for name, value in module.CASES.items():
      if name in owners:
        message = f'case {name!r} is in {owners[name]} and {path.stem}'
        raise ValueError(message)
      owners[name] = path.stem
      merged[name] = value
  return merged


def say(text: str) -> None:
  sys.stdout.write(f'{text}\n')


def main(argv: Sequence[str] | None = None) -> int:
  parser = argparse.ArgumentParser(description='Write the golden case.json files.')
  parser.add_argument('--cases', type=Path, default=HERE / 'cases', help='case directory')
  options = parser.parse_args(argv)
  conflicts = 0
  for name, value in sorted(load_cases().items()):
    path = options.cases / name / 'case.json'
    text = json.dumps(value, indent=2, sort_keys=True) + '\n'
    if path.exists():
      if path.read_text(encoding='utf-8') != text:
        say(f'conflict: {path} differs, remove the case to write it anew')
        conflicts += 1
      continue
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding='utf-8')
    say(f'wrote {path}')
  return 1 if conflicts else 0


if __name__ == '__main__':
  sys.exit(main())
