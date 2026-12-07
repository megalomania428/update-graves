# Independent checks of the opencode databases and the history of golden cases.

# Built databases, history steps and pinned times are read back with sqlite3, os.lstat
# and the bytes of files, not with the snapshot of the runner.

# Programs that change a database or a time of the history must fail a case.

# The modules of this directory are scripts, not a package.

# cspell:ignore opencode lstat prj proj readlink sandboxes selftest utime vcs worktree
# ruff: noqa: INP001
from __future__ import annotations

import json
import os
import shutil
import sqlite3
import stat
import subprocess  # ruff: ignore[suspicious-subprocess-import]  # nosec B404
import sys
import tempfile
import time
from collections.abc import Callable
from contextlib import closing
from pathlib import Path
from typing import TYPE_CHECKING

# MegaLinter runs pyright with no search path to the modules of this directory.
import inputs  # pyright: ignore[reportMissingImports]
from databases import DATABASE_MARK, Databases  # pyright: ignore[reportMissingImports]
from history import History  # pyright: ignore[reportMissingImports]
from input_selftest import built  # pyright: ignore[reportMissingImports]
from normalizations import OutputError  # pyright: ignore[reportMissingImports]

if TYPE_CHECKING:
  from inputs import Result  # pyright: ignore[reportMissingImports]

Completed = subprocess.CompletedProcess[str]
Runner = Callable[..., Completed]
Check = Callable[[str, Completed, int, str], bool]
TIME_NS = 1_600_000_000_123_456_789
OLD_NS = 1_500_000_000_000_000_000
NS_PER_MS = 1_000_000
# Ahead of now: inside the history window for a start of the history 0 to 3.8 s late.
AHEAD_NS = 1_800_000_000
# history_case: the answer of the exchange at offset 10 comes one millisecond later.
EXCHANGE_END_MS = 11
MODE_READ_ONLY = 0o444
MODE_SHARED = 0o640
MODE_PRIVATE = 0o600
DB = 'real/real.db'
ALIAS = 'alias.db'
# Sorted after DB: a change of their shared inode starts with `changed real/real.db`.
HARD = 'real/same.db'
LOCKED = 'locked/locked.db'
WAL = 'real/real.db-wal'
SHM = 'real/real.db-shm'
WAL_TEXT = 'not a log of SQLite\n'
OPENCODE = 'opencode.db'
TABLES = sorted((
  'project',
  'session',
  'message',
  'part',
  'todo',
  'session_message',
  'session_share',
))
# The variables of the import cases: the command reads nothing else.
ENV = {
  'PI_WEB_AGENT_DIR': '{root}/agent',
  'PI_WEB_AGENT_SESSION_DIR': '{root}/sessions-a',
  'PI_WEB_CONFIG': '{root}/config.json',
}
IMPORT = ['--data-dir', 'data', '--opencode', '{root}/opencode.db']
# The tables of opencode 1.15.13 the command reads, as the SQL of the cases creates
# them: without indexes, foreign keys and NOT NULL.
SCHEMA = (
  'CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT, vcs TEXT, name TEXT,'
  ' time_created INTEGER, time_updated INTEGER, sandboxes TEXT);\n'
  'CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT,'
  ' slug TEXT, directory TEXT, title TEXT, version TEXT, share_url TEXT,'
  ' time_created INTEGER, time_updated INTEGER, time_archived INTEGER);\n'
  'CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER,'
  ' time_updated INTEGER, data TEXT);\n'
  'CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT,'
  ' time_created INTEGER, time_updated INTEGER, data TEXT);\n'
  'CREATE TABLE todo (session_id TEXT, content TEXT, status TEXT, priority TEXT,'
  ' position INTEGER, time_created INTEGER, time_updated INTEGER);\n'
  'CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT,'
  ' time_created INTEGER, time_updated INTEGER, data TEXT);\n'
  'CREATE TABLE session_share (session_id TEXT PRIMARY KEY, id TEXT, secret TEXT,'
  ' url TEXT, time_created INTEGER, time_updated INTEGER);\n'
)
# The start of the session ses_a, in 2025 as in the cases.
BASE_MS = 1_760_000_000_000
USER: dict[str, object] = {
  'role': 'user',
  'model': {
    'providerID': 'p',
    'modelID': 'm1',
  },
}
ANSWER: dict[str, object] = {
  'role': 'assistant',
  'providerID': 'p',
  'modelID': 'm1',
}
READ = (
  'import pathlib, sqlite3\n'
  "uri = pathlib.Path('alias.db').resolve().as_uri() + '?mode=ro&immutable=1'\n"
  'connection = sqlite3.connect(uri, uri=True)\n'
  "connection.execute('SELECT count(*) FROM session').fetchall()\n"
  'connection.close()\n'
)
# Programs that change one watched path, and that path.
CHANGES = (
  (
    'database insert',
    (
      'import sqlite3\n'
      "connection = sqlite3.connect('real/real.db')\n"
      "connection.execute(\"INSERT INTO todo (content) VALUES ('x')\")\n"
      'connection.commit()\n'
      'connection.close()\n'
    ),
    DB,
  ),
  (
    'database bytes',
    (
      'import os, pathlib\n'
      "path = pathlib.Path('real/real.db')\n"
      'stamp = path.stat().st_mtime_ns\n'
      'data = bytearray(path.read_bytes())\n'
      'data[-1] ^= 1\n'
      'path.write_bytes(bytes(data))\n'
      'os.utime(path, ns=(stamp, stamp))\n'
    ),
    DB,
  ),
  ('database mtime', "import os\nos.utime('real/real.db', ns=(1, 1))\n", DB),
  ('database mode', "import os\nos.chmod('real/real.db', 0o600)\n", DB),
  ('database removed', "import os\nos.remove('real/real.db')\n", DB),
  ('new journal', "open('real/real.db-journal', 'w').close()\n", f'{DB}-journal'),
  ('journal of the alias', "open('alias.db-shm', 'w').close()\n", f'{ALIAS}-shm'),
  ('journal of the hard link', "open('real/same.db-wal', 'w').close()\n", f'{HARD}-wal'),
  (
    'journal written',
    "with open('real/real.db-wal', 'w') as file:\n  file.write('x')\n",
    WAL,
  ),
)


