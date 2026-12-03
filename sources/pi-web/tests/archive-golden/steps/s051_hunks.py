# Fixtures of step 051: the edit details of pi built from the hunks of a unified diff.

from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
  from .common import Writer

# The details have no mode of their own until the opencode import, so the step adds
# no golden case.
CASES: dict[str, dict[str, object]] = {}

# The hunks of the details tests of the script.
HUNKS = (
  '--- a.py\n+++ a.py\n@@ -10,3 +10,3 @@\n x\n-y\n+Y\n z\n'
  '@@ -40,2 +40,3 @@\n p\n+q\n r\n'
)
FIRST = '--- a.py\n+++ a.py\n@@ -1,1 +1,1 @@\n-x\n+y\n'
SECOND = '--- b.md\n+++ b.md\n@@ -0,0 +1,1 @@\n+new\n'
UNDERLINE = '=' * 67
# The form trimDiff of opencode leaves: the common indent of the body lines is cut,
# a blank line keeps its sign alone, a line of +++ or --- is left as it is.
TRIMMED = (
  f'Index: /w/a.py\n{UNDERLINE}\n--- /w/a.py\n+++ /w/a.py\n'
  '@@ -10,4 +10,4 @@\n if x:\n-    a = 1\n+    a = 2\n \n return a\n'
)
TRIMMED_PLUS = (
  f'Index: /w/b.c\n{UNDERLINE}\n--- /w/b.c\n+++ /w/b.c\n'
  '@@ -3,3 +3,3 @@\n x = 0;\n-y = 1;\n+++i;\n z = 2;\n'
)
# Every patch ends where its hunks end or has no final line break, so no fixture shows
# the empty line Python adds to a hunk short of its lines.
PATCHES = (
  HUNKS,
  FIRST,
  SECOND,
  TRIMMED,
  TRIMMED_PLUS,
  # Counts left out and text after the header.
  '@@ -3 +3 @@ def f():\n-a\n+b\n',
  # Empty sides: an insertion and a deletion at the end.
  '@@ -5,0 +6,2 @@\n+x\n+y\n',
  '@@ -7,2 +6,0 @@\n-x\n-y\n',
  # No space before the closing @@: no hunk at all.
  '@@ -1,1 +1,1@@\n-a\n+b\n',
  # CRLF line breaks, from apply_patch on a CRLF file.
  '--- a.txt\r\n+++ a.txt\r\n@@ -1,3 +1,2 @@\r\n a\r\n-b\r\n \r\n',
  # A lone CR inside a line stays, one final CR goes.
  '@@ -1,1 +0,0 @@\n-a\rb\n',
  '@@ -1,1 +1,1 @@\n-x\n+x\r\n',
  '@@ -1,1 +1,1 @@\n-a\r\r\n+b\n',
  # Markers of a missing final line break take no line.
  (
    '@@ -1,2 +1,2 @@\n a\n-b\n\\ No newline at end of file\n+c\n'
    '\\ No newline at end of file\n'
  ),
  # Lines of a sign alone and an empty line as context.
  '@@ -1,4 +1,4 @@\n \n-\n+\n\n x\n',
  # No hunks, nothing at all and context only.
  f'Index: a.txt\n{UNDERLINE}\n--- a.txt\n+++ a.txt\n',
  '',
  '@@ -1,2 +1,2 @@\n a\n b\n',
  # The width comes from the declared ends of all hunks: 102 and 10 here.
  '@@ -8,3 +8,3 @@\n a\n-b\n+c\n d\n@@ -98,5 +98,5 @@\n e\n-f\n+g',
  '@@ -9,1 +9,2 @@\n-a\n+b\n+c\n',
  # An unknown sign ends a hunk, the next header starts another.
  '@@ -1,3 +1,3 @@\n a\n*junk\n b\n@@ -10,1 +10,1 @@\n-x\n+y\n',
  # Lines past both counts are left out.
  '@@ -1,1 +1,1 @@\n-a\n+b\n c\n+d\n',
  # One side may go below zero while the other has lines left.
  '@@ -1,2 +1,1 @@\n-a\n+b\n+c\n-d\n',
  # A header inside a hunk short of its lines starts the next one.
  '@@ -1,3 +1,3 @@\n a\n@@ -20,1 +20,1 @@\n-x\n+y\n',
  # Below an insertion the old and new numbers differ: a line of - and the context take
  # the old number, a line of + the new one.
  '@@ -20,2 +21,2 @@\n a\n-b\n+c\n',
  '@@ -1,2 +1,3 @@\n a\n+b\n c\n@@ -10,2 +11,2 @@\n x\n-y\n+z\n',
)
# Path and change of a file in the metadata of an edit or apply_patch call.
CHANGES: tuple[tuple[str, dict[str, object]], ...] = (
  ('a.txt', {
    'file': 'a.txt',
    'before': 'x\n',
    'after': 'y\n',
    'patch': HUNKS,
  }),
  ('p.txt', {
    'before': '',
    'after': '',
    'patch': FIRST,
  }),
  ('b.md', {
    'type': 'add',
    'before': '',
    'after': 'new\n',
    'diff': SECOND,
  }),
  ('a.py', {
    'file': 'a.py',
    'patch': HUNKS,
    'additions': 2,
    'deletions': 1,
  }),
  ('a.py', {
    'before': 'x\n',
    'patch': FIRST,
  }),
  ('a.py', {
    'before': None,
    'after': 'y\n',
    'patch': FIRST,
  }),
  ('a.py', {
    'before': 5,
    'after': 'y\n',
  }),
  ('a.py', {
    'patch': FIRST,
    'diff': SECOND,
  }),
  ('b.md', {
    'patch': '',
    'diff': SECOND,
  }),
  ('b.md', {
    'patch': 5,
    'diff': SECOND,
  }),
  ('a.py', {
    'patch': ' ',
    'diff': SECOND,
  }),
  ('a.py', {
    'patch': 'Index: a.py\n',
    'diff': SECOND,
  }),
  ('a.py', {
    'patch': '',
    'diff': '',
  }),
  ('a.py', {}),
  # The change of opencode before v1.4.0 has the file and both texts, no patch.
  ('a.py', {
    'file': 'a.py',
    'before': 'x\n',
    'after': 'y\n',
  }),
)


def hunks_fixtures(writer: Writer) -> None:
  for patch in PATCHES:
    writer.call('patch_details', patch)
  for path, change in CHANGES:
    writer.call('file_details', path, change)


# File name in the fixtures directory -> function that fills it.
FIXTURES = {
  'hunks.jsonl': hunks_fixtures,
}
