# Cases of step 076: --opencode for sessions an earlier import has put into the archive
# tree or archived-sessions/, after what pi, PI WEB, --reverse and a stopped import left.
# A user message pi wrote without an answer has no writer of that form and stays in the
# vitest tests of the command.

# The files the reference import writes in a history are made once more here to append
# what pi and PI WEB add to them: a history step writes a whole file.

# cspell:ignore opencode
from __future__ import annotations

import json
import os
import subprocess  # ruff: ignore[suspicious-subprocess-import]  # nosec B404
import tempfile
from datetime import UTC, datetime
from pathlib import Path

# MegaLinter runs pyright with no search path to the modules of this directory.
from history import history_program  # pyright: ignore[reportMissingImports]
from inputs import run_sql  # pyright: ignore[reportMissingImports]
from opencode_sql import (  # pyright: ignore[reportMissingImports]
  BASE_MS,
  OpencodeSql,
  text,
  user_data,
)

from .common import DATA
from .s073_import_new import (
  DATABASE,
  DAY,
  ENV,
  IMPORT,
  SUMMARY,
  answered,
  file_name,
  import_case,
)

ROOT_MARK = '{root}'
REVERSE = ('--reverse', *DATA)
INDEX = 'data/archived-sessions.json'
FLAT = 'data/archived-sessions'
STALE = 'stale/archived-sessions.json'
KEPT = 'kept/summary.json'
DAY_MS = 86_400_000
NS_PER_MS = 1_000_000
# A copy or a restored backup keeps an mtime a day before or after the latest entry.
EARLY_NS = (BASE_MS - DAY_MS) * NS_PER_MS
LATE_NS = (BASE_MS + DAY_MS) * NS_PER_MS
# pi and PI WEB write a day after the import.
LATER_MS = BASE_MS + DAY_MS
NAME_A = file_name('ses_a')
NAME_B = file_name('ses_b', 100)


def imported() -> dict[str, object]:
  return {'run': {'args': list(IMPORT)}}


def reversed_back() -> dict[str, object]:
  return {'run': {'args': list(REVERSE)}}


def delta(rows: OpencodeSql, *extra: str) -> dict[str, object]:
  return {'sql': {'database': DATABASE, 'text': rows.take() + ''.join(extra)}}


def written(path: str, contents: str, *, root: bool = False) -> dict[str, object]:
  return {'write': {'path': path, 'text': contents, 'root': root}}


def asked(rows: OpencodeSql, session_id: str, offset: int) -> None:
  # A session with a user message opencode has not answered yet, ten milliseconds
  # after its start.
  rows.session(session_id, offset)
  rows.message(session_id, f'{session_id}-u', offset + 10, user_data(), [text('hi')])


def more(rows: OpencodeSql, session_id: str, offset: int) -> None:
  # A user message opencode has added since the import, 30 ms after the session start.
  rows.message(session_id, f'{session_id}-u2', offset + 30, user_data(), [text('more')])


def imported_files(database: str) -> dict[str, str]:
  # The archive files the reference import writes for the database, by their paths in
  # the run, with {root} for its directory as the history writes them.
  with tempfile.TemporaryDirectory() as directory:
    root = Path(directory)
    (root / 'data').mkdir()
    run_sql(root / DATABASE, database)
    env = {
      'PATH': os.environ.get('PATH', os.defpath),
      'HOME': str(root / 'home'),
      'LANG': 'C.UTF-8',
    }
    env.update({key: value.replace(ROOT_MARK, directory) for key, value in ENV.items()})
    args = [arg.replace(ROOT_MARK, directory) for arg in IMPORT]
    subprocess.run(  # ruff: ignore[subprocess-without-shell-equals-true]
      [*history_program(), *args],
      cwd=root,
      env=env,
      capture_output=True,
      check=True,
    )  # nosec B603
    files = sorted(path for path in (root / 'data').rglob('*') if path.is_file())
    return {
      path.relative_to(root).as_posix():
        path.read_text(encoding='utf-8').replace(directory, ROOT_MARK)
      for path in files
    }


def line(entry: dict[str, object]) -> str:
  # A line of pi and PI WEB: JSON.stringify gives no spaces.
  return json.dumps(entry, ensure_ascii=False, separators=(',', ':')) + '\n'


def stamp(moment_ms: int) -> str:
  moment = datetime.fromtimestamp(moment_ms / 1000, tz=UTC)
  return moment.isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def last_id(session: str) -> object:
  return json.loads(session.splitlines()[-1])['id']