def say(text: str) -> None:
  sys.stdout.write(f'{text}\n')


def program(code: str) -> tuple[str, ...]:
  return sys.executable, '-B', '-c', code


def row(table: str, *values: str | int | None) -> str:
  # An INSERT in the column order of SCHEMA; no text here holds a single quote.
  items = ', '.join(
    'NULL' if value is None else f"'{value}'" if isinstance(value, str) else str(value)
    for value in values
  )
  return f'INSERT INTO {table} VALUES ({items});\n'  # noqa: S608  # nosec B608


def message(message_id: str, created_ms: int, data: dict[str, object], words: str) -> str:
  # A message of ses_a with one text part, timed as opencode times them.
  part = {
    'type': 'text',
    'text': words,
  }
  return row(
    'message',
    message_id,
    'ses_a',
    created_ms,
    created_ms + 2,
    json.dumps(data),
  ) + row(
    'part',
    f'prt_{message_id}',
    message_id,
    'ses_a',
    created_ms,
    created_ms + 1,
    json.dumps(part),
  )


def sample_sql() -> str:
  # ses_a with an exchange ten milliseconds after its start: a user message saying hi
  # and the answer one millisecond later.
  session = row(
    'session',
    'ses_a',
    'prj_a',
    None,
    'quick-falcon',
    '/work/proj-a',
    'A real title',
    '1.2.16',
    None,
    BASE_MS,
    BASE_MS + 1,
    None,
  )
  return (
    SCHEMA + session + message('ses_a-u', BASE_MS + 10, USER, 'hi') +
    message('ses_a-a', BASE_MS + EXCHANGE_END_MS, ANSWER, 'hello')
  )


def check_inputs(failures: list[str]) -> None:
  case: dict[str, object] = {
    'files': {
      WAL: '',
    },
    'databases': {
      DB: sample_sql(),
    },
    'symlinks': {
      ALIAS: DB,
    },
    'modes': {
      DB: '0444',
    },
    'mtime_ns': {
      DB: TIME_NS,
    },
  }
  root = built(case)
  try:
    info = (root / DB).lstat()
    if stat.S_IMODE(info.st_mode) != MODE_READ_ONLY or info.st_mtime_ns != TIME_NS:
      failures.append('a database did not get its mode and mtime')
    if os.readlink(root / ALIAS) != DB or (root / WAL).read_bytes() != b'':
      failures.append('the alias or the empty journal of a database is wrong')
    if any(os.path.lexists(root / f'{DB}{suffix}') for suffix in ('-journal', '-shm')):
      failures.append('building a database left a journal next to it')
    uri = f'{(root / DB).as_uri()}?mode=ro&immutable=1'
    with closing(sqlite3.connect(uri, uri=True)) as connection:
      tables = sorted(
        row[0] for row in
        connection.execute("SELECT name FROM sqlite_master WHERE type = 'table'")
      )
      counts = [
        connection.execute(
          f'SELECT count(*) FROM {table}',  # noqa: S608  # nosec B608
        ).fetchone()[0] for table in ('session', 'message', 'part')
      ]
    if tables != TABLES or counts != [1, 2, 2]:
      failures.append(f'a built database has the tables {tables} and rows {counts}')
  finally:
    inputs.remove_tree(root)
  check_kept_journals(failures)
  check_rejected(failures)


