# Fixtures of step 064: an opencode session as a whole pi session file, the place of the
# session and the update of an archived file.

# cspell:ignore jsonl cfuvid filediff todowrite todos
from __future__ import annotations

import io
import json
from itertools import starmap
from pathlib import Path
from types import SimpleNamespace
from typing import TYPE_CHECKING, TypedDict

from .s054_tool_plan import tool
from .s061_session_writer import record
from .s062_messages import NEW_YEAR_MS, PNG, SECOND_MS, text, user_data
from .s062_messages import user as row
from .s063_assistant import assistant_data, reasoning, step

if TYPE_CHECKING:
  from collections.abc import Iterator
  from types import ModuleType

  from .s061_session_writer import ScriptWriter
  from .s062_messages import Message

# The transcription has no mode of its own until the opencode import, so the step adds
# no golden case.
CASES: dict[str, dict[str, object]] = {}

SESSION_ID = 'ses_f'
CWD = '/work/proj-a'
PARENT = '/agent/sessions/parent.jsonl'
# The cwd, tree root, file in the session dir of pi and parent file of a place.
PLACE: dict[str, object] = {
  'cwd': CWD,
  'root': '/data',
  'original': f'/agent/sessions/{SESSION_ID}.jsonl',
  'parent_path': None,
}
CHILD = {
  **PLACE,
  'parent_path': PARENT,
}


class Rows(TypedDict):
  # The rows the reader gives for one session.
  record: dict[str, object]
  events: list[dict[str, object]]
  messages: list[Message]


class Quiet:
  # The progress of the converter without its lines.
  def show(self) -> None:
    pass


class Source:
  # The reader of the script in memory: the rows of one session as the reader of step
  # 071 gives them.
  def __init__(
    self,
    script: ModuleType,
    session_record: dict[str, object],
    events: list[dict[str, object]],
    messages: list[Message],
  ) -> None:
    self.record = session_record
    self.rows = events
    self.added = [(
      script.OpencodeMessage(message_id, created, data, columns),
      list(starmap(script.OpencodePart, parts)),
    ) for message_id, created, data, columns, parts in messages]

  def session_record(self, session: object) -> dict[str, object]:
    del session
    return self.record

  def events(self, session_id: str) -> list[dict[str, object]]:
    del session_id
    return list(self.rows)

  def messages(self, session_id: str) -> Iterator[object]:
    del session_id
    return (message for message, _ in self.added)

  def parts(self, message_id: str) -> list[object]:
    found = (parts for message, parts in self.added if message.message_id == message_id)
    return next(found)


def at(second: int) -> int:
  return NEW_YEAR_MS + second * SECOND_MS


def session_row(**fields: object) -> dict[str, object]:
  # The session row of OpencodeDb.session T:119-138 at the new year.
  return {
    'id': SESSION_ID,
    'project_id': 'prj_a',
    'parent_id': None,
    'slug': 'quick-falcon',
    'directory': CWD,
    'title': 'A real title',
    'version': '1.2.16',
    'share_url': None,
    'time_created': at(0),
    'time_updated': at(0) + 1,
    'time_archived': None,
    **fields,
  }


def session_record(session: dict[str, object]) -> dict[str, object]:
  # The record the reader gives: the session row as it is, the project row and the todos.
  # The translation writes it unchanged; dropping the share link is the work of the
  # reader of step 071.
  return {
    'sessionID': SESSION_ID,
    'session': session,
    'project': {
      'id': 'prj_a',
      'worktree': CWD,
      'name': 'demo',
    },
    'todos': [{
      'session_id': SESSION_ID,
      'content': 'write tests',
      'position': 0,
    }],
  }


def event(event_id: str, second: int, kind: str) -> dict[str, object]:
  # The session_message row of event() of LosslessTest T:1477-1494.
  return {
    'id': event_id,
    'session_id': SESSION_ID,
    'type': kind,
    'time_created': at(second),
    'time_updated': at(second),
    'data': json.dumps({
      'type': kind,
      'time': {
        'created': at(second),
      },
    }),
  }


