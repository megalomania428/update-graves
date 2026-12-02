# Fixtures of step 020: the helpers of the shared module.
# cspell:ignore CWDS

from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
  from .common import Writer

# The helpers have no mode of their own, so the step adds no golden case.
CASES: dict[str, dict[str, object]] = {}

# Working directories as pi and pi-web store them in headers and records, and the
# empty one Python takes when a record has none.
CWDS = (
  '/home/user/project',
  '/home/user/my project',
  '/home/user/a:b',
  '/home/user/a\\b',
  '/home/user/\u0444',
  '/home/user/\U0001f600',
  '/',
  '',
  # Not canonical: Python changes them, the relative ones it keeps.
  '/home/user/project/',
  '/home/user/./project',
  '/home/user/../user/project',
  '/home/user//project',
  '//home/user',
  '///home/user',
  '/..',
  '/.',
  'relative/./dir/',
)
# JSON values a record may hold where a text is expected.
TEXTS: tuple[object, ...] = ('text', '', None, 1, 1.5, True, [], {})


def common_fixtures(writer: Writer) -> None:
  for cwd in CWDS:
    writer.call('canonical_cwd', cwd)
    writer.call('project_dir_name', cwd)
  for value in TEXTS:
    writer.call('text_of', value)


# File name in the fixtures directory -> function that fills it.
FIXTURES = {
  'common.jsonl': common_fixtures,
}