def continued(session: str) -> str:
  # pi resumed the session: it notes the thinking level first, then writes the user
  # message and the answer of another API, each with a random id.
  level: dict[str, object] = {
    'type': 'thinking_level_change',
    'id': '7c1d2e3f',
    'parentId': last_id(session),
    'timestamp': stamp(LATER_MS),
    'thinkingLevel': 'medium',
  }
  user: dict[str, object] = {
    'type': 'message',
    'id': '8d2e3f40',
    'parentId': '7c1d2e3f',
    'timestamp': stamp(LATER_MS + 1000),
    'message': {
      'role': 'user',
      'content': [{'type': 'text', 'text': 'go on'}],
      'timestamp': LATER_MS + 1000,
    },
  }
  cost = {'input': 0, 'output': 0, 'cacheRead': 0, 'cacheWrite': 0, 'total': 0}
  usage = {
    'input': 1,
    'output': 1,
    'cacheRead': 0,
    'cacheWrite': 0,
    'totalTokens': 2,
    'cost': cost,
  }
  answer: dict[str, object] = {
    'type': 'message',
    'id': '9e3f4051',
    'parentId': '8d2e3f40',
    'timestamp': stamp(LATER_MS + 2000),
    'message': {
      'role': 'assistant',
      'content': [{'type': 'text', 'text': 'done'}],
      'api': 'anthropic-messages',
      'provider': 'anthropic',
      'model': 'claude-sonnet-4-5',
      'usage': usage,
      'stopReason': 'stop',
      'timestamp': LATER_MS + 2000,
    },
  }
  return session + line(level) + line(user) + line(answer)


def unchanged(*extra: str) -> dict[str, object]:
  # T:1670: nothing new in the database, a session without an answer, whose file the
  # command writes byte for byte as Python does.
  rows = OpencodeSql()
  asked(rows, 'ses_a', 0)
  return import_case(rows.database(), *extra, history=[imported()])


def copied() -> dict[str, object]:
  # T:1680: two copies with an mtime a day before and after their latest entries.
  rows = OpencodeSql()
  asked(rows, 'ses_a', 0)
  asked(rows, 'ses_b', 100)
  times = {f'{DAY}/{NAME_A}': EARLY_NS, f'{DAY}/{NAME_B}': LATE_NS}
  return import_case(rows.database(), history=[imported(), {'mtime_ns': times}])


def python_numbers() -> dict[str, object]:
  # T:1670 for a file Python wrote with an answer: cost 0.0 of Python is 0 of the
  # command, so the command rewrites it once.
  rows = OpencodeSql()
  answered(rows, 'ses_a', 0)
  return import_case(rows.database(), history=[imported()])


def python_numbers_copied() -> dict[str, object]:
  # T:1680 for files Python wrote with an answer: the rewrite sets the mtime of their
  # latest entries, as any update does.
  rows = OpencodeSql()
  answered(rows, 'ses_a', 0)
  answered(rows, 'ses_b', 100)
  times = {f'{DAY}/{NAME_A}': EARLY_NS, f'{DAY}/{NAME_B}': LATE_NS}
  return import_case(rows.database(), history=[imported(), {'mtime_ns': times}])


def rewritten() -> dict[str, object]:
  # T:1695 and what T:1731 shows besides the atime: a new message in two sessions, one
  # file of mode 0640, mtime values after and before their latest entries.
  rows = OpencodeSql()
  answered(rows, 'ses_a', 0)
  answered(rows, 'ses_b', 100)
  database = rows.database()
  more(rows, 'ses_a', 0)
  more(rows, 'ses_b', 100)
  times = {f'{DAY}/{NAME_A}': LATE_NS, f'{DAY}/{NAME_B}': EARLY_NS}
  history: list[dict[str, object]] = [
    imported(),
    {'modes': {f'{DAY}/{NAME_A}': '640'}},
    {'mtime_ns': times},
    delta(rows),
  ]
  return import_case(database, history=history)


def renamed() -> dict[str, object]:
  # T:1745: PI WEB renamed the archived session, which appends the name to the file and
  # writes it into the summary; opencode has a new message since and, as it does for any
  # new message, a later time_updated of the session: the record keeps its archivedAt
  # of the import, which a command that took it from the database would change.
  rows = OpencodeSql()
  answered(rows, 'ses_a', 0)
  database = rows.database()
  files = imported_files(database)
  session = files[f'{DAY}/{NAME_A}']
  name = {
    'type': 'session_info',
    'id': 'a4b5c6d7',
    'parentId': last_id(session),
    'timestamp': stamp(LATER_MS),
    'name': 'Renamed',
  }
  summary = json.loads(files[SUMMARY])
  summary['sessions'][0]['name'] = 'Renamed'
  more(rows, 'ses_a', 0)
  # The time is BASE_MS + 30, that of the new message; a literal needs no SQL escape.
  sql = "UPDATE session SET time_updated = 1760000000030 WHERE id = 'ses_a';\n"
  history: list[dict[str, object]] = [
    imported(),
    written(f'{DAY}/{NAME_A}', session + line(name)),
    written(SUMMARY, json.dumps(summary, indent=2) + '\n', root=True),
    delta(rows, sql),
  ]
  return import_case(database, history=history)


