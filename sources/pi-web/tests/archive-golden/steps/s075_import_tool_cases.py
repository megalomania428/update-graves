# Cases of step 075: the tool calls of ToolTranslationTest, DetailsTest and
# ManyFilesPatchTest through --opencode, and the agreed differences of steps 054 and 055.

# Each part has the form the opencode version of its session writes: the input of the
# model as is, the output, title and metadata of the tool. The input of the model is
# stored as given, with keys the schema of the tool lacks.

# Forms only a client of the API writes, such as filediff of write, stay in the vitest
# tests of the command.

# cspell:ignore filediff opencode todowrite
from __future__ import annotations

import json
from typing import TYPE_CHECKING

# MegaLinter runs pyright with no search path to the modules of this directory.
from opencode_sql import (  # pyright: ignore[reportMissingImports]
  BASE_MS,
  CWD,
  SESSION_DEFAULTS,
  OpencodeSql,
  text,
)

from .s073_import_new import import_case
from .s074_import_message_cases import (
  SESSION,
  add,
  finished,
  project,
  reply,
  usage,
  user,
)

if TYPE_CHECKING:
  from collections.abc import Mapping, Sequence

# opencode gives apply_patch to the gpt models and edit and write to the others.
PATCH_MODEL = 'gpt-5'
EDIT_MODEL = 'claude-sonnet-4-5'
NEW = '1.15.13'
# The last version with before and after in filediff of edit and in files of apply_patch.
TEXTS = '1.3.17'
# A version that still wrote <file> in the output of read and counted from zero.
OLD = '1.1.53'
# A version with the new count whose tool errors still have the prefix Error:.
MIDDLE = '1.2.16'
# The last version with the list tool.
LISTED = '1.0.200'
A = f'{CWD}/a.py'
B = f'{CWD}/b.md'
APP = f'{CWD}/src/app.py'
UTIL = f'{CWD}/src/util.py'
SOURCES = f'{CWD}/src'
DATA = f'{CWD}/data.txt'
NOTES = f'{CWD}/notes.md'
LINES = f'{CWD}/offset.txt'
MISSING = f'{CWD}/missing.txt'
HEAD = 'Success. Updated the following files:'
BEGIN = '*** Begin Patch\n'
END = '*** End Patch\n'
UPDATE_A = '*** Update File: a.py\n@@\n-x\n+y\n'
ADD_B = '*** Add File: b.md\n+new\n'
X_TO_Y = '@@ -1,1 +1,1 @@\n-x\n+y\n'
NEW_B = '@@ -0,0 +1,1 @@\n+new\n'
ABORTED = {
  'name': 'MessageAbortedError',
  'data': {
    'message': 'Aborted',
  },
}


def timing() -> dict[str, object]:
  return {'start': BASE_MS + 50, 'end': BASE_MS + 60}


def relative(path: str) -> str:
  # Titles and outputs name a file from the worktree, the cwd of every case.
  return path.removeprefix(f'{CWD}/')


def call(name: str, number: int, state: Mapping[str, object]) -> dict[str, object]:
  return {'type': 'tool', 'tool': name, 'callID': f'call_{name}_{number}', 'state': state}


def done(
  given: Mapping[str, object],
  output: str,
  metadata: Mapping[str, object],
  title: str,
) -> dict[str, object]:
  # A completed state with its keys in the order opencode writes them.
  return {
    'status': 'completed',
    'input': given,
    'output': output,
    'metadata': metadata,
    'title': title,
    'time': timing(),
  }


def diff(path: str, hunks: str) -> str:
  # trimDiff(createTwoFilesPatch(path, path, before, after)) of opencode; the trim
  # changes nothing when a line of the hunks has no indent.
  return f'Index: {path}\n{"=" * 67}\n--- {path}\n+++ {path}\n{hunks}'


def numbered(first: int, last: int, mark: str = '') -> str:
  return ''.join(f'{mark}line {number}\n' for number in range(first, last + 1))


def lsp(path: str) -> str:
  # The block opencode adds to the output for an error LSP reports in a file.
  return (
    f'\n\nLSP errors detected in {relative(path)}, please fix:\n'
    f'<diagnostics file="{path}">\nERROR [1:1] bad\n</diagnostics>'
  )


def diagnostics(path: str) -> dict[str, object]:
  start = {'line': 0, 'character': 0}
  end = {'line': 0, 'character': 1}
  error = {'range': {'start': start, 'end': end}, 'message': 'bad', 'severity': 1}
  return {path: [error]}


