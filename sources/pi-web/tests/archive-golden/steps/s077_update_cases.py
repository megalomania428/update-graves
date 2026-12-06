# Cases of step 077: --opencode over sessions an earlier import put into the archive,
# named or rewritten with the times they had, after --reverse, where --repair moved
# them and in a stash folder of their project, and --repair over imported sessions.
# The access times the Python tests check stay in the vitest tests of the command:
# golden compares none.

# cspell:ignore opencode preimage preimages
from __future__ import annotations

# MegaLinter runs pyright with no search path to the modules of this directory.
from inputs import FAKE_PI_PATH, fake_pi  # pyright: ignore[reportMissingImports]
from opencode_sql import (  # pyright: ignore[reportMissingImports]
  OTHER_CWD,
  OpencodeSql,
  text,
  user_data,
)

from .common import DATA
from .s046_repair import projects
from .s073_import_new import (
  DAY,
  DEFAULT_TITLE,
  MONTH,
  NAMING,
  SUMMARY,
  answered,
  import_case,
)
from .s076_import_update import (
  EARLY_NS,
  FLAT,
  LATE_NS,
  NAME_A,
  NAME_B,
  delta,
  imported,
  more,
  reversed_back,
)

REPAIR = ('--repair', *DATA)
PROJECTS = 'data/projects.json'
# The month of BASE_MS in the project of OTHER_CWD.
OTHER_MONTH = 'data/archived-projects/work-proj-b--/2025/10'
# A folder of the project of CWD a file was moved into by hand.
STASH = 'data/archived-projects/work-proj-a--/stash'
FILE_A = f'{DAY}/{NAME_A}'
FILE_B = f'{DAY}/{NAME_B}'
# The files of a pair with an mtime after and before their latest entries.
TIMES = {
  FILE_A: LATE_NS,
  FILE_B: EARLY_NS,
}
# The copies of the imported files the runner compares the named files with.
PREIMAGES = {
  FILE_A: f'preimage/{NAME_A}',
  FILE_B: f'preimage/{NAME_B}',
}


def unanswered(
  rows: OpencodeSql,
  session_id: str,
  offset: int,
  parent: str | None = None,
  **fields: object,
) -> None:
  # asked of step 076 with a parent and the fields of the session row given.
  rows.session(session_id, offset, parent, **fields)
  rows.message(session_id, f'{session_id}-u', offset + 10, user_data(), [text('hi')])


def kept() -> list[dict[str, object]]:
  # The history steps that copy the imported files of the pair as preimages.
  return [{
    'copy': {
      'from': target,
      'to': source,
    },
  } for target, source in PREIMAGES.items()]


def naming(
  database: str,
  *extra: str,
  history: list[dict[str, object]],
) -> dict[str, object]:
  # The import with --name-unnamed and the fake pi of the runner over the database.
  value = import_case(database, *NAMING, *extra, history=history)
  script, mode = fake_pi('success')
  value['files'] = {
    FAKE_PI_PATH: script,
  }
  value['modes'] = {
    FAKE_PI_PATH: mode,
  }
  return value


def changed_pair() -> tuple[OpencodeSql, str]:
  # Two unnamed sessions with an answer and, after the database was taken, a new
  # message in each.
  rows = OpencodeSql()
  answered(rows, 'ses_a', 0, title=DEFAULT_TITLE)
  answered(rows, 'ses_b', 100, title=DEFAULT_TITLE)
  database = rows.database()
  more(rows, 'ses_a', 0)
  more(rows, 'ses_b', 100)
  return rows, database


def changed_single() -> tuple[OpencodeSql, str]:
  # A session with an answer and, after the database was taken, a new message.
  rows = OpencodeSql()
  answered(rows, 'ses_a', 0)
  database = rows.database()
  more(rows, 'ses_a', 0)
  return rows, database


def naming_stored() -> dict[str, object]:
  # T:1607: nothing new in the database, two unnamed sessions without an answer, whose
  # files the command keeps byte for byte as Python does, with an mtime a day after
  # and before their latest entries; the import names them and keeps their times.
  rows = OpencodeSql()
  unanswered(rows, 'ses_a', 0, title=DEFAULT_TITLE)
  unanswered(rows, 'ses_b', 100, title=DEFAULT_TITLE)
  history: list[dict[str, object]] = [imported(), {
    'mtime_ns': TIMES,
  }, *kept()]
  value = naming(rows.database(), history=history)
  value['named_sessions'] = dict(PREIMAGES)
  return value


def rewritten_unnamed() -> dict[str, object]:
  # T:1645: the new messages rewrite both files, --name-limit 0 leaves them unnamed.
  rows, database = changed_pair()
  history: list[dict[str, object]] = [imported(), {
    'mtime_ns': TIMES,
  }, delta(rows)]
  return naming(database, '--name-limit', '0', history=history)


