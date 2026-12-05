# Cases of step 047: --repair on copies a killed move left, on file times, on files moved
# by hand between projects, on the leftovers PI WEB and the command leave when they are
# killed, and on a copy its owner made unreadable. Inputs no producer writes are left to
# the vitest tests of the command.

from __future__ import annotations

from .common import DATA, case
from .s031_forward import FIRST, THIRD
from .s032_forward_cases import PLAIN
from .s033_reverse import OTHER_CWD, entry, summary
from .s034_naming import answer, answered, header, named
from .s046_repair import (
  FLAT_COPY,
  P_MONTH,
  P_SESSIONS,
  P_SUMMARY,
  PROJECTS,
  Q_MONTH,
  Q_STASH,
  Q_SUMMARY,
  TREE,
  projects,
  repair_case,
)

# The session dir of pi for /work/p as a path of the case, P_SESSIONS without {root}.
HOME_P = 'home/.pi/agent/sessions/--work-p--'
P_STASH = f'{TREE}/work-p--/stash'
FIRST_FILE = f'{P_MONTH}/02/{FIRST.name}'
THIRD_FILE = f'{P_MONTH}/05/{THIRD.name}'
# Later than every entry of FIRST, as a copy that did not keep the times has it.
LATE_NS = 1_750_000_000_000_000_000
# The times of two summary backups: PI WEB links a backup to the summary it saves.
OLDER_NS = 1_720_000_000_000_000_000
NEWER_NS = 1_730_000_000_000_000_000
# THIRD archived after the summary was deleted: later than the older backup, earlier
# than the newer one.
THIRD_LATER = '2024-08-01T00:00:00.000Z'
# Leftovers named as PI WEB and the command name them, with fixed random parts.
OLDER_BACKUP = f'{P_MONTH}/.summary.json.6c2e8d3f-9a4b-4d7c-8e1f-2b3c4d5e6f7a.previous'
NEWER_BACKUP = f'{P_MONTH}/.summary.json.5b1d7c2e-8f3a-4c6b-9d0e-1a2b3c4d5e6f.previous'
STALE_BACKUP = f'{P_MONTH}/.summary.json.7d3f9e4a-0b5c-4e8d-9f2a-3c4d5e6f7a8b.previous'
SAME_BACKUP = f'{P_MONTH}/.summary.json.a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d.previous'
OTHER_BACKUP = f'{P_MONTH}/.summary.json.b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e.previous'
UNPLACED_BACKUP = f'{P_MONTH}/.summary.json.c3d4e5f6-a7b8-4c9d-8e1f-2a3b4c5d6e7f.previous'
LOST_BACKUP = f'{P_MONTH}/.summary.json.d4e5f6a7-b8c9-4d0e-9f2a-3b4c5d6e7f80.previous'
# A write of the summary of PI WEB killed before its temporary file got the name.
STALE_TEMP = (
  f'{P_MONTH}/.summary.json.4242.1730000000000.3f2a9c1e-7b4d-4e8a-9c0d-1e2f3a4b5c6d.tmp'
)
PARKED = f'{FIRST_FILE}.8e4a0f5b-1c6d-4f9e-8a3b-4d5e6f7a8b9c.moving'
PLAIN_PARKED = f'{P_MONTH}/02/{PLAIN.name}.9f5b1a6c-2d7e-4a0f-9b4c-5e6f7a8b9c0d.moving'
PARKED_ORIGINAL = f'{HOME_P}/{FIRST.name}.0a6c2b7d-3e8f-4b1a-8c5d-6f7a8b9c0d1e.moving'
DAY_COPY = f'{P_MONTH}/02/.{FIRST.name}.1b7d3c8e-4f9a-4c2b-9d6e-7a8b9c0d1e2f.copying'
ORIGINAL_COPY = f'{HOME_P}/.{FIRST.name}.2c8e4d9f-5a0b-4d3c-8e7f-8b9c0d1e2f3a.copying'