# jscpd:ignore-start  # noqa: ERA001
def full_tools() -> list[dict[str, object]]:
  # full_tools() of the Python tests T:308-383.
  filediff = {
    'file': 'a.py',
    'before': 'x\n',
    'after': 'y\n',
    'additions': 1,
  }
  edit = tool(
    'edit',
    {
      'filePath': 'a.py',
      'oldString': 'x',
      'newString': 'y',
    },
    metadata={
      'filediff': filediff,
      'diff': 'Index: a.py',
      'diagnostics': {},
    },
  )
  edit['metadata'] = {
    'openai': {
      'itemId': 'i1',
    },
  }
  todos = [{
    'content': 'a',
    'status': 'pending',
  }]
  return [
    {
      'type': 'step-start',
      'snapshot': 'abc',
    },
    {
      'type': 'reasoning',
      'text': 'think',
      'metadata': {
        'signature': 's',
      },
    },
    text('done'),
    edit,
    tool('bash', {
      'command': 'ls',
    }, 'out', metadata={
      'output': 'out',
      'exit': 0,
    }),
    tool('todowrite', {
      'todos': todos,
    }, '[]', metadata={
      'todos': todos,
    }),
    tool('read', {
      'filePath': 'a.py',
      'offset': 3,
    }, '<file>\n00004| x'),
    tool('bash', {
      'command': 'false',
    }, None, status='error', error='exit 1'),
    tool('bash', {
      'command': 'sleep',
    }, None, status='running'),
    step(10, 5, 0.25),
    {
      'type': 'patch',
      'hash': 'h1',
      'files': ['a.py'],
    },
    {
      'type': 'agent',
      'name': 'explore',
    },
  ]


def lossless_messages() -> list[Message]:
  # The messages of LosslessTest.full_session T:1374-1475.
  summary = {
    'diffs': [{
      'file': 'a.py',
      'before': 'x\n',
      'after': 'y\n',
    }],
  }
  image = {
    'type': 'file',
    'mime': 'image/png',
    'url': PNG,
  }
  error = {
    'name': 'APIError',
    'data': {
      'message': 'bad gateway',
      'responseHeaders': {
        'Set-Cookie': '_cfuvid=1',
        'request-id': 'req_1',
      },
    },
  }
  compaction = {
    'type': 'compaction',
    'auto': True,
  }
  path = {
    'cwd': CWD,
  }
  return [
    row('m1', 10, {
      **user_data(),
      'summary': summary,
    }, [text('please'), image]),
    row('m2', 20, assistant_data(path=path), full_tools()),
    row('m3', 30, assistant_data(error=error), [step(1, 1, 0)]),
    row('m4', 40, user_data(), [compaction]),
    row('m5', 41, assistant_data(summary=True), [text('summary text'), reasoning('why')]),
  ]
# jscpd:ignore-end  # noqa: ERA001


def exchange() -> list[Message]:
  return [
    row('u1', 10, user_data(), [text('hi')]),
    row('a1', 11, assistant_data(), [text('hello')]),
  ]


def names() -> list[dict[str, object]]:
  # Later names of an archived file: one with an id, one without.
  return [
    {
      'type': 'session_info',
      'id': 'name0001',
      'parentId': 'old',
      'timestamp': '2026-02-01T00:00:00.000Z',
      'name': 'kept name',
    },
    {
      'type': 'session_info',
      'parentId': 'name0001',
      'timestamp': '2026-01-15T00:00:00.000Z',
      'name': 'last name',
    },
  ]


def place(
  script: ModuleType,
  session: dict[str, object],
  fields: dict[str, object],
) -> object:
  opencode_session = script.OpencodeSession.of(session)
  cwd = fields['cwd']
  slot = script.TreeSlot.at(Path(str(fields['root'])), cwd, opencode_session.created)
  original = Path(str(fields['original']))
  parent = fields['parent_path']
  return script.OpencodePlace(opencode_session, cwd, slot, original, parent)


