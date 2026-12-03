# Fixtures of step 055: an apply_patch of opencode on several files split into one pi
# call per file, and the call on one file that keeps its id.

# cspell:ignore QUJD crlf lsp ufeff unsplit
from __future__ import annotations

import json
from typing import TYPE_CHECKING

from .s054_tool_plan import FINISHED, tool, tool_plan

if TYPE_CHECKING:
  from .s054_tool_plan import Plan, ScriptWriter

# The split has no mode of its own until the opencode import, so the step adds no golden
# case.
CASES: dict[str, dict[str, object]] = {}

HEAD = 'Success. Updated the following files:\n'
TWO_FILES = (
  '*** Begin Patch\n*** Update File: a.py\n@@\n-x\n+y\n*** Add File: b.md\n+new\n'
  '*** End Patch\n'
)
FIRST = '--- a.py\n+++ a.py\n@@ -1,1 +1,1 @@\n-x\n+y\n'
SECOND = '--- b.md\n+++ b.md\n@@ -0,0 +1,1 @@\n+new\n'
SUMMARY = f'{HEAD}M a.py\nA b.md'
TRUNCATED = (
  '\n\n...20 bytes truncated...\n\nThe tool call succeeded but the output was '
  'truncated. Full output saved to: /tmp/tool_1\nUse Grep to search the full content '
  'or Read with offset/limit to view specific sections.'
)
ATTACHMENTS = [
  {
    'type': 'file',
    'mime': 'image/png',
    'url': 'data:image/png;base64,QUJD',
  },
  'not a part',
]


def lsp(path: str) -> str:
  # The LSP block opencode appends to the output for a file it changed.
  return (
    f'\n\nLSP errors detected in {path}, please fix:\n<diagnostics file="/w/{path}">'
    '\nERROR [1:1] bad\n</diagnostics>'
  )


def change(path: str, kind: str, **fields: object) -> dict[str, object]:
  # An item of metadata.files; the relative path is the path itself unless given.
  return {
    'filePath': f'/w/{path}',
    'relativePath': path,
    'type': kind,
    **fields,
  }


def two_patches() -> list[dict[str, object]]:
  # The files of an apply_patch as opencode 1.4 and later stores them.
  return [
    change('a.py', 'update', patch=FIRST),
    change('b.md', 'add', patch=SECOND),
  ]


def patch_tool(
  patch_text: object,
  output: str | None,
  files: object,
  **state: object,
) -> dict[str, object]:
  return tool(
    'apply_patch',
    {
      'patchText': patch_text,
    },
    output,
    metadata={
      'files': files,
    },
    **state,
  )


