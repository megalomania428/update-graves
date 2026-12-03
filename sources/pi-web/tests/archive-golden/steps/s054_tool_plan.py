# Fixtures of step 054: the pi tool calls, results and custom entries of opencode tool
# parts, without the split of an apply_patch on several files, which is step 055.

# cspell:ignore filediff QUJD todowrite
from __future__ import annotations

import json
from typing import TYPE_CHECKING, Protocol

if TYPE_CHECKING:
  from types import ModuleType

  Plan = tuple[str, dict[str, object], str | None, int, int]

# Tool plans have no mode of their own until the opencode import, so the step adds no
# golden case.
CASES: dict[str, dict[str, object]] = {}


class ScriptWriter(Protocol):
  # The step uses only script, encode and lines of Writer. Writer.call takes only
  # functions of the script, but ToolPlan is a class whose calls the step sets up.
  script: ModuleType
  lines: list[str]

  def encode(self, value: object) -> object:
    ...


BASE_MS = 1_760_000_000_000
FINISHED = BASE_MS + 100
THIRTY_LINES = '\n'.join(f'line {number}' for number in range(1, 31))
HUNKS = (
  '--- a.py\n+++ a.py\n@@ -10,3 +10,3 @@\n x\n-y\n+Y\n z\n'
  '@@ -40,2 +40,3 @@\n p\n+q\n r\n'
)
TODOS = [{
  'content': 'a',
  'status': 'pending',
}]


# jscpd:ignore-start  # noqa: ERA001
def tool(
  name: str,
  given: dict[str, object],
  output: str | None = 'done',
  **state: object,
) -> dict[str, object]:
  # A completed opencode tool part unless the state says otherwise, as tool() of the
  # Python tests.
  body: dict[str, object] = {
    'status': 'completed',
    'input': given,
    'title': name,
    'metadata': {
      'truncated': False,
    },
    'time': {
      'start': BASE_MS + 50,
      'end': BASE_MS + 60,
    },
    **state,
  }
  if output is not None:
    body['output'] = output
  return {
    'type': 'tool',
    'callID': f'call_{name}',
    'tool': name,
    'state': body,
  }


# jscpd:ignore-end  # noqa: ERA001


def with_call_id(part: dict[str, object], call_id: object) -> dict[str, object]:
  changed = dict(part)
  if call_id is None:
    del changed['callID']
  else:
    changed['callID'] = call_id
  return changed