def check_kept_journals(failures: list[str]) -> None:
  # SQLite deletes a non-empty `-wal` of a database it creates: the case gets it as is.
  case: dict[str, object] = {
    'files': {
      WAL: WAL_TEXT,
      SHM: '',
    },
    'databases': {
      DB: sample_sql(),
    },
    'mtime_ns': {
      WAL: TIME_NS,
    },
  }
  try:
    root = built(case)
  except inputs.CaseError as error:
    failures.append(f'a non-empty journal file of a database was refused: {error}')
    return
  try:
    expected = {
      WAL: (WAL_TEXT.encode(), TIME_NS),
      SHM: (b'', inputs.INPUT_NS),
    }
    for name, (content, ns) in expected.items():
      if not (root / name).is_file() or (root / name).read_bytes() != content:
        failures.append(f'the input file {name} next to a database was changed')
      elif mtime(root / name) != ns:
        failures.append(f'the input file {name} next to a database lost its mtime')
  finally:
    inputs.remove_tree(root)


def check_rejected(failures: list[str]) -> None:
  empty = 'SELECT 1;'
  rejected: tuple[tuple[str, dict[str, object]], ...] = (
    (
      'a database that is also a file',
      {
        'files': {
          DB: '',
        },
        'databases': {
          DB: empty,
        },
      },
    ),
    (
      'a database in root_files',
      {
        'files': {
          'a.txt': '',
        },
        'databases': {
          DB: empty,
        },
        'root_files': [DB],
      },
    ),
    ('SQL that is no text', {
      'databases': {
        DB: 1,
      },
    }),
    ('broken SQL', {
      'databases': {
        DB: 'CREATE TABLE;',
      },
    }),
    (
      'a database time equal to HISTORY_NS',
      {
        'databases': {
          DB: empty,
        },
        'mtime_ns': {
          DB: inputs.HISTORY_NS,
        },
      },
    ),
    (
      'a file at a journal of a database',
      {
        'files': {
          f'{DB}-journal': '',
        },
        'databases': {
          DB: empty,
        },
      },
    ),
    (
      'a directory at a journal of a database',
      {
        'dirs': [f'{DB}-wal'],
        'databases': {
          DB: empty,
        },
      },
    ),
    (
      'a symlink at a journal of a database',
      {
        'symlinks': {
          f'{DB}-shm': 'elsewhere',
        },
        'databases': {
          DB: empty,
        },
      },
    ),
    (
      'a file at a journal of a database in the WAL mode',
      {
        'files': {
          f'{DB}-wal': 'x',
        },
        'databases': {
          DB: 'PRAGMA journal_mode=WAL; CREATE TABLE t (a);',
        },
      },
    ),
    (
      'a hard link at a journal of a database',
      {
        'files': {
          'a.txt': '',
        },
        'hardlinks': {
          f'{DB}-journal': 'a.txt',
        },
        'databases': {
          DB: empty,
        },
      },
    ),
  )
  for label, case in rejected:
    root = Path(tempfile.mkdtemp(prefix='archive-golden-db-reject-'))
    try:
      inputs.build(root, case)
    except inputs.CaseError:
      continue
    else:
      failures.append(f'{label} was accepted')
    finally:
      inputs.remove_tree(root)


def history_env(root: Path) -> dict[str, str]:
  return {
    'PATH': os.environ.get('PATH', os.defpath),
    'HOME': str(root / 'home'),
    'LANG': 'C.UTF-8',
  }


def mtime(path: Path) -> int:
  return path.lstat().st_mtime_ns