def dot_named() -> dict[str, object]:
  # T:1785: the file has a leading dot; its header tells the session.
  rows = OpencodeSql()
  asked(rows, 'ses_a', 0)
  hidden: dict[str, object] = {
    'move': {'from': f'{DAY}/{NAME_A}', 'to': f'{DAY}/.{NAME_A}'},
  }
  return import_case(rows.database(), history=[imported(), hidden])


def continued_database() -> tuple[OpencodeSql, str, str]:
  # A session with an answer, the file the script imports for it and, after the
  # database was taken, a new message of opencode.
  rows = OpencodeSql()
  answered(rows, 'ses_a', 0)
  database = rows.database()
  session = imported_files(database)[f'{DAY}/{NAME_A}']
  more(rows, 'ses_a', 0)
  return rows, database, session


def continued_in_pi() -> dict[str, object]:
  # T:1810: pi went on with the session in the tree, opencode too.
  rows, database, session = continued_database()
  history: list[dict[str, object]] = [
    imported(),
    written(f'{DAY}/{NAME_A}', continued(session)),
    delta(rows),
  ]
  return import_case(database, history=history)


def without_record() -> dict[str, object]:
  # T:1834 where the file lies in its place: an import stopped before its summary.
  rows = OpencodeSql()
  answered(rows, 'ses_a', 0)
  database = rows.database()
  more(rows, 'ses_a', 0)
  return import_case(database, history=[imported(), {'remove': SUMMARY}, delta(rows)])


def dry_run() -> dict[str, object]:
  rows = OpencodeSql()
  answered(rows, 'ses_a', 0)
  database = rows.database()
  more(rows, 'ses_a', 0)
  return import_case(database, '--dry-run', history=[imported(), delta(rows)])


def flat() -> dict[str, object]:
  # T:2573: --reverse moved the session into archived-sessions/ with its record.
  rows = OpencodeSql()
  answered(rows, 'ses_a', 0)
  database = rows.database()
  more(rows, 'ses_a', 0)
  return import_case(database, history=[imported(), reversed_back(), delta(rows)])


def flat_unlisted() -> dict[str, object]:
  # T:2597: --reverse was killed after its move, before it wrote the index and removed
  # the record of the session from summary.json: the file lies in archived-sessions/,
  # there is no index, and the summary still has the record, as before --reverse.
  rows = OpencodeSql()
  answered(rows, 'ses_a', 0)
  database = rows.database()
  more(rows, 'ses_a', 0)
  history: list[dict[str, object]] = [
    imported(),
    {'copy': {'from': SUMMARY, 'to': KEPT}},
    reversed_back(),
    {'remove': INDEX},
    {'move': {'from': KEPT, 'to': SUMMARY}},
    delta(rows),
  ]
  return import_case(database, history=history)


def flat_continued() -> dict[str, object]:
  # T:1810 in archived-sessions/: pi went on with the session before --reverse.
  rows, database, session = continued_database()
  history: list[dict[str, object]] = [
    imported(),
    reversed_back(),
    written(f'{FLAT}/{NAME_A}', continued(session)),
    delta(rows),
  ]
  return import_case(database, history=history)


def flat_stale_index() -> dict[str, object]:
  # The second half of T:1852: an update of the flat file was stopped before it wrote
  # the index, which keeps the old count. Sessions without an answer, so the file is
  # unchanged for the command too.
  rows = OpencodeSql()
  asked(rows, 'ses_a', 0)
  database = rows.database()
  more(rows, 'ses_a', 0)
  history: list[dict[str, object]] = [
    imported(),
    reversed_back(),
    {'copy': {'from': INDEX, 'to': STALE}},
    delta(rows),
    imported(),
    {'remove': INDEX},
    {'move': {'from': STALE, 'to': INDEX}},
  ]
  return import_case(database, history=history)


def parent_child() -> dict[str, object]:
  # The parent has a new message and a child opencode has started since: the child
  # refers to the file of its updated parent.
  rows = OpencodeSql()
  answered(rows, 'ses_p', 0)
  database = rows.database()
  more(rows, 'ses_p', 0)
  answered(rows, 'ses_c', 100, parent='ses_p')
  return import_case(database, history=[imported(), delta(rows)])


CASES = {
  'update-unchanged': unchanged(),
  'update-copied': copied(),
  'update-python-numbers': python_numbers(),
  'update-python-numbers-copied': python_numbers_copied(),
  'update-rewritten': rewritten(),
  'update-renamed': renamed(),
  'update-dot-named': dot_named(),
  'update-continued-in-pi': continued_in_pi(),
  'update-without-record': without_record(),
  'update-dry-run': dry_run(),
  'update-dry-run-unchanged': unchanged('--dry-run'),
  'update-flat': flat(),
  'update-flat-unlisted': flat_unlisted(),
  'update-flat-continued': flat_continued(),
  'update-flat-stale-index': flat_stale_index(),
  'update-parent-child': parent_child(),
}

FIXTURES: dict[str, object] = {}