def placed(
  script: ModuleType,
  session: dict[str, object],
  fields: dict[str, object],
  message_count: int,
  name: str | None,
) -> object:
  # The header, file and summary record of a place.
  where = place(script, session, fields)
  return {
    'header': where.header(),
    'target': str(where.target),
    'entry': where.entry(message_count, name).to_summary(),
  }


def transcription(
  script: ModuleType,
  session: dict[str, object],
  fields: dict[str, object],
  rows: Rows,
  stored: dict[str, object] | None,
) -> object:
  # A new file without a stored one, else an update by the header and the later names
  # of the stored file.
  source = Source(script, rows['record'], rows['events'], rows['messages'])
  where = place(script, session, fields)
  if stored is None:
    written = script.Transcription(source, where)
  else:
    carried = stored['carried']
    archived = SimpleNamespace(header=stored['header'], carried=lambda: list(carried))
    written = script.Transcription.updating(source, where, archived)
  handle = io.BytesIO()
  written.write(handle, Quiet())
  return {
    # The lines as text keep the key order of the file.
    'lines': handle.getvalue().decode().split('\n'),
    'header': written.header,
    'message_count': written.message_count,
    'latest_stamp': written.latest_stamp,
    'name': written.name,
  }


def place_scenarios() -> list[tuple[object, ...]]:
  # No archive time takes the update time; a time of 0 is a time.
  return [
    (session_row(), PLACE, 2, 'A real title'),
    (session_row(time_archived=0), CHILD, 0, None),
    (session_row(time_archived=at(60)), CHILD, 5, ''),
  ]


def rows_of(
  session: dict[str, object],
  events: list[dict[str, object]],
  messages: list[Message],
) -> Rows:
  return {
    'record': session_record(session),
    'events': events,
    'messages': messages,
  }


def transcription_scenarios() -> list[tuple[object, ...]]:
  lossless = session_row(version='1.1.53')
  lossless_events = [
    event('evt_1', 5, 'agent-switched'),
    event('evt_0', 10, 'model-switched'),
    event('evt_2', 15, 'model-switched'),
    event('evt_3', 50, 'agent-switched'),
  ]
  default_title = session_row(title='New session - 2026-01-01T00:00:00.000Z')
  moved = {
    'type': 'session',
    'version': 3,
    'id': SESSION_ID,
    'timestamp': '2026-01-01T00:00:00.000Z',
    'cwd': '/work/moved',
    'parentSession': '/agent/sessions/old-parent.jsonl',
  }
  odd = {
    'cwd': 5,
    'parentSession': {
      'id': 'x',
    },
  }
  empty_cwd = {
    'cwd': '',
    'parentSession': None,
  }
  carried = {
    'header': moved,
    'carried': names(),
  }
  plain = session_row()
  full = rows_of(lossless, lossless_events, lossless_messages())
  talk = rows_of(plain, [], exchange())
  return [
    # Events before, at, between and after the messages, a held compaction at the end.
    (lossless, PLACE, full, None),
    # A child without a name, then events without messages.
    (default_title, CHILD, rows_of(default_title, [], exchange()), None),
    (plain, PLACE, rows_of(plain, lossless_events, []), None),
    # Updates: the stored cwd and parent win, a cwd not a string and a null parent do
    # not, the later names come last with their ids kept.
    (plain, CHILD, talk, carried),
    (plain, CHILD, talk, {
      'header': odd,
      'carried': [],
    }),
    (plain, CHILD, talk, {
      'header': empty_cwd,
      'carried': [],
    }),
    (plain, CHILD, rows_of(plain, [], []), {
      'header': {},
      'carried': names(),
    }),
  ]


def transcription_fixtures(writer: ScriptWriter) -> None:
  for given in place_scenarios():
    record(writer, 'placed', placed, *given)
  for given in transcription_scenarios():
    record(writer, 'transcription', transcription, *given)


# File name in the fixtures directory -> function that fills it.
FIXTURES = {
  'opencode-transcription.jsonl': transcription_fixtures,
}