def steps_case() -> dict[str, object]:
  return {
    'dirs': ['data'],
    'files': {
      'data/a.txt': 'a\n',
      'data/b.txt': 'b\n',
      'data/gone.txt': '',
    },
    'databases': {
      OPENCODE: SCHEMA,
    },
    # A mode apart from any umask: the copy must keep it.
    'modes': {
      'data/b.txt': '0640',
    },
    'history': [
      {
        'run': {
          'args': [],
        },
      },
      {
        'write': {
          'path': 'data/new/w.txt',
          'text': '{root}/x',
          'root': True,
        },
      },
      {
        'move': {
          'from': 'data/a.txt',
          'to': 'data/moved/a.txt',
        },
      },
      {
        'copy': {
          'from': 'data/b.txt',
          'to': 'data/copy.txt',
        },
      },
      {
        'remove': 'data/gone.txt',
      },
      {
        'modes': {
          'data/b.txt': '0600',
        },
      },
      {
        'mtime_ns': {
          'data/copy.txt': TIME_NS,
        },
      },
      {
        'sql': {
          'database': OPENCODE,
          'text': "INSERT INTO todo (content) VALUES ('x');",
        },
      },
    ],
  }


def check_steps(failures: list[str]) -> None:
  # Each step, read back without the runner; a time of now is pinned, one of data not.
  writer = program(
    'import os, pathlib\n'
    "pathlib.Path('data/now.txt').write_text('now')\n"
    "pathlib.Path('data/old.txt').write_text('old')\n"
    f"os.utime('data/old.txt', ns=({OLD_NS}, {OLD_NS}))\n",
  )
  case = steps_case()
  root = built(case)
  try:
    History(root, case, Databases(root, case), writer).replay(history_env(root))
    data = root / 'data'
    written = (data / 'new' / 'w.txt').read_text(encoding='utf-8')
    written_ns = mtime(data / 'new' / 'w.txt')
    copied = (data / 'copy.txt').read_text(encoding='utf-8')
    copied_mode = stat.S_IMODE((data / 'copy.txt').lstat().st_mode)
    found = {
      'pinned':
        mtime(data / 'now.txt') == inputs.HISTORY_NS,
      'data time':
        mtime(data / 'old.txt') == OLD_NS,
      'write':
        written == f'{root}/x' and written_ns == inputs.HISTORY_NS,
      'move':
        not (data / 'a.txt').exists() and
        (data / 'moved' / 'a.txt').read_text(encoding='utf-8') == 'a\n' and
        mtime(data / 'moved' / 'a.txt') == inputs.INPUT_NS,
      'copy':
        copied == 'b\n' and copied_mode == MODE_SHARED,
      'remove':
        not os.path.lexists(data / 'gone.txt'),
      'modes':
        stat.S_IMODE((data / 'b.txt').lstat().st_mode) == MODE_PRIVATE,
      'mtime_ns':
        mtime(data / 'copy.txt') == TIME_NS,
      'sql':
        todo_count(root / OPENCODE) == 1 and mtime(root / OPENCODE) == inputs.HISTORY_NS,
    }
    failures.extend(
      f'the history step {name} went wrong' for name, ok in found.items() if not ok
    )
  finally:
    inputs.remove_tree(root)
  check_refused_runs(failures)


def check_modes_order(failures: list[str]) -> None:
  # A closed directory and a path below it, in either order of the keys.
  for keys in (('data', 'data/a.txt'), ('data/a.txt', 'data')):
    modes = {
      'data': '0000',
      'data/a.txt': '0444',
    }
    case: dict[str, object] = {
      'dirs': ['data'],
      'files': {
        'data/a.txt': '',
      },
      'databases': {
        OPENCODE: SCHEMA,
      },
      'history': [{
        'modes': {
          key: modes[key]
          for key in keys
        },
      }],
    }
    root = built(case)
    try:
      History(root, case, Databases(root, case),
              program('pass')).replay(history_env(root))
    except (inputs.CaseError, OSError) as error:
      failures.append(f'the modes step with the keys {keys} was refused: {error}')
    else:
      found = modes_of(root)
      if found != (0, MODE_READ_ONLY):
        failures.append(f'the modes step with the keys {keys} left {found}')
    finally:
      inputs.remove_tree(root)


def modes_of(root: Path) -> tuple[int, int]:
  # The mode of data and of the file in it; data is opened to reach the file.
  directory = stat.S_IMODE((root / 'data').lstat().st_mode)
  (root / 'data').chmod(stat.S_IRWXU)
  return directory, stat.S_IMODE((root / 'data' / 'a.txt').lstat().st_mode)