def plans() -> list[Plan]:
  # The part id, the data of the part, the version of the session, the finish time of
  # the message and the number of blocks before the calls.
  edit_after = THIRTY_LINES.replace('line 3\n', 'LINE 3\nextra\n')
  edit_after = edit_after.replace('line 20\n', '')
  aborted_bash = tool(
    'bash',
    {
      'command': 'make',
    },
    None,
    status='error',
    error='Tool execution aborted',
    metadata={
      'output': 'built a\n',
    },
  )
  found = [
    # ToolTranslationTest T:1061-1176: the nine tools with a pi counterpart.
    tool(
      'edit',
      {
        'filePath': 'a.py',
        'oldString': 'x',
        'newString': 'y',
        'replaceAll': True,
      },
    ),
    tool('write', {
      'filePath': 'b.py',
      'content': 'z',
    }),
    tool('bash', {
      'command': 'ls',
      'timeout': 120000,
      'description': 'list',
    }),
    tool('bash', {
      'command': 'ls',
      'timeout': 1500,
    }),
    tool('grep', {
      'pattern': 'x',
      'path': 'src',
      'include': '*.py',
    }),
    tool('glob', {
      'pattern': '*.md',
      'path': 'docs',
    }),
    tool('list', {
      'path': 'src',
      'ignore': ['dist'],
    }),
    tool('todowrite', {
      'todos': [{
        'content': 'a',
      }],
    }),
    tool('mcp_search', {
      'query': 'q',
    }),
    # T:1178-1191: a key pi uses stays only in the custom entry.
    tool('grep', {
      'pattern': 'x',
      'include': '*.py',
      'glob': '*.md',
    }),
  ]
  result: list[Plan] = [(f'prt_{index}', part, '1.2.16', FINISHED, 0)
                        for index, part in enumerate(found)]
  read = {
    'filePath': 'a.py',
    'offset': 10,
    'limit': 5,
  }
  failed = {
    'status': 'error',
    'error': 'failed',
  }
  result += [
    # T:1193-1221: the offset of read by its output, else by the session version.
    ('prt_read_old', tool('read', read, '<file>\n00011| x'), '1.2.16', FINISHED, 0),
    (
      'prt_read_new',
      tool('read', read, '<path>/w/a.py</path>\n<content>\n10: x'),
      '1.1.53',
      FINISHED,
      0,
    ),
    (
      'prt_read_zero',
      tool('read', {
        **read,
        'offset': 0,
      }, '<path>/w/a.py</path>'),
      '1.2.16',
      FINISHED,
      0,
    ),
    ('prt_read_failed_old', tool('read', read, None, **failed), '1.1.53', FINISHED, 0),
    ('prt_read_failed_new', tool('read', read, None, **failed), 'v1.2.16', FINISHED, 0),
    ('prt_read_no_version', tool('read', read, None, **failed), None, FINISHED, 0),
  ]
  result += [
    # DetailsTest T:1225-1248: an edit with both texts of the file.
    (
      'prt_edit_texts',
      tool(
        'edit',
        {
          'filePath': 'a.txt',
          'oldString': 'line 3',
          'newString': 'LINE 3\nextra',
        },
        metadata={
          'filediff': {
            'file': 'a.txt',
            'before': THIRTY_LINES,
            'after': edit_after,
          },
          'diff': 'Index: a.txt\n',
        },
      ),
      '1.2.16',
      FINISHED,
      2,
    ),
    # T:1263-1287: an edit with the hunks of its patch, which both the patch and the
    # diff of the metadata hold.
    (
      'prt_edit_hunks',
      tool(
        'edit',
        {
          'filePath': 'a.py',
          'oldString': 'y',
          'newString': 'Y',
        },
        metadata={
          'filediff': {
            'file': 'a.py',
            'patch': HUNKS,
          },
          'diff': HUNKS,
        },
      ),
      '1.15.13',
      FINISHED,
      1,
    ),
    # Only the diff of the metadata, an empty diff and an edit that failed.
    (
      'prt_edit_diff',
      tool('edit', {
        'filePath': 'a.py',
      }, metadata={
        'diff': HUNKS,
      }),
      '1.15.13',
      FINISHED,
      0,
    ),
    (
      'prt_edit_empty_diff',
      tool('edit', {
        'filePath': 'a.py',
      }, metadata={
        'diff': '',
      }),
      '1.15.13',
      FINISHED,
      0,
    ),
    (
      'prt_edit_failed',
      tool(
        'edit',
        {
          'filePath': 'a.py',
        },
        None,
        status='error',
        error='no match',
        metadata={
          'diff': HUNKS,
        },
      ),
      '1.15.13',
      FINISHED,
      0,
    ),
  ]
  result += [
    # T:1289-1310: write gets details only with both texts, an empty one included.
    (
      'prt_write_texts',
      tool(
        'write',
        {
          'filePath': 'w.txt',
          'content': 'b\n',
        },
        metadata={
          'filediff': {
            'before': 'a\n',
            'after': 'b\n',
          },
        },
      ),
      '1.2.16',
      FINISHED,
      0,
    ),
    (
      'prt_write_bare',
      tool('write', {
        'filePath': 'v.txt',
        'content': 'b\n',
      }),
      '1.2.16',
      FINISHED,
      0,
    ),
    (
      'prt_write_before',
      tool(
        'write',
        {
          'filePath': 'v.txt',
          'content': 'b\n',
        },
        metadata={
          'filediff': {
            'before': 'a\n',
          },
        },
      ),
      '1.2.16',
      FINISHED,
      0,
    ),
    (
      'prt_write_empty',
      tool(
        'write',
        {
          'filePath': 'v.txt',
          'content': 'b\n',
        },
        metadata={
          'filediff': {
            'before': '',
            'after': 'b\n',
          },
        },
      ),
      '1.2.16',
      FINISHED,
      0,
    ),
  ]
  bash = tool('bash', {
    'command': 'ls',
  })
  result += [
    # Errors, calls that did not finish and an unknown status.
    (
      'prt_error',
      tool('bash', {
        'command': 'ls',
      }, None, status='error', error='boom'),
      '1.2.16',
      FINISHED,
      0,
    ),
    (
      'prt_error_empty',
      tool('bash', {
        'command': 'ls',
      }, None, status='error', error=''),
      '1.2.16',
      FINISHED,
      0,
    ),
    (
      'prt_error_bare',
      tool('bash', {
        'command': 'ls',
      }, None, status='error'),
      '1.2.16',
      FINISHED,
      0,
    ),
    ('prt_aborted', aborted_bash, '1.15.13', FINISHED, 0),
    (
      'prt_aborted_flag_text',
      tool(
        'bash',
        {
          'command': 'make',
        },
        None,
        status='error',
        error='Tool execution aborted',
        metadata={
          'output': 'built a\n',
          'interrupted': 'true',
        },
      ),
      '1.15.13',
      FINISHED,
      0,
    ),
    (
      'prt_running',
      tool(
        'bash',
        {
          'command': 'ls',
        },
        None,
        status='running',
        time={
          'start': BASE_MS + 50,
        },
      ),
      '1.2.16',
      FINISHED,
      0,
    ),
    (
      'prt_pending',
      {
        'type': 'tool',
        'callID': 'call_pending',
        'tool': 'bash',
        'state': {
          'status': 'pending',
        },
      },
      '1.2.16',
      FINISHED,
      0,
    ),
    (
      'prt_unknown',
      tool('bash', {
        'command': 'ls',
      }, status='weird'),
      '1.2.16',
      FINISHED,
      0,
    ),
  ]
  result += [
    # The call id falls back to the part id; times fall back to the start and the
    # finish of the message.
    ('prt_no_call_id', with_call_id(bash, None), '1.2.16', FINISHED, 0),
    ('prt_empty_call_id', with_call_id(bash, ''), '1.2.16', FINISHED, 0),
    ('prt_number_call_id', with_call_id(bash, 5), '1.2.16', FINISHED, 0),
    (
      'prt_end_zero',
      tool('bash', {
        'command': 'ls',
      }, time={
        'start': BASE_MS + 50,
        'end': 0,
      }),
      '1.2.16',
      FINISHED,
      0,
    ),
    (
      'prt_end_true',
      tool('bash', {
        'command': 'ls',
      }, time={
        'start': BASE_MS + 50,
        'end': True,
      }),
      '1.2.16',
      FINISHED,
      0,
    ),
    ('prt_no_time', tool('bash', {
      'command': 'ls',
    }, time={}), '1.2.16', FINISHED, 0),
  ]
  result += [
    # Outputs that are not text, and attachments after the text.
    (
      'prt_number_output',
      {
        'type': 'tool',
        'callID': 'call_bash',
        'tool': 'bash',
        'state': {
          'status': 'completed',
          'input': {
            'command': 'ls',
          },
          'output': 5,
        },
      },
      '1.2.16',
      FINISHED,
      0,
    ),
    ('prt_no_output', tool('bash', {
      'command': 'ls',
    }, None), '1.2.16', FINISHED, 0),
    (
      'prt_attachments',
      tool(
        'read',
        {
          'filePath': 'a.png',
        },
        attachments=[
          {
            'type': 'file',
            'mime': 'image/png',
            'url': 'data:image/png;base64,QUJD',
          },
          {
            'type': 'file',
            'mime': 'text/plain',
            'url': 'data:text/plain;base64,QUJD',
          },
          {
            'type': 'file',
            'mime': 'application/pdf',
            'url': 'https://example.com/a.pdf',
          },
          'not a part',
        ],
      ),
      '1.2.16',
      FINISHED,
      0,
    ),
    (
      'prt_attachments_not_list',
      tool('read', {
        'filePath': 'a.png',
      }, attachments='x'),
      '1.2.16',
      FINISHED,
      0,
    ),
    # A result opencode compacted keeps its output and attachments (q1-compacted).
    (
      'prt_compacted',
      tool(
        'read',
        {
          'filePath': 'a.png',
        },
        'image read',
        time={
          'start': BASE_MS + 50,
          'end': BASE_MS + 60,
          'compacted': BASE_MS + 90,
        },
        attachments=[{
          'type': 'file',
          'mime': 'image/png',
          'url': 'data:image/png;base64,QUJD',
        }],
      ),
      '1.2.16',
      FINISHED,
      0,
    ),
  ]
  result += [
    # Values the result or the call holds unchanged move out of the custom entry.
    (
      'prt_same_texts',
      tool('bash', {
        'command': 'ls',
      }, 'ls', title='ls', metadata={
        'output': 'ls',
      }),
      '1.2.16',
      FINISHED,
      3,
    ),
    (
      'prt_todos_same',
      tool('todowrite', {
        'todos': TODOS,
      }, metadata={
        'todos': TODOS,
      }),
      '1.2.16',
      FINISHED,
      1,
    ),
    (
      'prt_todos_other',
      tool('todowrite', {
        'todos': TODOS,
      }, metadata={
        'todos': [],
      }),
      '1.2.16',
      FINISHED,
      1,
    ),
    (
      'prt_proto_key',
      tool('bash', json.loads('{"command": "ls", "__proto__": {"x": 1}}')),
      '1.2.16',
      FINISHED,
      0,
    ),
  ]
  result += [
    # An apply_patch the script does not split either: it failed, has no files or has
    # files that are not objects.
    (
      'prt_patch_failed',
      tool(
        'apply_patch',
        {
          'patchText': '*** Begin Patch\n*** End Patch\n',
        },
        None,
        status='error',
        error='bad patch',
        metadata={
          'files': [{
            'filePath': '/w/a.py',
          }],
        },
      ),
      '1.15.13',
      FINISHED,
      0,
    ),
    (
      'prt_patch_no_files',
      tool('apply_patch', {
        'patchText': '*** Begin Patch\n*** End Patch\n',
      }),
      '1.15.13',
      FINISHED,
      0,
    ),
    (
      'prt_patch_empty_files',
      tool(
        'apply_patch',
        {
          'patchText': '*** Begin Patch\n*** End Patch\n',
        },
        metadata={
          'files': [],
        },
      ),
      '1.15.13',
      FINISHED,
      0,
    ),
    (
      'prt_patch_text_files',
      tool(
        'apply_patch',
        {
          'patchText': '*** Begin Patch\n*** End Patch\n',
        },
        metadata={
          'files': ['a.py'],
        },
      ),
      '1.15.13',
      FINISHED,
      0,
    ),
  ]
  return result