def rewritten_named() -> dict[str, object]:
  # T:1648: the new messages rewrite both files, the import names them.
  rows, database = changed_pair()
  history: list[dict[str, object]] = [
    imported(),
    {
      'mtime_ns': TIMES,
    },
    *kept(),
    delta(rows),
  ]
  value = naming(database, history=history)
  value['named_sessions'] = dict(PREIMAGES)
  return value


def read_only() -> dict[str, object]:
  # T:1651: their owner made both files read-only; the new messages rewrite them with
  # their mode, the naming leaves them unnamed with a warning.
  rows, database = changed_pair()
  modes = {
    FILE_A: '444',
    FILE_B: '444',
  }
  history: list[dict[str, object]] = [imported(), {
    'modes': modes,
  }, delta(rows)]
  value = naming(database, history=history)
  value['needs_permissions'] = True
  return value


def flat_pair() -> dict[str, object]:
  # T:1736 besides the atime: --reverse moved both sessions into archived-sessions/,
  # one file has mode 0640, the mtime values lie after and before their latest entries.
  rows, database = changed_pair()
  flat_a = f'{FLAT}/{NAME_A}'
  flat_b = f'{FLAT}/{NAME_B}'
  history: list[dict[str, object]] = [
    imported(),
    reversed_back(),
    {
      'modes': {
        flat_a: '640',
      },
    },
    {
      'mtime_ns': {
        flat_a: LATE_NS,
        flat_b: EARLY_NS,
      },
    },
    delta(rows),
  ]
  return import_case(database, history=history)


def after_repair() -> dict[str, object]:
  # T:1764: the month was moved by hand into the project of OTHER_CWD and --repair put
  # the file and its record there; the update finds the file where it lies.
  rows, database = changed_single()
  history: list[dict[str, object]] = [
    imported(),
    {
      'move': {
        'from': MONTH,
        'to': OTHER_MONTH,
      },
    },
    {
      'run': {
        'args': list(REPAIR),
      },
    },
    delta(rows),
  ]
  value = import_case(database, history=history)
  value['files'] = {
    PROJECTS: projects(OTHER_CWD),
  }
  return value


def stashed() -> dict[str, object]:
  # T:1834: the file was moved by hand into a stash folder of its project without its
  # summary; the update leaves it there without a record and warns.
  rows, database = changed_single()
  history: list[dict[str, object]] = [
    imported(),
    {
      'remove': SUMMARY,
    },
    {
      'move': {
        'from': FILE_A,
        'to': f'{STASH}/{NAME_A}',
      },
    },
    delta(rows),
  ]
  return import_case(database, history=history)


def repair_moved_month() -> dict[str, object]:
  # --repair after T:1764 moved the month of an imported session by hand.
  rows = OpencodeSql()
  unanswered(rows, 'ses_a', 0)
  history: list[dict[str, object]] = [
    imported(),
    {
      'move': {
        'from': MONTH,
        'to': OTHER_MONTH,
      },
    },
  ]
  value = import_case(rows.database(), history=history)
  value['args'] = list(REPAIR)
  value['files'] = {
    PROJECTS: projects(OTHER_CWD),
  }
  return value


def repair_stashed() -> dict[str, object]:
  # --repair after T:1834 moved an imported file without its summary into a stash.
  rows = OpencodeSql()
  unanswered(rows, 'ses_a', 0)
  history: list[dict[str, object]] = [
    imported(),
    {
      'remove': SUMMARY,
    },
    {
      'move': {
        'from': FILE_A,
        'to': f'{STASH}/{NAME_A}',
      },
    },
  ]
  value = import_case(rows.database(), history=history)
  value['args'] = list(REPAIR)
  return value


def unchanged_after_child() -> dict[str, object]:
  # An import that updated a parent and imported its new child, then a run with
  # nothing new: both files stay as they are. Sessions without an answer, so the
  # files Python wrote are unchanged for the command too.
  rows = OpencodeSql()
  unanswered(rows, 'ses_p', 0)
  database = rows.database()
  more(rows, 'ses_p', 0)
  unanswered(rows, 'ses_c', 100, 'ses_p')
  return import_case(database, history=[imported(), delta(rows), imported()])


CASES = {
  'reimport-naming-stored': naming_stored(),
  'reimport-rewritten-unnamed': rewritten_unnamed(),
  'reimport-rewritten-named': rewritten_named(),
  'reimport-read-only': read_only(),
  'reimport-flat-pair': flat_pair(),
  'reimport-after-repair': after_repair(),
  'reimport-stashed': stashed(),
  'reimport-unchanged-after-child': unchanged_after_child(),
  'repair-imported-moved-month': repair_moved_month(),
  'repair-imported-stash': repair_stashed(),
}

FIXTURES: dict[str, object] = {}