def todo_count(path: Path) -> int:
  uri = f'{path.as_uri()}?mode=ro&immutable=1'
  with closing(sqlite3.connect(uri, uri=True)) as connection:
    return int(connection.execute('SELECT count(*) FROM todo').fetchone()[0])


def check_refused_runs(failures: list[str]) -> None:
  # A history call that changes a database or keeps an index under a time of now.
  for label, code, error in (
    ('a database change', "import os\nos.utime('opencode.db', ns=(1, 1))\n", OutputError),
    (
      'a backup of an index',
      "open('data/archived-sessions.json.migrated-20260101T000000Z', 'w').close()\n",
      inputs.CaseError,
    ),
  ):
    case: dict[str, object] = {
      'dirs': ['data'],
      'databases': {
        OPENCODE: SCHEMA,
      },
      'history': [{
        'run': {
          'args': [],
        },
      }],
    }
    root = built(case)
    try:
      History(root, case, Databases(root, case), program(code)).replay(history_env(root))
    except error:
      continue
    except (inputs.CaseError, OutputError) as other:
      failures.append(f'{label} in a history gave {other!r}')
    else:
      failures.append(f'{label} in a history was accepted')
    finally:
      inputs.remove_tree(root)


def write_case(cases: Path, name: str, case: dict[str, object]) -> Path:
  case_dir = cases / name
  case_dir.mkdir()
  (case_dir / 'case.json').write_text(json.dumps(case), encoding='utf-8')
  return case_dir


def recorded_tree(case_dir: Path) -> dict[str, Result]:
  try:
    tree = json.loads((case_dir / 'expected.json').read_text(encoding='utf-8'))['tree']
  except (OSError, ValueError, KeyError, TypeError):
    return {}
  return tree if isinstance(tree, dict) else {}


def check_unchanged(cases: Path, runner: Runner, check: Check) -> bool:
  # A read keeps a case passing; each change of a database or a journal fails it.
  case_dir = write_case(
    cases,
    'db',
    {
      'args': [],
      'dirs': [],
      'env': {},
      'files': {
        WAL: '',
      },
      'databases': {
        DB: sample_sql(),
      },
      'hardlinks': {
        HARD: DB,
      },
      'symlinks': {
        ALIAS: DB,
      },
    },
  )
  select = ('--case', 'db', '--')
  passed = [
    check(
      'database capture',
      runner(cases, '--capture', *select, *program('pass')),
      0,
      'captured db',
    ),
  ]
  tree = recorded_tree(case_dir)
  for name in (DB, HARD):
    entry = tree.get(name, {})
    content, recorded = entry.get('content'), entry.get('mtime')
    if content != {
      'database': DATABASE_MARK,
    } or recorded != '<input>':
      say(f'FAIL db: the database {name} was recorded as {entry!r}')
      passed.append(False)
  result = runner(cases, *select, *program(READ))
  passed.append(check('database read', result, 0, 'ok db'))
  for label, code, changed in CHANGES:
    result = runner(cases, *select, *program(code))
    passed.append(check(label, result, 1, f'changed {changed}'))
  shutil.rmtree(case_dir)
  passed.extend((
    check_wal_input(cases, runner, check),
    check_unwatched(cases, runner, check),
  ))
  return all(passed)


def check_wal_input(cases: Path, runner: Runner, check: Check) -> bool:
  # A non-empty `-wal` is an input like any file: kept by the build, watched by the run.
  case_dir = write_case(
    cases,
    'db-wal',
    {
      'args': [],
      'dirs': [],
      'env': {},
      'files': {
        WAL: WAL_TEXT,
      },
      'databases': {
        DB: sample_sql(),
      },
    },
  )
  select = ('--case', 'db-wal', '--')
  passed = [
    check(
      'wal capture',
      runner(cases, '--capture', *select, *program('pass')),
      0,
      'captured db-wal',
    ),
    check('wal again', runner(cases, *select, *program('pass')), 0, 'ok db-wal'),
  ]
  shutil.rmtree(case_dir)
  return all(passed)