def split_plans() -> list[Plan]:
  # Patches the script splits, with the output split as well.
  moved = {
    'filePath': '/w/a.py',
    'relativePath': 'c.py',
    'type': 'move',
    'movePath': '/w/c.py',
    'patch': FIRST,
  }
  three = (
    '*** Begin Patch\n*** Update File: a.py\n*** Move to: c.py\n@@\n-x\n+y\n'
    '*** Delete File: b.md\n*** Add File: d.md\n+new\n*** End Patch'
  )
  crlf = (
    '*** Begin Patch\r\n\r\n*** Update File: a.py\r\n@@\r\n-x\r\n+y\r\n\r\n'
    '*** Add File: b.md\r\n+new\r\n*** End Patch\r\nafter the patch'
  )
  same = [
    change('a.py', 'update', patch=FIRST),
    change('a.py', 'update', patch=SECOND),
  ]
  mark_head = TWO_FILES.replace('*** Begin', '\x85*** Begin')
  mark_tail = TWO_FILES.replace('*** End Patch\n', '*** End Patch\x1c\x85\n')
  empty = TWO_FILES.replace('+y\n', '+y\n*** Add File:\u3000\n*** Add File:\u3000\n', 1)
  newline = 'b\r\u2028.md'
  return [
    (
      'prt_patch_texts',
      patch_tool(
        TWO_FILES,
        f'{SUMMARY}{lsp("b.md")}',
        [
          change('a.py', 'update', before='x\n', after='y\n'),
          change('b.md', 'add', before='', after='new\n'),
        ],
        attachments=ATTACHMENTS,
      ),
      '1.3.17',
      FINISHED,
      2,
    ),
    (
      'prt_patch_patches',
      patch_tool(TWO_FILES, SUMMARY, two_patches()),
      '1.15.13',
      FINISHED,
      0,
    ),
    (
      'prt_patch_move_delete',
      patch_tool(
        three,
        f'{HEAD}M c.py\nD b.md\nA d.md{lsp("d.md")}{lsp("c.py")}',
        [
          moved,
          change('b.md', 'delete', patch=''),
          change('d.md', 'add', patch=SECOND),
        ],
      ),
      '1.15.13',
      FINISHED,
      1,
    ),
    ('prt_patch_crlf', patch_tool(crlf, SUMMARY, two_patches()), '1.15.13', FINISHED, 0),
    (
      'prt_patch_space_first',
      patch_tool(
        TWO_FILES.replace('Patch\n', 'Patch\n\x1c\x85\u3000\n', 1),
        SUMMARY,
        two_patches(),
      ),
      '1.15.13',
      FINISHED,
      0,
    ),
    (
      'prt_patch_mark_head',
      patch_tool(mark_head, SUMMARY, two_patches()),
      '1.15.13',
      FINISHED,
      0,
    ),
    (
      'prt_patch_mark_tail',
      patch_tool(mark_tail, SUMMARY, two_patches()),
      '1.15.13',
      FINISHED,
      0,
    ),
    (
      'prt_patch_empty_path',
      patch_tool(empty, SUMMARY, two_patches()),
      '1.15.13',
      FINISHED,
      0,
    ),
    (
      'prt_patch_lsp_newline_path',
      patch_tool(
        TWO_FILES,
        f'{HEAD}M a.py\nA {newline}{lsp(newline)}',
        [
          change('a.py', 'update', patch=FIRST),
          change(newline, 'add', patch=SECOND),
        ],
      ),
      '1.15.13',
      FINISHED,
      0,
    ),
    (
      'prt_patch_astral_row',
      patch_tool(TWO_FILES, f'{HEAD}\U0001F600 a.py\nA b.md', two_patches()),
      '1.15.13',
      FINISHED,
      0,
    ),
    (
      'prt_patch_end_before_begin',
      patch_tool(f'*** End Patch\n{TWO_FILES}', SUMMARY, two_patches()),
      '1.15.13',
      FINISHED,
      0,
    ),
    (
      'prt_patch_same_path',
      patch_tool(TWO_FILES, f'{HEAD}M a.py\nM a.py', same),
      '1.15.13',
      FINISHED,
      0,
    ),
    (
      'prt_patch_lsp_blocks',
      patch_tool(
        TWO_FILES,
        f'{SUMMARY}{lsp("a.py")}{lsp("b.md")}{lsp("a.py")}',
        two_patches(),
      ),
      '1.15.13',
      FINISHED,
      0,
    ),
    (
      'prt_patch_odd_row',
      patch_tool(TWO_FILES, f'{HEAD}? a.py\nA b.md', two_patches()),
      '1.15.13',
      FINISHED,
      0,
    ),
  ]


def unsplit_output_plans() -> list[Plan]:
  # Patches the script splits while their output goes whole to the first call.
  same = [
    change('a.py', 'update', patch=FIRST),
    change('a.py', 'update', patch=SECOND),
  ]
  outputs = [
    ('prt_patch_other_output', 'something else'),
    ('prt_patch_output_lf', f'{SUMMARY}\n'),
    ('prt_patch_output_order', f'{HEAD}A b.md\nM a.py'),
    ('prt_patch_lsp_unknown', f'{SUMMARY}{lsp("c.md")}'),
    ('prt_patch_truncated', f'{SUMMARY}{TRUNCATED}'),
    ('prt_patch_no_output', None),
  ]
  result: list[Plan] = [
    (part_id, patch_tool(TWO_FILES, output, two_patches()), '1.15.13', FINISHED, 0)
    for part_id, output in outputs
  ]
  result.append((
    'prt_patch_lsp_same_path',
    patch_tool(TWO_FILES, f'{HEAD}M a.py\nM a.py{lsp("a.py")}', same),
    '1.15.13',
    FINISHED,
    0,
  ))
  return result