# FIRST of /work/p in its day with its record.
ARCHIVED_FIRST = {
  FIRST_FILE: FIRST.text,
  P_SUMMARY: summary(entry(FIRST, sessions=P_SESSIONS)),
}
# FIRST and THIRD of /work/p in their days with their records.
BOTH = {
  FIRST_FILE: FIRST.text,
  THIRD_FILE: THIRD.text,
  P_SUMMARY: summary(
    entry(FIRST, sessions=P_SESSIONS),
    entry(THIRD, sessions=P_SESSIONS),
  ),
}
# A restore of FIRST killed after the summary lost its last record, then THIRD archived
# into the month and its restore killed the same way: two backups and no summary, the
# archived files still in their days and linked to the restored originals. The restored
# THIRD was deleted afterwards: only the record of the newest backup keeps its file.
RESTORED_BACKUPS = {
  FIRST_FILE: FIRST.text,
  THIRD_FILE: THIRD.text,
  OLDER_BACKUP: summary(entry(FIRST, sessions=P_SESSIONS)),
  NEWER_BACKUP: summary(entry(THIRD, sessions=P_SESSIONS, archivedAt=THIRD_LATER)),
}
RESTORED_LINKS = {
  f'{HOME_P}/{FIRST.name}': FIRST_FILE,
}
# FIRST with the time of an answer a day after its id.
LATER_FIRST = FIRST._replace(
  stamp='2024-01-03T03:04:05.000Z',
  moment_ms=FIRST.moment_ms + 86_400_000,
)
# THIRD with its record, which makes the session dir of /work/p known.
ONLY_THIRD = {
  THIRD_FILE: THIRD.text,
  P_SUMMARY: summary(entry(THIRD, sessions=P_SESSIONS)),
}


def with_extra(
  value: dict[str, object],
  *,
  hardlinks: dict[str, str] | None = None,
  mtime_ns: dict[str, int] | None = None,
) -> dict[str, object]:
  if hardlinks:
    value['hardlinks'] = hardlinks
  if mtime_ns:
    value['mtime_ns'] = mtime_ns
  return value


def restored_backups(*args: str) -> dict[str, object]:
  return with_extra(
    repair_case(RESTORED_BACKUPS, args=args, root_files=[OLDER_BACKUP, NEWER_BACKUP]),
    hardlinks=RESTORED_LINKS,
    mtime_ns={OLDER_BACKUP: OLDER_NS, NEWER_BACKUP: NEWER_NS},
  )


def late_first(*args: str) -> dict[str, object]:
  # FIRST copied by an old PI WEB without its times: its last entry is a day later than
  # its id, and the copy is later than the entry.
  files = {
    **BOTH,
    FIRST_FILE: FIRST.text + answer(LATER_FIRST),
    P_SUMMARY: summary(
      entry(FIRST, sessions=P_SESSIONS, messageCount=2),
      entry(THIRD, sessions=P_SESSIONS),
    ),
  }
  return with_extra(
    repair_case(files, args=args, root_files=[P_SUMMARY]),
    mtime_ns={FIRST_FILE: LATE_NS},
  )


# FIRST copied with its month into the project of /work/q, the copy made unreadable by
# its owner: the script drops the record of the copy.
BLOCKED = repair_case({
  **ARCHIVED_FIRST,
  f'{Q_MONTH}/02/{FIRST.name}': FIRST.text,
  Q_SUMMARY: summary(entry(FIRST, sessions=P_SESSIONS)),
  PROJECTS: projects(OTHER_CWD),
}, root_files=[P_SUMMARY, Q_SUMMARY])
BLOCKED['modes'] = {
  f'{Q_MONTH}/02/{FIRST.name}': '000',
}
BLOCKED['needs_permissions'] = True