def check_unwatched(cases: Path, runner: Runner, check: Check) -> bool:
  # A symlink to no database is the command's to change, and a database in a locked
  # directory is watched without a failure of the runner.
  case_dir = write_case(
    cases,
    'db-more',
    {
      'args': [],
      'dirs': ['locked'],
      'env': {},
      'files': {
        'note.txt': '',
      },
      'databases': {
        LOCKED: SCHEMA,
      },
      'symlinks': {
        'note.lnk': 'note.txt',
      },
      'modes': {
        'locked': '0000',
      },
    },
  )
  select = ('--case', 'db-more', '--')
  unlink = program("import os\nos.remove('note.lnk')\n")
  passed = [
    check(
      'unwatched capture',
      runner(cases, '--capture', *select, *unlink),
      0,
      'captured db-more',
    ),
    check('unwatched again', runner(cases, *select, *unlink), 0, 'ok db-more'),
  ]
  tree = recorded_tree(case_dir)
  if 'note.lnk' in tree or tree.get(LOCKED, {}).get('content') != {
    'database': DATABASE_MARK,
  }:
    say(f'FAIL db-more: the tree was recorded as {tree!r}')
    passed.append(False)
  shutil.rmtree(case_dir)
  return all(passed)


def history_case(final: list[str], code: int = 0) -> dict[str, object]:
  # The import of sample_sql() and then a user message opencode added 30 ms after the
  # start of ses_a.
  added = message('ses_a-u2', BASE_MS + 30, USER, 'again')
  return {
    'args':
      final,
    'dirs': ['data'],
    'env':
      ENV,
    'files': {},
    'databases': {
      OPENCODE: sample_sql(),
    },
    'history': [
      {
        'run': {
          'args': IMPORT,
          'exit': code,
        },
      },
      {
        'sql': {
          'database': OPENCODE,
          'text': added,
        },
      },
    ],
  }


def near(labels: list[object], ns: int) -> bool:
  # The only recorded time, within the tolerance of the runner: Node sets a time from
  # seconds as a double.
  if len(labels) != 1:
    return False
  label = labels[0]
  return isinstance(label, int) and abs(label - ns) <= inputs.MTIME_TOLERANCE_NS


def check_recorded_history(case_dir: Path) -> bool:
  tree = recorded_tree(case_dir)
  times = {
    name: entry.get('mtime')
    for name, entry in tree.items()
  }
  exchange_end_ms = BASE_MS + EXCHANGE_END_MS
  found = {
    'the database':
      times.get(OPENCODE) == '<history>' and tree.get(OPENCODE, {}).get('content') == {
        'database': DATABASE_MARK,
      },
    'a pinned file':
      any(label == '<history>' for name, label in times.items() if name != OPENCODE),
    # The import sets the time of the latest entry, the answer of history_case.
    'a session time from data':
      near(
        [label for name, label in times.items() if name.endswith('.jsonl')],
        exchange_end_ms * NS_PER_MS,
      ),
    'no time of the compared call':
      '<now>' not in times.values(),
  }
  missing = [name for name, ok in found.items() if not ok]
  if missing:
    say(f'FAIL history: expected.json lacks {", ".join(missing)}')
  return not missing


def touch_pinned() -> str:
  # Rewrites the time of every pinned file but the database, keeping its bytes.
  return (
    'import os\n'
    "for top, _, names in os.walk('.'):\n"
    '  for name in names:\n'
    '    path = os.path.join(top, name)\n'
    f'    pinned = os.lstat(path).st_mtime_ns == {inputs.HISTORY_NS}\n'
    f"    if pinned and name != '{OPENCODE}':\n"
    '      os.utime(path)\n'
  )


def split(command: tuple[str, ...], code: str) -> tuple[str, ...]:
  # The command for a call with arguments, as the history of history_case makes, and
  # the code for the compared call of a case without arguments.
  start = (
    'import subprocess, sys\n'
    'if sys.argv[1:]:\n'
    f'  command = [*{list(command)!r}, *sys.argv[1:]]\n'
    '  sys.exit(subprocess.run(command, check=False).returncode)\n'
  )
  return program(start + code)


