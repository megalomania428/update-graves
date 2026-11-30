#!/usr/bin/env python3
# Writes the case.json files of the golden cases. An existing case.json with other
# contents is never overwritten: its expected.json was captured for it.

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
  from collections.abc import Sequence

HERE = Path(__file__).resolve().parent
DATA = ('--data-dir', 'data')
NAMING = (
  '--name-unnamed',
  '--pi',
  '{root}/no-pi',
  '--model',
  'provider/model',
  '--name-limit',
  '-1',
  '--name-timeout',
  '0.5',
)


def case(
  *args: str,
  dirs: Sequence[str] = (),
  env: dict[str, str] | None = None,
) -> dict[str, object]:
  return {
    'args': list(args),
    'dirs': list(dirs),
    'env': env or {},
    'files': {},
  }


# Step 1: command lines a person types, and data dirs that are missing or empty,
# where the converter has nothing to do.
CASES = {
  'error-unknown-option': case('--bogus', *DATA),
  'error-positional': case('stray', *DATA),
  'error-missing-value': case('--data-dir'),
  'error-option-as-value': case('--data-dir', '--dry-run'),
  'error-limit-not-integer': case('--name-unnamed', '--name-limit', 'many', *DATA),
  'error-limit-fraction': case('--name-unnamed', '--name-limit', '1.5', *DATA),
  'error-timeout-not-number': case('--name-unnamed', '--name-timeout', 'soon', *DATA),
  'error-flag-value': case('--dry-run=yes', *DATA),
  'error-double-dash': case(*DATA, '--'),
  'error-modes-reverse-repair': case('--reverse', '--repair', *DATA),
  'error-modes-repair-opencode': case('--repair', '--opencode', 'opencode.db', *DATA),
  'error-fix-mtime-forward': case('--fix-mtime', *DATA),
  'error-fix-mtime-reverse': case('--reverse', '--fix-mtime', *DATA),
  'error-naming-reverse': case('--reverse', '--name-unnamed', *DATA),
  'error-naming-repair': case('--repair', '--name-unnamed', *DATA),
  'error-before-help': case('--name-limit', 'many', '-h'),
  'help-long': case('--help'),
  'help-short': case('-h', *DATA),
  'help-after-unknown': case('--bogus', '-h'),
  'forward-missing': case(*DATA),
  'forward-empty': case(*DATA, dirs=['data']),
  'forward-dry-run-empty': case('--dry-run', *DATA, dirs=['data']),
  'forward-naming-empty': case(*NAMING, *DATA, dirs=['data']),
  'reverse-missing': case('--reverse', *DATA),
  'reverse-empty': case('--reverse', *DATA, dirs=['data']),
  'reverse-dry-run-missing': case('--reverse', '--dry-run', *DATA),
  'repair-missing': case('--repair', *DATA),
  'repair-empty': case('--repair', *DATA, dirs=['data']),
  'repair-dry-run-empty': case('--repair', '--dry-run', *DATA, dirs=['data']),
  'repair-fix-mtime-empty': case('--repair', '--fix-mtime', *DATA, dirs=['data']),
  'data-dir-equals-empty': case('--data-dir=data', dirs=['data']),
  'env-data-dir-empty': case(dirs=['data'], env={
    'PI_WEB_DATA_DIR': '{root}/data',
  }),
  'env-data-dir-relative-missing': case(env={
    'PI_WEB_DATA_DIR': 'data',
  }),
  'default-data-dir-missing': case(),
  'default-data-dir-empty': case(dirs=['home/.pi-web']),
  'opencode-missing-database': case('--opencode', 'opencode.db', *DATA),
}


def say(text: str) -> None:
  sys.stdout.write(f'{text}\n')


def main(argv: Sequence[str] | None = None) -> int:
  parser = argparse.ArgumentParser(description='Write the golden case.json files.')
  parser.add_argument('--cases', type=Path, default=HERE / 'cases', help='case directory')
  options = parser.parse_args(argv)
  conflicts = 0
  for name, value in sorted(CASES.items()):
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