def called(
  version: str,
  model: str,
  *tools: dict[str, object],
  todos: Sequence[Mapping[str, object]] = (),
  slug: object = SESSION_DEFAULTS['slug'],
) -> dict[str, object]:
  # A session of the version with one request and the reply that called the tools;
  # todos are the rows opencode keeps in the todo table after a todowrite.
  rows = OpencodeSql()
  project(rows)
  rows.session(SESSION, 0, version=version, slug=slug)
  for position, item in enumerate(todos):
    rows.insert('todo', {
      'session_id': SESSION,
      **item,
      'position': position,
      'time_created': BASE_MS,
      'time_updated': BASE_MS,
    })
  add(rows, 10, user(10, model), text('go'))
  costs = {'cost': 0.01, 'tokens': usage(10, 5)}
  data = reply(10, 11, modelID=model, finish='tool-calls', **costs)
  add(rows, 11, data, *tools, finished(10, 5, 0.01, reason='tool-calls'))
  return import_case(rows.database())


# The hunks of the edits.
ONE_VALUE = (
  '@@ -1,3 +1,3 @@\n def main():\n-    value = 1\n+    value = 2\n     print(value)\n'
)
BOTH_MODES = (
  '@@ -1,7 +1,7 @@\n line 1\n line 2\n-mode = old\n+mode = new\n'
  + numbered(4, 7, ' ')
  + '@@ -21,9 +21,9 @@\n'
  + numbered(21, 24, ' ')
  + '-mode = old\n+mode = new\n'
  + numbered(26, 29, ' ')
)
LONGER = (
  '@@ -11,9 +11,10 @@\n'
  + numbered(11, 14, ' ')
  + '-line 15\n+line 15 changed\n+extra 15\n'
  + numbered(16, 19, ' ')
)


def edit(
  given: Mapping[str, object],
  hunks: str,
  counts: tuple[int, int],
  texts: tuple[str, str] | None = None,
) -> dict[str, object]:
  # Up to 1.3.17 filediff keeps both texts of the file, since 1.4.0 the patch.
  path = str(given['filePath'])
  patch = diff(path, hunks)
  additions, deletions = counts
  filediff: dict[str, object] = {'file': path}
  if texts is None:
    filediff['patch'] = patch
  else:
    filediff.update(before=texts[0], after=texts[1])
  filediff.update(additions=additions, deletions=deletions)
  metadata = {'diagnostics': {}, 'diff': patch, 'filediff': filediff, 'truncated': False}
  state = done(given, 'Edit applied successfully.', metadata, relative(path))
  return call('edit', 1, state)


def bash(number: int, command: str, output: str, timeout: int) -> dict[str, object]:
  description = f'Runs {command}'
  given = {'command': command, 'description': description, 'timeout': timeout}
  metadata = {'output': output, 'exit': 0, 'description': description, 'truncated': False}
  return call('bash', number, done(given, output, metadata, description))


def grep(given: Mapping[str, object]) -> dict[str, object]:
  # The text of a match of ripgrep keeps its line feed, an empty line after it.
  output = (
    f'Found 2 matches\n{APP}:\n  Line 12: retry = 3\n\n\n'
    f'{UTIL}:\n  Line 3: # retry later\n'
  )
  metadata = {'matches': 2, 'truncated': False}
  return call('grep', 1, done(given, output, metadata, str(given['pattern'])))


def names() -> dict[str, object]:
  # T:1061: each tool with a counterpart in pi; write takes no details.
  replace = {
    'filePath': DATA,
    'oldString': 'mode = old',
    'newString': 'mode = new',
    'replaceAll': True,
  }
  written = {'filePath': NOTES, 'content': '# Notes\n\nfirst\n'}
  written_metadata = {
    'diagnostics': {},
    'filepath': NOTES,
    'exists': False,
    'truncated': False,
  }
  wrote = done(written, 'Wrote file successfully.', written_metadata, 'notes.md')
  found = {'pattern': '**/*.py', 'path': SOURCES}
  globbed = done(found, f'{APP}\n{UTIL}', {'count': 2, 'truncated': False}, 'src')
  todos = [
    {'content': 'Write tests', 'status': 'in_progress', 'priority': 'high'},
    {'content': 'Run linters', 'status': 'pending', 'priority': 'medium'},
  ]
  todo_metadata = {'todos': todos, 'truncated': False}
  return called(
    NEW,
    EDIT_MODEL,
    edit(replace, BOTH_MODES, (2, 2)),
    call('write', 1, wrote),
    bash(1, 'npm test', 'ok\n', 120000),
    bash(2, 'npm run lint', 'clean\n', 1500),
    grep({'pattern': 'retry', 'path': SOURCES, 'include': '*.py'}),
    call('glob', 1, globbed),
    call('todowrite', 1, done(
      {'todos': todos},
      json.dumps(todos, indent=2),
      todo_metadata,
      '2 todos',
    )),
    call('mcp_search', 1, done(
      {'query': 'opencode sessions'},
      'First result\n\nSecond result',
      {'truncated': False},
      '',
    )),
    todos=todos,
  )