def check_history(
  cases: Path,
  runner: Runner,
  check: Check,
  command: tuple[str, ...],
) -> bool:
  # The command plays the history before the compared call, for a capture and a check.
  case_dir = write_case(cases, 'history', history_case([]))
  select = ('--case', 'history', '--')
  keep = split(command, 'pass')
  passed = [
    check(
      'history capture',
      runner(cases, '--capture', *select, *keep),
      0,
      'captured history',
    ),
    check('history again', runner(cases, *select, *keep), 0, 'ok history'),
  ]
  passed.extend((
    check_recorded_history(case_dir),
    check(
      'history time rewritten',
      runner(cases, *select, *split(command, touch_pinned())),
      1,
      "expected '<history>'",
    ),
  ))
  shutil.rmtree(case_dir)
  update = write_case(cases, 'update', history_case(IMPORT))
  select = ('--case', 'update', '--')
  passed.extend((
    check(
      'update capture',
      runner(cases, '--capture', *select, *command),
      0,
      'captured update',
    ),
    check('update again', runner(cases, *select, *command), 0, 'ok update'),
  ))
  shutil.rmtree(update)
  failed = write_case(cases, 'history-exit', history_case([], 3))
  passed.append(
    check(
      'history exit',
      runner(cases, '--capture', '--case', 'history-exit', '--', *keep),
      1,
      'exited 0, expected 3',
    ),
  )
  if (failed / 'expected.json').exists():
    say('FAIL history-exit: a failed history was recorded in expected.json')
    passed.append(False)
  shutil.rmtree(failed)
  return all(passed)


def check_history_files(cases: Path, runner: Runner, check: Check) -> bool:
  # An index and a session the history wrote may be named by the case, each alone.
  index, source, named = 'data/archived-sessions.json', 'data/s.jsonl', 'data/n.jsonl'
  session = (
    '{"type":"session","id":"cccccccc","timestamp":"2026-12-01T00:00:00.000Z"}\n'
    '{"type":"message","id":"aaaaaaaa","parentId":null}\n'
  )
  # The named session gets an entry with a random id: only its normalization makes
  # the capture and the check agree.
  append = program(
    'import json, secrets, shutil\n'
    f"shutil.copy('{source}', '{named}')\n"
    f"with open('{named}', 'a', encoding='utf-8') as file:\n"
    "  record = {'type': 'session_info', 'id': secrets.token_hex(4),\n"
    "    'parentId': 'aaaaaaaa', 'timestamp': '2026-12-01T00:00:00.000Z'}\n"
    "  file.write(json.dumps(record, separators=(',', ':')) + '\\n')\n",
  )
  passed: list[bool] = []
  for label, history, extra, run in (
    (
      'history-index',
      [{
        'write': {
          'path': index,
          'text': '{"sessions":[]}\n',
        },
      }],
      {
        'migrated_indexes': [index],
      },
      program('pass'),
    ),
    (
      'history-named',
      [{
        'write': {
          'path': source,
          'text': session,
        },
      }],
      {
        'named_sessions': {
          named: source,
        },
      },
      append,
    ),
  ):
    case_dir = write_case(
      cases,
      label,
      {
        'args': [],
        'dirs': ['data'],
        'env': {},
        'files': {},
        'databases': {
          OPENCODE: SCHEMA,
        },
        'history': history,
        **extra,
      },
    )
    select = ('--case', label, '--')
    passed.extend((
      check(
        f'{label} capture',
        runner(cases, '--capture', *select, *run),
        0,
        f'captured {label}',
      ),
      check(f'{label} again', runner(cases, *select, *run), 0, f'ok {label}'),
    ))
    shutil.rmtree(case_dir)
  return all(passed)


