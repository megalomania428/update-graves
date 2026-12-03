# Fixtures of step 050: the edit details of pi built from the texts of a file.
# cspell:ignore ufeff ufeffa ufeffsame

from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
  from .common import Writer

# The details have no mode of their own until the opencode import, so the step adds
# no golden case.
CASES: dict[str, dict[str, object]] = {}

# The edit limit of the script: more added and removed lines than this go as blocks.
LIMIT = 2000


def lines(prefix: str, count: int, *, last_break: bool = True) -> str:
  # Distinct numbered lines, so no line of one text pairs with a line of another.
  text = ''.join(f'{prefix}{number}\n' for number in range(1, count + 1))
  return text if last_break else text[:-1]


THIRTY_LINES = lines('line ', 30, last_break=False)
HUNDRED_TWENTY = lines('row ', 120)
THIRTY_ROWS = lines('r', 30)
NORMALIZED = (
  '',
  'plain',
  'a\r\nb\r\n',
  'a\rb\r',
  '\ufeffa\r\nb',
  '\ufeff\ufeffa\n',
  'a\u2028b\n',
)
# Path, text before and text after; the first six are the details tests of the script.
SHORT = (
  (
    'a.txt',
    THIRTY_LINES,
    THIRTY_LINES.replace('line 3\n', 'LINE 3\nextra\n').replace('line 20\n', ''),
  ),
  ('f.txt', '', 'x\ny\n'),
  ('f.txt', 'a\nb', 'a\nb\n'),
  ('f.txt', 'a\nb\nc\n', 'a\nB\nc\n'),
  ('f.txt', 'a\nb\n', 'a\nc\n'),
  ('f.txt', '\ufeffa\r\nb\r\n', 'a\r\nc\r\n'),
  ('f.txt', 'a\rb\r', 'a\nB\n'),
  ('f.txt', 'same\n', 'same\n'),
  ('f.txt', '', ''),
  ('f.txt', '\ufeffsame\r\n', 'same\n'),
  ('f.txt', 'a\nb\n', ''),
  ('dir/\u0444\u0430\u0439\u043b one.txt', 'a\n', 'b\n'),
  (
    'f.txt',
    HUNDRED_TWENTY,
    HUNDRED_TWENTY.replace('row 5\n', 'ROW 5\n').replace('row 110\n', ''),
  ),
  # Eight equal lines between two changes join their hunks, nine do not.
  ('f.txt', THIRTY_ROWS, THIRTY_ROWS.replace('r5\n', 'R5\n').replace('r14\n', 'R14\n')),
  ('f.txt', THIRTY_ROWS, THIRTY_ROWS.replace('r5\n', 'R5\n').replace('r15\n', 'R15\n')),
)
EDGE = lines('edge', 10)
# Exactly the limit: the line diff of pi pairs the lines and keeps the anchor as context.
AT_LIMIT = (
  'f.txt',
  lines('o', 500) + 'anchor\n' + lines('p', 500),
  lines('n', 500) + 'anchor\n' + lines('m', 500),
)
# Beyond the limit: the common head and tail stay, the rest goes as two blocks.
OVER_LIMIT = (
  # Edges longer than the context and an anchor inside both blocks at exactly 2001
  # edits, where the pi path would keep the anchor as context.
  (
    'f.txt',
    EDGE + lines('o', 500) + 'anchor\n' + lines('p', 500) + EDGE,
    EDGE + lines('n', 500) + 'anchor\n' + lines('m', 501) + EDGE,
  ),
  # An empty old text and a new one without a final line break.
  ('f.txt', '', lines('n', LIMIT + 1, last_break=False)),
  # Only removed lines between short edges whose last line has no line break. A path
  # with non-ASCII characters and a space goes to the headers as it is.
  (
    'dir/\u0444\u0430\u0439\u043b one.txt',
    'h1\nh2\n' + lines('o', LIMIT + 1) + 't1\nt2',
    'h1\nh2\nt1\nt2',
  ),
  # Equal lines only: the common tail does not reach into the common head.
  ('f.txt', 'x\n' * 2003, 'x\n' * 2),
)


def diff_text_fixtures(writer: Writer) -> None:
  for text in NORMALIZED:
    writer.call('normalized_text', text)
  for path, before, after in (*SHORT, AT_LIMIT, *OVER_LIMIT):
    writer.call('text_details', path, before, after)


# File name in the fixtures directory -> function that fills it.
FIXTURES = {
  'diff-text.jsonl': diff_text_fixtures,
}