def listed() -> dict[str, object]:
  # T:1061: list, which opencode registered up to 1.0.200.
  given = {'path': SOURCES, 'ignore': ['dist']}
  output = f'{SOURCES}/\n  app.py\n  util.py\n'
  metadata = {'count': 2, 'truncated': False}
  # 1.0.200 stored no slug and the migration of opencode writes an empty one.
  tool = call('list', 1, done(given, output, metadata, 'src'))
  return called(LISTED, EDIT_MODEL, tool, slug='')


def extra_key() -> dict[str, object]:
  # T:1178: a model gave glob, the key pi uses, besides include of opencode.
  given = {'pattern': 'retry', 'include': '*.py', 'glob': '*.md'}
  return called(NEW, EDIT_MODEL, grep(given))


def read(
  version: str,
  given: dict[str, object],
  output: str,
  **metadata: object,
) -> dict[str, object]:
  state = done(given, output, metadata, relative(str(given['filePath'])))
  return called(version, EDIT_MODEL, call('read', 1, state))


def window(offset: int) -> dict[str, object]:
  return {'filePath': LINES, 'offset': offset, 'limit': 5}


def preview(first: int, last: int) -> str:
  return '\n'.join(f'line{number}' for number in range(first, last + 1))


def new_output(first: int, last: int, tail: str) -> str:
  # The output of read since 1.1.60 on a file of 20 lines without a final line feed.
  body = '\n'.join(f'{number}: line{number}' for number in range(first, last + 1))
  start = f'<path>{LINES}</path>\n<type>file</type>\n<content>\n'
  return f'{start}{body}\n\n{tail}\n</content>'


def old_output() -> dict[str, object]:
  # T:1207: read of 1.1.53 counts the offset from zero and numbers lines from one.
  body = '\n'.join(f'{number:05d}| line{number}' for number in range(11, 16))
  tail = "(File has more lines. Use 'offset' parameter to read beyond line 15)"
  output = f'<file>\n{body}\n\n{tail}\n</file>'
  return read(OLD, window(10), output, preview=preview(11, 15), truncated=True)


def newer_output() -> dict[str, object]:
  # T:1210: a session of 1.1.53 that opencode went on with after an update.
  tail = '(Showing lines 10-14 of 20. Use offset=15 to continue.)'
  output = new_output(10, 14, tail)
  shown = preview(10, 14)
  return read(OLD, window(10), output, preview=shown, truncated=True, loaded=[])


def zero_offset() -> dict[str, object]:
  # T:1214: read of opencode takes the offset 0 as the first line.
  given = {'filePath': LINES, 'offset': 0}
  output = new_output(1, 20, '(End of file - total 20 lines)')
  return read(NEW, given, output, preview=preview(1, 20), truncated=False, loaded=[])


def read_failed(version: str) -> dict[str, object]:
  # T:1217, T:1220: no output, so the version of the session sets the count; an error
  # state of opencode has no output, title or metadata.
  given = {'filePath': MISSING, 'offset': 10, 'limit': 5}
  state = {
    'status': 'error',
    'input': given,
    'error': f'Error: File not found: {MISSING}',
    'time': timing(),
  }
  return called(version, EDIT_MODEL, call('read', 1, state))


def edit_texts() -> dict[str, object]:
  # T:1225: an edit of 1.3.17 on a file of 30 lines.
  before = numbered(1, 30)
  after = numbered(1, 14) + 'line 15 changed\nextra 15\n' + numbered(16, 30)
  given = {
    'filePath': DATA,
    'oldString': 'line 15',
    'newString': 'line 15 changed\nextra 15',
  }
  return called(TEXTS, EDIT_MODEL, edit(given, LONGER, (2, 1), (before, after)))


def edit_hunks() -> dict[str, object]:
  # T:1263: an edit of 1.15.13.
  given = {'filePath': APP, 'oldString': '    value = 1', 'newString': '    value = 2'}
  return called(NEW, EDIT_MODEL, edit(given, ONE_VALUE, (1, 1)))


def change(
  path: str,
  kind: str,
  hunks: str,
  counts: tuple[int, int],
  texts: tuple[str, str] | None = None,
) -> dict[str, object]:
  # A file of metadata.files of apply_patch: up to 1.3.17 with its diff and both texts,
  # since 1.4.0 with its patch alone.
  patch = diff(path, hunks)
  value: dict[str, object] = {'filePath': path, 'relativePath': relative(path)}
  value['type'] = kind
  if texts is None:
    value['patch'] = patch
  else:
    value.update(diff=patch, before=texts[0], after=texts[1])
  additions, deletions = counts
  value.update(additions=additions, deletions=deletions)
  return value