def check_broken(cases: Path, runner: Runner, check: Check) -> bool:
  # A history the runner cannot play is an error of the case, code 2.
  base: dict[str, object] = {
    'args': [],
    'dirs': ['data'],
    'env': {},
    'files': {},
    'databases': {
      OPENCODE: SCHEMA,
    },
  }
  passed: list[bool] = []
  for label, change, text in (
    (
      'history step with two keys',
      {
        'history': [{
          'run': {
            'args': [],
          },
          'remove': 'data/x',
        }],
      },
      'one key',
    ),
    ('unknown history step', {
      'history': [{
        'rename': {},
      }],
    }, "unknown key 'rename'"),
    (
      'naming in a history',
      {
        'history': [{
          'run': {
            'args': ['--name-unnamed', '--data-dir', 'data'],
          },
        }],
      },
      '--name-unnamed',
    ),
    (
      'naming with a value in a history',
      {
        'history': [{
          'run': {
            'args': ['--name-unnamed=1', '--data-dir', 'data'],
          },
        }],
      },
      '--name-unnamed',
    ),
    (
      'SQL of no database',
      {
        'history': [{
          'sql': {
            'database': 'other.db',
            'text': 'SELECT 1;',
          },
        }],
      },
      'is not a database',
    ),
    (
      'write through a symlink',
      {
        'symlinks': {
          'link': 'data',
        },
        'history': [{
          'write': {
            'path': 'link/x.txt',
            'text': '',
          },
        }],
      },
      'goes through the symlink',
    ),
    (
      'write onto a database',
      {
        'history': [{
          'write': {
            'path': OPENCODE,
            'text': '',
          },
        }],
      },
      'holds a database',
    ),
    (
      'move of a directory with a database',
      {
        'databases': {
          'data/inner.db': SCHEMA,
        },
        'history': [{
          'move': {
            'from': 'data',
            'to': 'moved',
          },
        }],
      },
      'holds a database',
    ),
    (
      'move of a symlink to a database',
      {
        'symlinks': {
          'link': OPENCODE,
        },
        'history': [{
          'move': {
            'from': 'link',
            'to': 'moved',
          },
        }],
      },
      'symlink to a database',
    ),
    (
      'removal of a symlink to a database',
      {
        'symlinks': {
          'link': OPENCODE,
        },
        'history': [{
          'remove': 'link',
        }],
      },
      'symlink to a database',
    ),
    (
      'move of a directory with a symlink to a database',
      {
        'symlinks': {
          'data/link': f'../{OPENCODE}',
        },
        'history': [{
          'move': {
            'from': 'data',
            'to': 'moved',
          },
        }],
      },
      'symlink to a database',
    ),
    (
      'move of a relative symlink onto a database',
      {
        'dirs': ['data', 'sub'],
        'symlinks': {
          'sub/alias.db': OPENCODE,
        },
        'history': [{
          'move': {
            'from': 'sub/alias.db',
            'to': 'alias.db',
          },
        }],
      },
      'symlink to a database',
    ),
    (
      'move of a symlink out of a closed directory',
      {
        'dirs': ['data', 'sub'],
        'symlinks': {
          'sub/alias.db': f'../{OPENCODE}',
        },
        'modes': {
          'sub': '0000',
        },
        'history': [
          {
            'modes': {
              'sub': '0755',
            },
          },
          {
            'move': {
              'from': 'sub/alias.db',
              'to': 'alias.db',
            },
          },
        ],
      },
      'symlink to a database',
    ),
    (
      'move onto an existing path',
      {
        'files': {
          'data/a.txt': '',
          'data/b.txt': '',
        },
        'history': [{
          'move': {
            'from': 'data/a.txt',
            'to': 'data/b.txt',
          },
        }],
      },
      'the target exists',
    ),
  ):
    case_dir = write_case(cases, 'broken', {
      **base,
      **change,
    })
    result = runner(cases, '--capture', '--case', 'broken', '--', *program('pass'))
    passed.append(check(label, result, 2, text))
    shutil.rmtree(case_dir)
  passed.append(check_window(cases, runner, check, base))
  return all(passed)


def check_window(
  cases: Path,
  runner: Runner,
  check: Check,
  base: dict[str, object],
) -> bool:
  # The history window opens two seconds before its start, which comes later than the
  # call by the start of the runner: a time ahead stays inside whatever the delay is.
  case_dir = write_case(
    cases,
    'broken',
    {
      **base,
      'files': {
        'data/plain.txt': '',
      },
      'mtime_ns': {
        'data/plain.txt': time.time_ns() + AHEAD_NS,
      },
      'history': [{
        'modes': {
          'data': '0755',
        },
      }],
    },
  )
  result = runner(cases, '--capture', '--case', 'broken', '--', *program('pass'))
  shutil.rmtree(case_dir)
  return check(
    'history over a fixed time',
    result,
    2,
    'overlaps the history window',
  )


def opencode_probe(
  cases: Path,
  runner: Runner,
  check: Check,
  command: tuple[str, ...],
) -> bool:
  # Prints the result of every independent check of databases and histories.
  failures: list[str] = []
  check_inputs(failures)
  check_steps(failures)
  check_modes_order(failures)
  runs = (
    check_unchanged(cases, runner, check),
    check_history(cases, runner, check, command),
    check_history_files(cases, runner, check),
    check_broken(cases, runner, check),
  )
  passed = not failures and all(runs)
  say(f'{"ok" if passed else "FAIL"} opencode')
  for line in failures:
    say(f'  {line}')
  return passed