def tool_plan(  # noqa: PLR0913, PLR0917
  script: ModuleType,
  part_id: str,
  data: dict[str, object],
  version: str | None,
  finished: int,
  start: int,
) -> object:
  # The fixture line sorts the keys, so the plan reads them in that order too: the order
  # of kept keys and moved values follows it.
  data = json.loads(json.dumps(data, sort_keys=True))
  part = script.OpencodePart(part_id, data, {
    'time_created': 1,
  })
  plan = script.ToolPlan(part, version, finished)
  for index, call in enumerate(plan.calls):
    call.block_index = start + index
  result_ids = [f'result-{index + 1}' for index in range(len(plan.calls))]
  return {
    'moment': plan.moment,
    'blocks': [call.block() for call in plan.calls],
    'results': [call.result(plan.moment) for call in plan.calls],
    'record': plan.record('message-1', 'assistant-1', result_ids),
  }


def tool_plan_fixtures(writer: ScriptWriter) -> None:
  for given in plans():
    # The line Writer.call writes; no input here raises.
    args = writer.encode(given)
    result = writer.encode(tool_plan(writer.script, *given))
    line = json.dumps({
      'fn': 'tool_plan',
      'args': args,
      'result': result,
    },
                      sort_keys=True)
    writer.lines.append(line)


# File name in the fixtures directory -> function that fills it.
FIXTURES = {
  'tool-plan.jsonl': tool_plan_fixtures,
}