CASES = {
  # A move of the command killed between the link of the target and the removal of the
  # source, and its copy across file systems killed the same way.
  'repair-interrupted-copies': with_extra(repair_case({
    **BOTH,
    f'{P_STASH}/{THIRD.name}': THIRD.text,
  }, root_files=[P_SUMMARY]), hardlinks={f'{P_STASH}/{FIRST.name}': FIRST_FILE}),
  'repair-late-mtime': late_first(),
  'repair-fix-mtime': late_first('--fix-mtime'),
  'error-fix-mtime-opencode': case('--opencode', 'opencode.db', '--fix-mtime', *DATA),
  # FIRST copied by hand into a folder of the project of /work/q.
  'repair-copies-in-two-projects': repair_case({
    **ARCHIVED_FIRST,
    f'{Q_STASH}/{FIRST.name}': FIRST.text,
    PROJECTS: projects(OTHER_CWD),
  }, root_files=[P_SUMMARY]),
  # Sessions named with /name while PI WEB was killed before their summary got the
  # names, then moved by hand into a folder of /work/q.
  'repair-new-name': repair_case({
    f'{Q_STASH}/{FIRST.name}': named(FIRST, 'Name of FIRST'),
    f'{Q_STASH}/{THIRD.name}': named(THIRD, 'Name of THIRD'),
    P_SUMMARY: summary(
      entry(FIRST, sessions=P_SESSIONS, messageCount=2),
      entry(THIRD, sessions=P_SESSIONS, messageCount=2),
    ),
    PROJECTS: projects(OTHER_CWD),
  }, root_files=[P_SUMMARY]),
  'repair-restored-backups': restored_backups(),
  'repair-restored-backups-dry-run': restored_backups('--dry-run'),
  # An archive of THIRD killed before its backup went, and a PI WEB write of the summary
  # killed before its temporary file got the name.
  'repair-stale-backup': repair_case({
    **BOTH,
    STALE_BACKUP: summary(entry(FIRST, sessions=P_SESSIONS)),
    STALE_TEMP: '{\n  "version": 1,\n',
  }, root_files=[P_SUMMARY, STALE_BACKUP]),
  # A restore of FIRST from a month with FIRST and THIRD failed, and its undo was killed
  # after it linked the parked file back: the summary holds THIRD only, the backup both
  # records, and the file of FIRST, the parked one and the restored one are one file.
  'repair-parked-same': with_extra(repair_case({
    FIRST_FILE: FIRST.text,
    THIRD_FILE: THIRD.text,
    P_SUMMARY: summary(entry(THIRD, sessions=P_SESSIONS)),
    SAME_BACKUP: summary(
      entry(FIRST, sessions=P_SESSIONS),
      entry(THIRD, sessions=P_SESSIONS),
    ),
  }, root_files=[P_SUMMARY, SAME_BACKUP]), hardlinks={
    PARKED: FIRST_FILE,
    f'{HOME_P}/{FIRST.name}': FIRST_FILE,
  }),
  # A restore of FIRST across file systems killed after it parked the archived file and
  # copied it into pi; pi went on with the copy, PI WEB archived it again, and the
  # backup of the killed restore stayed.
  'repair-parked-other': repair_case({
    FIRST_FILE: answered(FIRST),
    PARKED: FIRST.text,
    P_SUMMARY: summary(entry(FIRST, sessions=P_SESSIONS, messageCount=2)),
    OTHER_BACKUP: summary(entry(FIRST, sessions=P_SESSIONS)),
  }, root_files=[P_SUMMARY, OTHER_BACKUP]),
  # An archive of FIRST killed after it parked the session file of pi.
  'repair-parked-original': with_extra(
    repair_case(ARCHIVED_FIRST, root_files=[P_SUMMARY]),
    hardlinks={PARKED_ORIGINAL: FIRST_FILE},
  ),
  # A restore of FIRST killed after it parked the archived file and wrote the summary,
  # the backup of the summary before the restore still there.
  'repair-parked-unplaced': with_extra(repair_case({
    **ONLY_THIRD,
    PARKED: FIRST.text,
    UNPLACED_BACKUP: summary(
      entry(FIRST, sessions=P_SESSIONS),
      entry(THIRD, sessions=P_SESSIONS),
    ),
  }, root_files=[P_SUMMARY, UNPLACED_BACKUP]), hardlinks={
    f'{HOME_P}/{FIRST.name}': PARKED,
  }),
  # The same for PLAIN, whose restored session was deleted afterwards.
  'repair-parked-lost': repair_case({
    **ONLY_THIRD,
    PLAIN_PARKED: PLAIN.text,
    LOST_BACKUP: summary(
      entry(PLAIN, sessions=P_SESSIONS),
      entry(THIRD, sessions=P_SESSIONS),
    ),
  }, root_files=[P_SUMMARY, LOST_BACKUP]),
  # A run of the command killed while it copied into archived-sessions/, and an archive
  # of FIRST by PI WEB across file systems killed while it copied the file into its day:
  # the session is still in pi and has no record.
  'repair-copying-leftovers': repair_case({
    **ONLY_THIRD,
    f'{HOME_P}/{FIRST.name}': FIRST.text,
    FLAT_COPY: header(FIRST),
    DAY_COPY: header(FIRST),
  }, root_files=[P_SUMMARY]),
  # A restore of FIRST across file systems killed while it copied the file.
  'repair-copying-original': repair_case({
    **ARCHIVED_FIRST,
    ORIGINAL_COPY: header(FIRST),
  }, root_files=[P_SUMMARY]),
  'repair-blocked-copy': BLOCKED,
}

FIXTURES: dict[str, object] = {}