def patched(
  version: str,
  body: str,
  files: list[dict[str, object]],
  output: str,
  errors: dict[str, object] | None = None,
) -> dict[str, object]:
  # One apply_patch over the files; metadata.diff joins the diffs of all files.
  joined = ''.join(f'{each.get("patch", each.get("diff"))}\n' for each in files)
  metadata = {
    'diff': joined,
    'files': files,
    'diagnostics': errors or {},
    'truncated': False,
  }
  state = done({'patchText': BEGIN + body + END}, output, metadata, output)
  return called(version, PATCH_MODEL, call('apply_patch', 1, state))


def two_files(*, texts: bool = False) -> list[dict[str, object]]:
  # T:1341, T:2680: a.py was x and becomes y, b.md is new.
  return [
    change(A, 'update', X_TO_Y, (1, 1), ('x\n', 'y\n') if texts else None),
    change(B, 'add', NEW_B, (1, 0), ('', 'new\n') if texts else None),
  ]


def patch_texts() -> dict[str, object]:
  # T:1341: an apply_patch of 1.3.17 with an LSP error in b.md.
  output = f'{HEAD}\nM a.py\nA b.md{lsp(B)}'
  return patched(TEXTS, UPDATE_A + ADD_B, two_files(texts=True), output, diagnostics(B))


def patch_moved() -> dict[str, object]:
  # T:2680: each patch of 1.15.13 goes to the result of its call.
  return patched(NEW, UPDATE_A + ADD_B, two_files(), f'{HEAD}\nM a.py\nA b.md')


def patch_unsplit() -> dict[str, object]:
  # T:1366: two sections of a.py, x and z on the disk, and an LSP error in it; the
  # output names a.py twice, so it does not split and goes to the first call.
  body = UPDATE_A + '*** Update File: a.py\n@@\n-z\n+w\n'
  files = [
    change(A, 'update', '@@ -1,2 +1,2 @@\n-x\n+y\n z\n', (1, 1)),
    change(A, 'update', '@@ -1,2 +1,2 @@\n x\n-z\n+w\n', (1, 1)),
  ]
  output = f'{HEAD}\nM a.py\nM a.py{lsp(A)}{lsp(A)}'
  return patched(NEW, body, files, output, diagnostics(A))


def header_tight() -> dict[str, object]:
  # Step 055: opencode reads a header with no space after the colon, the script does
  # not and leaves one call.
  body = UPDATE_A + '*** Add File:b.md\n+new\n'
  return patched(NEW, body, two_files(), f'{HEAD}\nM a.py\nA b.md')


def header_context() -> dict[str, object]:
  # Step 055: an indented header is a context line of opencode, the script takes it for
  # a third section and leaves one call.
  body = '*** Update File: notes.md\n@@\n *** Add File: x\n-old\n+new\n' + ADD_B
  hunks = '@@ -1,2 +1,2 @@\n *** Add File: x\n-old\n+new\n'
  files = [change(NOTES, 'update', hunks, (1, 1)), change(B, 'add', NEW_B, (1, 0))]
  return patched(NEW, body, files, f'{HEAD}\nM notes.md\nA b.md')


def interrupted() -> dict[str, object]:
  # Step 054: Ctrl+C stopped a bash call with part of its output; opencode ends the
  # call with an error and the reply with MessageAbortedError and no finish. The state
  # keeps the order of its last running form, the start of the last output.
  given = {'command': './build.sh', 'description': 'Runs the build'}
  state = {
    'metadata': {
      'output': 'step 1 done\n',
      'description': 'Runs the build',
      'interrupted': True,
    },
    'status': 'error',
    'input': given,
    'time': {'start': BASE_MS + 55, 'end': BASE_MS + 60},
    'error': 'Tool execution aborted',
  }
  rows = OpencodeSql()
  project(rows)
  rows.session(SESSION, 0, version=NEW)
  add(rows, 10, user(10, EDIT_MODEL), text('build it'))
  moments = {'created': BASE_MS + 11, 'completed': BASE_MS + 71}
  data = reply(10, 11, modelID=EDIT_MODEL, error=ABORTED, time=moments)
  add(rows, 11, data, {'type': 'step-start'}, call('bash', 1, state))
  return import_case(rows.database())


CASES = {
  'import-tool-names': names(),
  'import-tool-list': listed(),
  'import-tool-extra-key': extra_key(),
  'import-read-old-output': old_output(),
  'import-read-new-output': newer_output(),
  'import-read-zero': zero_offset(),
  'import-read-failed-old': read_failed(OLD),
  'import-read-failed-new': read_failed(MIDDLE),
  'import-edit-texts': edit_texts(),
  'import-edit-hunks': edit_hunks(),
  'import-patch-texts': patch_texts(),
  'import-patch-unsplit': patch_unsplit(),
  'import-patch-moved': patch_moved(),
  'import-tool-interrupted': interrupted(),
  'import-patch-header-tight': header_tight(),
  'import-patch-header-context': header_context(),
}

FIXTURES: dict[str, object] = {}
