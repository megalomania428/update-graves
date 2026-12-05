# `@raven428/pi-web`

<!-- markdownlint-disable MD013 -->
<!-- cspell:ignore enum jmfederico patchset subkey subsession toolArgs toolContent subsessions cwds virtualkeyboardpolicy Σtotal unrepaired rebind selftest -->

Patched build of [pi-web](https://github.com/jmfederico/pi-web), distributed as the `@raven428/pi-web` npm tarball in [GitHub Releases](https://github.com/megalomania428/update-graves/releases). The upstream ref and the patch number live in `build.yaml`: `ref: v1.202609.0` with `patch: 13` and `patch_width: 3` sets the package version to `1.202609.0-p012`. Pull requests and manual builds use `1.202609.0-p013.dev.<run>.<attempt>` and the shared `v999` draft.

`pi2lc` has its own semver in `pi2lc/package.json`, starting at `0.1.0` and independent of the pi-web version: every change under `pi2lc/` raises it, and its release asset is `pi2lc-<version>.tgz`. Pull requests and manual builds use `<version>-dev.<run>.<attempt>`.

Installation: `npm i -g <asset .tgz URL>`. For example:

```bash
npm i -g 'https://github.com/megalomania428/update-graves/releases/download/pi-web-v1.202609.0p013/pi-web-1_202609_0-p013.tgz'
```

The package requires Node.js >=22.19.0 and is not a standalone executable. Native dependencies such as `node-pty` can require build tools on the installation machine.

## List of patches

- `archive-cli/` – the full copy of upstream that carries `pi-web-archive` in place of the patch `917-session-archive-cli` until the command is ported, see below
  - it takes the flags of the script by their full names and numbers only as plain ASCII decimals, so abbreviations, `1_000`, `inf` or `٥` give exit code 2, and its error messages are its own
  - it reads times only in the form `2026-01-02T03:04:05.678Z` that pi, pi-web, opencode and the script write and takes other stamps as missing
  - it reads JSON by the rules of Node, so `NaN` or `Infinity` make a file unreadable and `1.0` counts as the integer `1`
    - an object keeps its keys that are integers, such as `"1"`, before the others, where the script keeps the order of writing
  - it writes a lone UTF-16 surrogate in a session name or a first message to `summary.json` and `archived-sessions.json` escaped as `\udXXX`, where the script stops with exit code 2
  - the first Ctrl+C prints a notice to stderr and lets the file operation in progress end or remove its temporary file, then the run writes its summaries, prints `interrupted` and the counters and dies by SIGINT
    - the script stops the same way, but prints a trace instead of the line and the counters
    - a second Ctrl+C stops it at once, as `kill -INT` does, and `--repair` picks up what is left
  - in tool calls and files of opencode it takes `0.0.0-…` versions of preview builds for ones whose `read` counts lines from 1, reads `data:` and `;base64` of a data URL in any case and sizes base64 data by its decoded bytes
  - an interrupted tool call of opencode with part of its output in `metadata.output` gives a result with that output, an empty line and the error, as pi does for an aborted `bash`, where the script gives only the error
  - it splits an `apply_patch` of opencode on several files at the headers opencode reads: from the start of a line, with or without a space after the colon; the script also takes indented ones and needs the space
  - it gives a reply of opencode that a content filter of the provider stopped, `finish: "content-filter"` without an error, the stop reason `error` and the error message `Provider finish_reason: content-filter`, as pi does, where the script gives the stop reason `stop`
  - it keeps a user text of opencode marked `ignored`, which opencode shows only to the user, out of the pi user message and only in its `opencode-import.message` entry, where the script makes it a user text
  - it keeps a `text/plain` or `application/x-directory` file, which opencode never gives the model, only in that entry too, where the script adds an attachment note
  - it gives an opencode reply with tool calls that ended in an error, abort or filter `toolUse` and keeps its error message, as pi drops it but not its results; the script writes `error`, `aborted` or, for a filter, `stop`
  - it makes an opencode summary with an error an ordinary reply, as opencode does not compact on it, where the script compacts whenever the summary has a text
  - it replaces a lone UTF-16 surrogate in a session name, which a repeated `--opencode` carries from the earlier session file, with the replacement character `U+FFFD` in the session file, `summary.json` and `archived-sessions.json` alike, where the script keeps the surrogate in the name and fails to write `summary.json`
  - `--opencode` needs Node 22.19+, 23.10+ or 24+ and stops with exit code 2 on other versions, as Node 23.0–23.9 has no `node:sqlite` or cannot open the database immutable
  - on an integer outside ±(2^53 − 1) in the opencode database `--opencode` stops with exit code 2, where the script reads it; opencode keeps milliseconds there, which never reach such values
  - `--repair` and `--opencode` stop with code 2 and no change on `archived-projects/` or a directory under it they cannot list, with `error: cannot list <dir>: <reason>`; the script skips such a directory under it with its sessions, losing their records or importing them twice, and stops on `archived-projects/` itself with the bare system error
  - `--repair` leaves a session and its records as they are with a problem when a session file it cannot read may hold it, as `--opencode` does, where the script places a readable file of the session and drops those of its records whose name no file of the tree has
  - with `--fix-mtime`, `--repair` keeps the access time a file had before the first read of the run, where the script sets the current one, which its own read has already moved
  - it keeps an index renamed before as `archived-sessions.json.migrated-<UTC time>` in the same second and renames the new one with `-2`, `-3` and so on after that name, where the script replaces the earlier file
  - the default mode, like the other modes that place sessions, stops with exit code 2 before any write when the PI WEB config it takes the agent directory from is unreadable or not JSON, as PI WEB does at start, where the script skips such a config
  - it names the file of an old index record in `archived-projects/` after its `originalPath`, as PI WEB names a session it archives, where the script keeps the name of a renamed `archived-sessions/` file, under which `--reverse` and PI WEB do not find it
  - a file of `archived-sessions/` without an index record whose session has a record in `summary.json`, as a killed `--reverse` leaves it, takes the name of that `originalPath` and the day PI WEB looks for it in, where the script keeps the file name
    - the record keeps its `originalPath` and `archivedAt`, where the script takes them from the file
  - it refuses to run while the session daemon of the data dir runs, also with `--dry-run`
    - the daemon counts as running by the pid in its marker, so one in another pid namespace, such as a container with the same data dir, is not seen
  - past that check, `--opencode` imports the sessions the archive does not hold yet, but stops with `error: not implemented yet: opencode update` and exit code 2, also with `--dry-run`, at the first session whose earlier import would have to be updated; the first of these checks that fits decides a session: a session that an unreadable archive file may hold, or whose file is unreadable when checked, stays as it is with a problem and the run goes on; an `archived-sessions.json` that is unreadable or of another shape counts as an index without records, as in the script, so a file of `archived-sessions/` is found only under the name of its session; otherwise, a session with several files in `archived-projects/` stays as it is with a problem and the run goes on; otherwise, a session with exactly one file there stops the run; otherwise, a session whose place is taken by another session's file stays as it is with a problem and the run goes on; otherwise, a session with a restored file counts as present and the run goes on, even with a file in `archived-sessions/`; otherwise, a session with a file in `archived-sessions/` stops the run; otherwise, the session is imported as new, or skipped when it has no messages; the sessions before the stop stay imported
- `001-composer-send-binding` – backport of upstream `77c4f529` and `5275ca4d`: chat composer send bindings in Settings → Keyboard replace the Enter-key preference, app shortcuts accept single keys and sequences, and the keyboard send action while the agent is running is configurable; the send buttons keep working as before
  - `shortcuts.composer.send.desktop` – one key combination, `mod` means Ctrl/⌘, `null` disables keyboard sending; unset falls back to the browser-local Enter preference, Enter by default
  - `shortcuts.composer.send.mobile` – the same for touch or narrow screens (coarse pointer or viewport up to 760px); unset falls back to the browser-local Enter preference, Shift+Enter by default
  - `defaultStreamingBehavior` – `steer` (default) | `followUp`; during compaction keyboard sending always queues as `followUp`

```json
{
  "shortcuts": {
    "composer.send.desktop": "mod+enter"
  },
  "defaultStreamingBehavior": "steer"
}
```

- `002-chat-card-disclosure` – configurable disclosure (`none`/`live`/`last`/`all`) for thinking, skill, and tool-result/details/diff/arguments/written-content transcript cards, plus the eighth `eventsGroup` subkey for the summarizing events group card; remove the duplicate red error block while keeping error text in forced-open `Result`, and show failed live `edit` previews there until the final result replaces them
  - `ui.disclosure.thinking` – `none` (default) | `live` | `last` | `all`
  - `ui.disclosure.skillInvocation` – `none` (default) | `live` | `last` | `all`
  - `ui.disclosure.toolResult` – `none` (default) | `live` | `last` | `all`; `live`/`last` target the last call or standalone result that renders this card
  - `ui.disclosure.toolDetails` – `none` (default) | `live` | `last` | `all`; `live`/`last` target the last call that renders this card
  - `ui.disclosure.toolDiff` – `none` | `live` | `last` | `all` (default); `live`/`last` target the last call that renders this card
  - `ui.disclosure.toolArgs` – `none` (default) | `live` | `last` | `all`; `live`/`last` target the last call that renders this card
  - `ui.disclosure.toolContent` – `none` | `live` | `last` | `all` (default); `live`/`last` target the last call that renders this card
  - `ui.disclosure.eventsGroup` – `live` (default) | `last` | `all` (`none` is not accepted)

```json
{
  "ui": {
    "disclosure": {
      "thinking": "all",
      "skillInvocation": "none",
      "toolResult": "last",
      "toolDetails": "none",
      "toolDiff": "all",
      "toolArgs": "none",
      "toolContent": "all",
      "eventsGroup": "last"
    }
  }
}
```

- `003-agent-session-title` – disable PI WEB's extra model request for automatic session naming and forward pi.dev extension-driven title changes live to the browser
- `004-panel-collapse-persistence` – persist navigation/workspace panel collapsed state, navigation section (`machines`/`projects`/`sessions`) collapsed state, and the archived sessions section's expanded state across tab reloads
- `005-function-key-shortcuts` – let lone function keys (`F1`-`F24`) start app shortcuts inside editable fields, where other unmodified and Shift-only shortcuts stay inactive; skip the two Docker dev-mode tests in `src/server/dockerControlAssets.test.ts` that refuse to run as root, because the graves builder runs the test suite as root; keep the on-screen keyboard from popping up by itself on phones and tablets when the chat or a session opens: where the VirtualKeyboard API exists the prompt editor gets `virtualkeyboardpolicy="manual"` and shows the keyboard only on a touch or pen tap inside it, while on `(pointer: coarse), (max-width: 760px)` screens without that API the chat no longer focuses the prompt programmatically
- `006-spawn-thinking-level` – add a `thinkingLevel` enum parameter to `spawn_subsession`/`spawn_session`, plus a `provider/model-id:level` suffix on their `model` parameter (the suffix wins over `thinkingLevel` when both are set); omitting both inherits the spawning session's level, while an explicit `model` without a level lets pi apply its own default for that model; an unsupported level is clamped to the nearest one the target model supports with a note in the result, and the actual level the child runs with is always reported back; `spawnSessions: false` now turns off only `spawn_session`, while the tracked-subsession tools keep working independently under `subsessions`
- `007-tool-input-cards` – show tool input in tool cards while the model writes it and after the call
  - highlighted JSON `Arguments` cards for tools except `edit`/`write`/`bash`/`read`, and `Written content` cards for `write` with path-based highlighting and line numbers
  - a live `edit` card without a preview, preview error or applied diff shows an `Edit input` diff body: an `@@ edit N @@` header per edit, `-` old and `+` new lines, replaced in place by the later diff
  - expanded Details/Result/diff/Arguments/Written content and standalone result cards are capped at half the window height with scrolling
  - all five scrollable card areas stay pinned during streaming; live Arguments, Written content and `Edit input` show every line, and Arguments and Written content restore the 180-line limit once the call ends
  - live text is highlighted up to 64 KB without caching snapshots, and completed cards, including standalone results, open at the bottom
  - the feed keeps scrolling unless the user intentionally scrolls up; it ignores gestures inside nested scroll areas and follows content growth with ResizeObserver
- `008-ask-user-markdown` – render question text, question details, and custom ask_user answers as Markdown in forms and transcript records; double-clicking inline code (single backticks, not code blocks) in ask_user cards and in chat Markdown selects its whole text, ready to copy, without copying it automatically; text typed into the Custom answer survives choosing another option (or unchecking Custom) and comes back when Custom is selected again, kept in the ask draft but never submitted and shown, marked as not selected, in the record of a superseded ask; ask drafts in localStorage expire 7 days after their last change and are swept on client start
- `009-chat-scroll-buttons` – add buttons to scroll the chat transcript to the beginning or latest message; remove the workspaces section from the navigation panel: selecting a project always opens its default (main) workspace, and the workspace trust toggle and details move to the project ⋯ menu
- `010-events-group-limit` – add `ui.eventsGroupLimit` (0…10000, default 111) and split event groups into deterministic parts; zero disables splitting
- `011-running-work-snapshot` – restore tool progress, pending tool finals, and running or deferred user `!`/`!!` commands when joining a session; capture a browser-safe history tail together with the stream watermark, replay events arriving during every refresh, and keep each shell command's last 1,000,000 characters until its result is recorded without duplicating identical commands
- `012-card-wrap-toggle` – add a `wrap` button to every content section of tool cards: at the right of the section header in `Details` and `Result`, shown while the section is open, and left of the copy button in the toolbar of `Arguments`, `Written content` and the preview/applied diff; `Details` and `Result` now start unwrapped with horizontal scrolling (`Details` used to wrap), each button independently switches its section to wrapping long lines anywhere and back without toggling the section, wrapped `Written content` lines keep the line number on the first visual line only, each button keeps a bottom-pinned area at the bottom and otherwise keeps the first visible line in place, moving a partly hidden first line with at least half a text line visible to the top of the area, resets when the card switches to another call, and is not persisted; the half-window height caps stay the same; `Details` and `Result` also get a `copy` button right of their `wrap` button, shown while the section is open, which copies the shown text without the `File`/`Command`/`Input` label and does not toggle the section, shows `copied` for 1.2 s after a successful copy, and its `copied` state resets when the card switches to another call; fenced code blocks in chat Markdown get a `⎆` wrap button left of their copy button, styled like it and highlighted while pressed, plus a half-window height cap with vertical scrolling, except inside standalone tool results that already scroll as a whole; each block starts unwrapped, opens at the top in a finished message and follows the stream at the bottom when it appears at the end of a streaming message, including such a block of a message opened mid-stream if it is still at its top and was not toggled when the next fragment arrives, keeps its own wrap state, bottom pin and scroll position by its order during streaming, keeps the first visible line in place on toggle like the card buttons, resets when the text is replaced rather than extended, and is not persisted; the line anchor helpers move to `src/client/src/formatting/wrapAnchor.ts` and also find the text inside `<code>`
- `013-card-metadata` – put a right-aligned header with a tooltip on every piece on every chat card: `<tokens> · <durations> · <date> · <model:level>` on messages and `<tokens> · <duration> · <date>` on events groups, tool cards, `ask_user` cards and extension dialogs, every part optional; tokens as `↑input ↓output ⤴cache write ⤵cache read ∴reasoning Σtotal` (`1.23k`, `63.49k`; `∴∅` when the provider reports no reasoning breakdown) for finished answers, summaries and tool results with their own usage, summed in events group headers and, for the whole session file, in the status bar instead of the lone `↑`/`↓`; the time spent on finished work as `45s`, `1m5s` or `1h2m3s`, with the answer generation time and, on the final answer of a turn with more than one answer or any tools, `Σ` with the whole turn since the user message; a local `2026-10-22 14:05:31` date instead of the browser-locale one, with the zone in its tooltip; the model keeps only the part after its last `/`; history passes the session entry time as the answer end and gives summaries their time and usage; a model answer made only of tool calls shows its header above its first tool card, and live answers keep their metadata on their pending tool cards as history does; live tool, shell and streaming events carry server times that the join snapshot keeps; closed extension dialogs keep their close time; running work shows only its start, and a reloaded tool call shows its duration only when it was the only call of its answer, otherwise only its end; the client history cache key moves to v3 so pages cached by an older build are not reused
- `014-session-archive-tree` – store archived sessions in `<data dir>/archived-projects/` instead of `archived-sessions.json` and `archived-sessions/`: one directory per project named after its cwd like pi session directories without the leading `--` (`/workspace/demo` → `workspace-demo--`), `YYYY/MM/DD` day directories by the UTC creation time taken from the UUIDv7 session id with the session files under their original names, and a `YYYY/MM/summary.json` per project month with `sessionId`, `cwd`, `archivedAt`, `originalPath`, `messageCount` and optional `name` and `parentSessionPath`; archive and restore place the session file with a hard link, or across filesystems with an exclusive copy keeping the file times, then write the summaries keeping the previous ones as hard links and only then remove the old file, so a failure on any step, including a copied file that changed meanwhile, leaves every session of the operation where it was without needing free space on filesystems with hard links, and an undo that fails too is reported with a request to run `--repair` of the conversion script, leaving only records with their files and copies next to their originals; they never overwrite a file and restore exactly to `originalPath`; checking whether a session with a UUIDv7 id is archived reads no summaries, and summaries stay cached until their inode, size or mtime change; sessions of `/` are not archived, `/` cannot be added as a project, and a `/` project found in `projects.json` at daemon start is removed with a warning notice; the session `⋯` menu of saved and archived sessions starts with `Rename`, which appends a pi `session_info` entry to the session file (an empty name clears the name) and for an archived session also updates its summary; unnamed sessions are labeled with their local creation time like `2026-10-22 14:05:31` in the session list and the header instead of the first message or a short id; the old archive is neither read nor migrated automatically, see below
- `015-tool-input-stream` – stream tool-call arguments while the model writes them, rendered once per animation frame in a pending card
  - a call publishes a full `set` when it starts and ends, and one `tool.input` event per provider chunk in between that changes the parsed arguments
  - an answer keeps one `streamId` from `assistant.start` to `message.end`, so text after a call stays below its card and the finished answer replaces its live lines without duplicates
  - join snapshots carry the answer as its published events built it, with input revisions, and a missed revision fetches one snapshot
  - status is no longer published on content deltas, and event activity only when its phase, label or detail changes, with `preparing tool input` for a call being written
- `016-notice-cards` – show session entries that extensions append with `pi.appendEntry(customType, data)` and a valid `data.notice` as separate chat cards, from history and live
  - `data.notice` is an object with a non-empty string `text`, an optional `level` of `info`, `warning` or `error`, else `info`, and optional `details`, used only as a non-empty string
  - the card shows the `customType`, the level, the text as plain text and the entry time; `details` are a collapsed monospace section with the half-window height cap
  - the server cuts `text` at 8 KiB and `details` at 64 KiB of UTF-8 at a code point boundary, and the card notes the cut
  - a notice appended while an answer streams goes before that answer, where the session file stores it, also when a client joins mid-answer; the activity line shows no `entry appended` for notices
  - other `custom` entries stay hidden; subsession tools and completion notices ignore notices; the client history cache key moves to v4
  - `messageCount` of the status and of the session list does not count notices, while the notice lines are part of the history pages, so `Showing messages N–M of T` and the conversation scale count them
- `017-session-rebind` – keep `/fork`, `/clone` and the `/tree` fork working after `/reload` in the same session
  - the session switch handler takes the notification generation from where `/reload` stores it, not from a stale copy
  - the runtime moves to the new session before any step that can fail: events, the new id, the old id dropped
  - a notification handover that fails to begin or to commit logs a warning, the fork goes on, and the new session keeps a notification inbox
  - other failures still fail the fork and close the runtime: a fork with a file reopens from it with extensions bound, a fork without a file is dropped, the original id reopens its own file and is left idle
  - opening the original id during a switch (a request, a subsession tool or a completion notice) waits for it up to 15 seconds; parallel opens of one session file share one environment, so the fork keeps its notifications
  - a failed `/tree` fork reports the error to the original id

## Session archive conversion

`pi-web-convert-session-archive-<version>.py`, a separate asset of the same release, converts the session archive of a data directory between the old and the new layout and imports opencode sessions into the new one. Stop PI WEB before running it: the script does not check whether the session daemon is running.

- `python3 pi-web-convert-session-archive-1_202609_0-p012.py [--data-dir DIR] [--dry-run]` – moves `archived-sessions.json` with `archived-sessions/` into `archived-projects/`; after every record and file is converted without problems the index is renamed to `archived-sessions.json.migrated-<UTC time>`, otherwise the records that were not converted stay in it for the next run; session files without an index record are added from their header
- `--name-unnamed [--pi PATH] [--model PROVIDER/MODEL] [--name-limit N] [--name-timeout SECONDS]` – in the same run names unnamed sessions from their first user message with `pi -p --no-session --no-tools --no-extensions --no-skills --no-context-files` and the prompts of the pi-web title generator removed by `003-agent-session-title`, then appends the name to the session file as pi does, through a hidden copy that replaces the file, with the time of the latest entry of the file and keeping its access and modification times, so the session keeps its place in the list; a failed or empty answer leaves the session unnamed, and so does a read-only session file, with a warning
- `--reverse` – moves `archived-projects/` back into `archived-sessions/` and merges the records into `archived-sessions.json` without replacing records already there
- `--repair [--fix-mtime]` – puts the session files of `archived-projects/` and their records where the project directory they lie in says, not where their cwd says: the cwd of a project directory is the one among the cwds of the records of its summaries, of the headers of its session files and of the PI WEB projects in `projects.json` whose directory name it has, and a directory that fits no cwd or several is reported as a problem and its files are left as is; before the first change it indexes every session file at any depth of a project directory, except hidden `.copying` and `.moving` files, and every record of every summary by session id, so a record is found in any project and is removed as the record of a missing file only when the file is nowhere in the tree, not even as a file that cannot be read, while a session with several files is reported as a problem and left as is unless they are identical copies in one project with a known creation time, as an interrupted move leaves them, of which the one in its day directory stays and the others go; every file goes into the `YYYY/MM/DD` day directory of its creation time from its UUIDv7 id, else the time prefix of its file name, as the files of opencode sessions have it, else its header, inside its own project directory unless another file already takes its place there, which is reported as a problem and leaves the file and its record as they are, and its record goes into the summary of that month with the cwd of the project, taking `archivedAt`, the name and the message count from the record wherever it was, or for a file without a record from its mtime and contents; a header with another cwd is rewritten through a hidden copy that replaces the file and keeps its times, while absolute paths in the messages stay; a record that gets another cwd and a file without a record get as `originalPath` the file name in the pi session directory of the project: the directory the other records of the project name most often, else the one computed as pi does (see below); the `parentSession` of an archived file and the `parentSessionPath` of its record follow a parent whose `originalPath` changes, and a parent that is neither a file nor the `originalPath` of a record is looked up by file name among the `originalPath` values of the records and in the known session directories of pi, staying as it was with a warning when it is not found, while session files of pi itself are never searched or changed; `--fix-mtime` also sets the mtime of every session file `--repair` has placed that is later than the time of its latest entry to that time, as for files PI WEB archived by copying and files of earlier opencode imports, and without it no mtime changes; it also takes the name from the last `session_info` of the file when it has one, removes an archived file with its record when its `originalPath` holds the same contents, as an interrupted archive or restore leaves it, warns about an archived file and its original when one is a strict prefix of the other and keeps both, and warns when an `originalPath` exists with other contents; it also cleans up after an interrupted operation: puts a summary back from its hidden backup when the summary is missing, removes the other backups, summary temp files and unfinished `.copying` copies in the archive, in `archived-sessions/` and next to recorded original paths, removes a `*.moving` file identical to the archived session file or the original it belongs to, which is looked for next to the recorded original paths and in the session directory of the project computed as pi does (`PI_WEB_AGENT_SESSION_DIR`, `PI_CODING_AGENT_SESSION_DIR`, `sessionDir` in the project and agent `settings.json`, else `sessions/--<project>--` in the agent directory from `PI_WEB_AGENT_DIR`, `PI_CODING_AGENT_DIR`, `agent.dir` of the PI WEB config or `~/.pi/agent`), and reports the other `*.moving` files, where one whose original is not found stays in place with a warning; run it with PI WEB stopped after PI WEB was killed while archiving, restoring or renaming or reported a failed undo, and after moving archived files or month directories between projects
- `--opencode DB [--name-unnamed …]` – imports the sessions of an opencode SQLite database into `archived-projects/` or updates the ones imported before; run it with opencode quit: the database is opened read-only as immutable and left as is, and one whose `-wal` file is not empty is refused; every session with messages, archived in opencode or not, becomes an archived pi session file `<creation time>_<opencode session id>.jsonl` keeping the opencode id, with the opencode session directory as cwd (a child session in another directory gets that of its root session) and `archivedAt` from the opencode archive time or else its last update; a child session started by the opencode `task` tool becomes a separate session with its parent in `parentSession` and `parentSessionPath` and goes into the project of its parent even when it ran in another directory; user and assistant text, reasoning, images, model changes, token usage, cost and errors are kept, token usage sums all steps of an opencode message with reasoning counted in the output, other attachments become a note with their type and, when embedded, size, and every opencode compaction with a summary becomes a pi `compaction` entry with the model change, reasoning and error of the summarizing message while all the messages stay in the file; tool calls with a pi counterpart become the built-in pi tools for the cards of PI WEB – `edit` with `path` and `edits`, `write`, `read` with the offset counted from 1 as pi counts it whatever opencode version wrote it, `bash` with the timeout in seconds, `grep` with `include` as `glob`, `glob` as `find` and `list` as `ls` – keeping the other arguments under their opencode names, while other tools keep their names and arguments; the result of `edit` gets the `details` of pi with the display diff, the unified patch and the first changed line, built from the file texts with the diff algorithm of pi – except for an edit of more than 2000 changed lines, where the common head and tail stay and the rest becomes one removed and one added block – or from the hunks of the opencode diff when opencode kept no texts, a `write` result gets them only when opencode kept both texts, and an `apply_patch` on several files becomes one call per file with its part of the patch, its own result with the lines of the output about that file and its details; the rest of opencode – the session row without its share link, the project, the todo list, the agent and model switches, the message and part rows with the tool input, metadata, titles and times, steps, snapshots, patches and parts of unknown types – goes into pi `custom` entries `opencode-import.session`, `opencode-import.event`, `opencode-import.message` and `opencode-import.part` right after the entries they belong to, which pi keeps out of the model context and PI WEB out of the chat, so the opencode messages and parts can be rebuilt from the file without loss, except the share secret and link and the `set-cookie` headers of API errors, which are not kept; the file gets the time of its latest entry as its mtime, so imported sessions keep their place in the list; a real opencode title becomes the session name, while a session with the default `New session - <time>` or `Child session - <time>` title stays unnamed unless `--name-unnamed` names it; sessions without messages are skipped; a session imported before is found by its id anywhere in `archived-projects/`, also where `--repair` moved it, and in `archived-sessions/`, and is rewritten in place only when its contents change, keeping its path, the cwd and `parentSession` of its header, the `archivedAt` and `originalPath` of its record and every later `session_info` with its id and time at the end, while its summary or `archived-sessions.json` record gets the new message count and name, and `--name-unnamed` names it when it is unnamed, except in `archived-sessions/`; a file found without a summary record outside its own day directory is updated in place as well and stays without one, with a warning to run `--repair`, while one in its day directory gets its record; a file with entries the import does not write, as a session continued in pi and archived again, is left as is with a warning and counted as present; a session whose file lies at the original path of its summary record, as after a restore, or in its pi session directory is counted as present too and is never named; a child of a session that is skipped or not imported because of a problem gets no parent; at the end every session directory that is not a PI WEB project gets a warning with its number of sessions, since PI WEB shows archived sessions only under their project

`--data-dir` defaults to `PI_WEB_DATA_DIR` or `~/.pi-web`. Every run can be repeated, and an interrupted run, including one cut by a power loss, is first repeated as is: a run stopped by an error or Ctrl+C keeps the records of the files it has already moved, and `--repair` after it picks up a file moved right before the stop. `--dry-run` only reports; the exit code is 1 when a problem left a file or record unconverted or unrepaired or a session with messages not imported, while warnings keep both files and leave it 0. Every 5 seconds or so, between sessions, records and opencode messages, a run prints `processed N/TOTAL` with the counters so far, without the total in `--repair`, and `--name-unnamed` prints `naming <file>…` before every pi call.

The tests of the script in `tests/test_convert_session_archive.py` run in `scripts/build.sh` before `npm ci` and a failing test fails the build; run them by hand from the repository root with `python3 -B -m unittest discover -s sources/pi-web/tests -p 'test_*.py' -v`.

The golden test in `tests/archive-golden/` checks `pi-web-archive` of the copy `archive-cli/` against the script. `run.py` runs a command on every case of `cases/` and compares its exit code, final counters and file tree with `expected.json`, captured from the script; JSON numbers count by their exact value. `deviations/` lists the agreed differences, each with a `summary`.

A case may give `databases`, a path mapped to the SQL the runner builds an opencode SQLite file from before the call, and proves that the call left that file and its journals unchanged. A case may also give `history`, the steps of the script and the file actions the runner plays before the compared call.

A case may give `interrupt`, a path the compared call makes, such as `fake-pi.stdin` of the fake pi: once it is not empty and has not grown for a poll, the runner sends SIGINT to the process group of the call, as Ctrl+C of a terminal does, also when the runner itself ignores SIGINT; a call that has ended by then is an error of the case. The counters of such a call are not compared, since the script stops with a trace instead of its report.

`scripts/build.sh` runs `selftest.py` before `npm ci`, and `scripts/archive-cli-check.sh` runs the golden test on the built command. A new case goes into the `CASES` of a step module, from which `cases.py` writes its `case.json`, and `python3 -B sources/pi-web/tests/archive-golden/run.py --capture -- python3 "${PWD}/sources/pi-web/scripts/convert-session-archive.py"` captures the missing `expected.json`.

`fixtures.py <dir>` writes the results of the script functions the command ports as JSONL fixtures and the opencode `schema.sql` for its vitest tests, kept in `archive-cli/src/server/sessionArchiveCli/fixtures/`.

The cases, the fixture writers and the deviations are split by step so that parallel steps touch different files: `steps/s<step>_<name>.py` holds the `CASES` and `FIXTURES` of a step, and `deviations/<step>-<name>.json` its agreed deviations, such as `s01_scaffold.py` and `01-scaffold.json`. `cases.py`, `fixtures.py` and `run.py` read all of them in the order of names, and a repeated case, fixture file or deviation is an error.

### The copy `archive-cli/`

`archive-cli/` is upstream `v1.202609.0` without `.git` with the patches `001`–`017` of this recipe and the former patch `917-session-archive-cli` applied, and the code of `pi-web-archive` in `src/server/sessionArchiveCli/` with its vitest tests and fixtures. The steps of the port change any of its files directly, and `scripts/build.sh` builds pi-web without the command until then.

The last step of the port makes the patch `917-session-archive-cli` of the copy with one `diff -ruN` against upstream with the patches, removes the copy and returns the command to `scripts/build.sh`.

`scripts/archive-cli-check.sh <dir>` checks a copy of `archive-cli/` and refuses with code 2 when the copy lies inside a git work tree, so that `node_modules` and `dist` never land in a repository. It runs `npm ci --include=dev`, `npm run verify` without the git config of the user, `npm run build`, `selftest.py` and the golden test on the built command, and stops at the first error with its code.

Before `npm ci` it drops the exported `PI_*` and `PI_WEB_*` variables whose names bash accepts, which are the ones a PI WEB session creates: the session gives them to the agents it runs, and the tests of pi-web read them.

The file linters of MegaLinter and `check-dir.sh` skip the copy through `FILTER_REGEX_EXCLUDE` and `.lintignore`. The MegaLinter linters that scan the whole project skip it only where they found something in it and their configs can exclude a directory; one that cannot stays red. `tsc`, `eslint` and `knip` of pi-web check the copy only when `scripts/archive-cli-check.sh` runs, which CI does not do.

## Export to LibreChat: `pi2lc`

`pi2lc-<version>.tgz`, a separate asset of the same release, is the `@raven428/pi2lc` command-line tool that converts pi sessions into the LibreChat import format, imports them into LibreChat and optionally shares them. It needs Node.js >=22.19.0 and depends neither on pi nor on PI WEB at run time.

Installation: `npm i -g <asset .tgz URL>`. For example:

```bash
npm i -g 'https://github.com/megalomania428/update-graves/releases/download/pi-web-v1.202609.0p012/pi2lc-0.1.0.tgz'
```

Commands:

- `pi2lc convert <session>... [-o <path>]` – writes `<name>.librechat.json` into the current directory for every session; `-o` names the file for one session or the directory for several, `-o -` prints one to stdout.
- `pi2lc import <file.json>... [--share]` – imports every converted file as a new LibreChat conversation and prints its link; `--share` also links the whole conversation tree and warns if the link needs a login.
- `pi2lc --version` and `pi2lc --help` print the version, which every converted file also keeps in its `pi_session` block.

A session is a `.jsonl` path, a session UUID or its unique prefix. `pi2lc` takes the id from the header, the first non-empty line of the file, and not from the file name; a file without a valid header there is skipped, even where pi finds a header after a broken line. Like in pi, a `.jsonl` file with a leading dot and a link to a `.jsonl` file are used, and a broken link is skipped.

The id is looked up first in the session directory of the current directory – `PI_CODING_AGENT_SESSION_DIR`, else `sessionDir` of the project or agent `settings.json`, else `sessions/--<path>--` of `PI_CODING_AGENT_DIR` or `~/.pi/agent`. A leading `~/` in these paths and in `PI_WEB_DATA_DIR` means the home directory, and `~\` does too only on Windows, as in pi.

Only if nothing matches there, it searches every `sessions/*/` directory and `archived-projects/` of `PI_WEB_DATA_DIR` or `~/.pi-web`; with an override it searches that directory together with the archive and no other `sessions/*/`. A full id wins over a prefix, and an ambiguous prefix fails with the matching files of that step.

In `--<path>--` the current directory is written as pi does it: its leading `/` is dropped and every `/`, `\` and `:` becomes `-`. A match in the current directory wins silently over the same id elsewhere.

`import` takes the address, which starts with `http://` or `https://`, and the account only from `LIBRECHAT_URL`, `LIBRECHAT_EMAIL` and `LIBRECHAT_PASSWORD`. It logs in at the start and again after an HTTP 401 of a request, keeps the token only in memory and does not support accounts with two-factor authentication.

No request with the password, the token or the file follows a redirect, so they go only to `LIBRECHAT_URL`: an HTTP 3xx fails with its `Location`, and `LIBRECHAT_URL` must be that final address. A repeated import creates a new conversation and a new link, and `pi2lc` neither revokes links nor deletes conversations.

LibreChat answers an import without the conversation id, so `import` adds a one-off `pi2lc-<random>` tag to `options.tags` of the uploaded copy, finds the conversation by it, compares its message count with the file and puts the original tags of the file back. A wrong count fails the file without a share link.

If `import` fails after the server accepted or may have accepted the upload, for example when the connection breaks while the file is sent or the reply is read, a conversation may exist and a repeated import makes a duplicate. Until the conversation is found the error names the `pi2lc-<random>` tag, and with no conversation or several carrying it says so.

A reply that is not the expected JSON, such as a login page with HTTP 200, is no success: the search for the conversation fails with the tag named, the removal of the tag has an unknown outcome, and the message count cannot be read.

Afterwards the error gives the conversation link and names the tag if it stayed on the conversation: after an HTTP error of the removal request, or after any failure of a repeated login following its HTTP 401, even a network one. Only if the connection broke during the removal request itself or its answer, the error and the warning say the conversation may still carry the tag.

A file over the import limit of the server, `CONVERSATION_IMPORT_MAX_FILE_SIZE_BYTES` or 250 MiB by default, fails with that hint, even if the connection breaks while the HTTP 413 reply is read.

LibreChat also allows 50 imports per user and 100 per address in 15 minutes by default and answers HTTP 429 to the rest. A tag that cannot be removed, for example without the `BOOKMARKS` permission, and a link that is not public, described below, are only warnings.

After `--share`, `import` requests the link without a login and follows no redirects. With `ALLOW_SHARED_LINKS_PUBLIC` off, `GET /api/share/<shareId>` answers HTTP 401 or 403, and a redirect, for example by a proxy, means the same: the link needs a login.

Any other failed answer, a network error and an HTTP 200 that is not the JSON of the shared conversation, such as a login page of a proxy, give a warning that the check could not tell.

Every file of `pi2lc` has tool call cards, so in LibreChat 0.8.5 the page `/share/<shareId>` sends visitors without a LibreChat session to the login page even with `ALLOW_SHARED_LINKS_PUBLIC` on: a card requests `/api/mcp/servers`, which needs a login, and its HTTP 401 triggers the redirect. No server setting changes this.

When the link is public, `import` also requests `/api/mcp/servers` without a login, because the `pi_session` card of every file makes the page request it. HTTP 401 gives a warning with the redirect and the public JSON address `/api/share/<shareId>`, a redirect gives the login warning with its `Location`, and HTTP 404 or an HTTP 200 with a JSON object give none.

Any other answer to that request, a network error and an HTTP 200 without JSON give a warning that the check failed. Visitors with a LibreChat session see the page.

### Conversion tree

- The whole session tree is kept: entries of an assistant turn, tool results included, join into one message until an entry with several children, whose children start sibling messages.
- A user message is always a message of its own, and messages keep the times of their first entries, so LibreChat shows the latest sibling, which is the active pi branch unless an older branch was continued later.
- The first message holds the session header and the `pi2lc` version in a `pi_session` block, followed by the entries before the first user message.
- LibreChat keeps a message in one MongoDB document of at most 16 MiB, so a turn that would pass 8 MiB continues in the next assistant message, and a message over 15 MiB fails the conversion.
  - The size is the BSON size of the message: a string counts its UTF-8 bytes, and the escapes of JSON add nothing.
- A line that is not valid JSON, a repeated id or a `parentId` cycle fails the conversion with the file and its lines, while pi itself skips lines it cannot parse.
- The title is the name of the last `session_info`, else the local creation time like `2026-10-22 14:05:31`; secrets are not masked.

### Message content

- `thinking` becomes a `think` part, `text` a text part, and a tool call with its result one tool card with the full arguments and output.
  - LibreChat draws flat arguments as chips and collapses line breaks, tabs, repeated and edge spaces in them, so with such a value the card shows all arguments as indented JSON.
- A result in another message than its call repeats the arguments of the call, and a call with its result below it says that the result is in a later message.
  - A result with no call on its branch takes the call of its id only if the session has exactly one. Else it shows no arguments and says under `----- pi -----` that the call is not on this branch, or not in the session.
- `isError`, `details` and `usage` of a tool result follow its output under `----- pi -----`, and a failed call is shown as failed.
- An output LibreChat would change – one with leading spaces, starting like its error mark or JSON it would reformat – starts with a `----- pi ----- shown as is` line and stays plain text.
- Images of messages and tool results become `image_file` parts with data URIs right after their source.
- Every assistant answer is followed by a line of its model, stop reason, tokens and cost, and then by an error part with its `errorMessage`, if any.
- Tool names that LibreChat draws with its own components get a `pi-` prefix.

### Other entries

- `compaction`, `branch_summary` and summary messages become summary parts with the rest of their fields in a JSON block.
- `custom_message` and custom messages are shown whatever their `display` flag, and `bashExecution` becomes a `bash_execution` tool card.
- `model_change`, `thinking_level_change`, `session_info`, `label`, `custom` and unknown entries become collapsed JSON blocks named `pi_<type>`, and a `/tree` label also heads the labeled message.
- A `pi_entries` block ends every message with entries and lists them with their ids, times and the fields shown nowhere else; a shown text keeps there the whitespace at its ends, which LibreChat trims.
  - A value that the rendering could not show, such as a number instead of a text, stays in its entry.

The tests in `pi2lc/test/` run in `scripts/build.sh` before the pi-web build, and a failing test fails the build; by hand, run `npm ci && npm test` in `sources/pi-web/pi2lc`.