def unsplit_plans() -> list[Plan]:
  # Patches on several files the script keeps as one call.
  texts: list[tuple[str, object]] = [
    ('prt_patch_no_begin', 'just text'),
    ('prt_patch_end_first', '*** End Patch\n*** Begin Patch\n*** Update File: a.py\n'),
    ('prt_patch_text_first', TWO_FILES.replace('Patch\n', 'Patch\nnote\n', 1)),
    ('prt_patch_mark_first', TWO_FILES.replace('Patch\n', 'Patch\n\ufeff\n', 1)),
    ('prt_patch_bom_marker', TWO_FILES.replace('*** Begin', '\ufeff*** Begin')),
    ('prt_patch_no_sections', '*** Begin Patch\n*** End Patch\n'),
    (
      'prt_patch_one_section',
      '*** Begin Patch\n*** Update File: a.py\n@@\n-x\n+y\n*** End Patch\n',
    ),
    ('prt_patch_no_text', None),
  ]
  result: list[Plan] = [
    (part_id, patch_tool(text, SUMMARY, two_patches()), '1.15.13', FINISHED, 0)
    for part_id, text in texts
  ]
  result += [
    (
      'prt_patch_files_object',
      patch_tool(TWO_FILES, SUMMARY, {}),
      '1.15.13',
      FINISHED,
      0,
    ),
    (
      'prt_patch_files_null',
      patch_tool(TWO_FILES, SUMMARY, [change('a.py', 'update', patch=FIRST), None]),
      '1.15.13',
      FINISHED,
      0,
    ),
    (
      'prt_patch_running',
      patch_tool(TWO_FILES, None, two_patches(), status='running'),
      '1.15.13',
      FINISHED,
      0,
    ),
  ]
  return result


def one_file_plans() -> list[Plan]:
  # An apply_patch on one file: its call keeps the id and takes the path of the file.
  one = '*** Begin Patch\n*** Update File: a.py\n@@\n-x\n+y\n*** End Patch\n'
  return [
    (
      'prt_patch_one',
      tool(
        'apply_patch',
        {
          'patchText': one,
          'path': '/w/other.py',
          'extra': 1,
          '__proto__': {
            'x': 1,
          },
        },
        'done',
        metadata={
          'files': [change('a.py', 'update', patch=FIRST)],
        },
        attachments=ATTACHMENTS,
      ),
      '1.15.13',
      FINISHED,
      1,
    ),
    (
      'prt_patch_one_bare',
      tool(
        'apply_patch',
        {},
        None,
        input='not an object',
        metadata={
          'files': [{}],
        },
      ),
      '1.15.13',
      FINISHED,
      0,
    ),
    (
      'prt_patch_one_diff',
      patch_tool(one, f'{HEAD}M a.py', [change('a.py', 'update', diff=FIRST)]),
      '1.3.17',
      FINISHED,
      0,
    ),
    (
      'prt_patch_one_texts',
      patch_tool(
        one,
        f'{HEAD}M a.py',
        [change('a.py', 'update', before='x\n', after='y\n', diff=FIRST)],
      ),
      '1.3.17',
      FINISHED,
      0,
    ),
  ]


def plans() -> list[Plan]:
  return [*split_plans(), *unsplit_output_plans(), *unsplit_plans(), *one_file_plans()]


def apply_patch_fixtures(writer: ScriptWriter) -> None:
  # The lines have the function name of step 054, so its vitest driver reads them.
  for given in plans():
    result = tool_plan(writer.script, *given)
    line = {
      'fn': 'tool_plan',
      'args': writer.encode(given),
      'result': writer.encode(result),
    }
    writer.lines.append(json.dumps(line, sort_keys=True))


# File name in the fixtures directory -> function that fills it.
FIXTURES = {
  'apply-patch.jsonl': apply_patch_fixtures,
}
