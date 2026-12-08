# `@raven428/pi-web`

<!-- markdownlint-disable MD013 -->
<!-- cspell:ignore setpriv reuid regid enum jmfederico patchset subkey subsession toolArgs toolContent subsessions cwds virtualkeyboardpolicy Σtotal unrepaired rebind selftest ENOENT filecmp fsync pathlib -->

Patched build of [pi-web](https://github.com/jmfederico/pi-web), distributed as the `@raven428/pi-web` npm tarball in [GitHub Releases](https://github.com/megalomania428/update-graves/releases). The upstream ref and the patch number live in `build.yaml`: `ref: v1.202609.0` with `patch: 15` and `patch_width: 3` sets the package version to `1.202609.0-p015`. Pull requests and manual builds use `1.202609.0-p015.dev.<run>.<attempt>` and the shared `v999` draft.

`pi2lc` has its own semver in `pi2lc/package.json`, starting at `0.1.0` and independent of the pi-web version: every change under `pi2lc/` raises it, and its release asset is `pi2lc-<version>.tgz`. Pull requests and manual builds use `<version>-dev.<run>.<attempt>`.

Installation: `npm i -g <asset .tgz URL>`. For example:

```bash
npm i -g 'https://github.com/megalomania428/update-graves/releases/download/pi-web-v1.202609.0p015/pi-web-1_202609_0-p015.tgz'
```

The package requires Node.js >=22.19.0 and is not a standalone executable. Native dependencies such as `node-pty` can require build tools on the installation machine.

## List of patches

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
- `015-tool-input-stream` – stream tool-call arguments into a pending card while the model writes them
  - a call publishes a full `set` when it starts and ends, and one `tool.input` event per provider chunk in between that changes the parsed arguments
  - an answer keeps one `streamId` from `assistant.start` to `message.end`, so text after a call stays below its card and the finished answer replaces its live lines without duplicates
  - join snapshots carry the answer as its published events built it, with input revisions, and a missed revision fetches one snapshot
  - status is no longer published on content deltas, and event activity only when its phase, label or detail changes, with `preparing tool input` for a call being written
  - streamed answer, thinking, shell and tool input events render the transcript `max(333 ms, 4 × the last render)` after the last transcript render ends, the first one after a pause on the next frame
    - a render counts for at most 1 s, so a blocked main thread stretches the interval to 4 s at most
  - any other transcript event renders the waiting streamed events at once before itself, and counts as a transcript render when it changes the transcript
  - streamed answer text that extends the previous text skips the Markdown render cache, so it no longer evicts the cached Markdown of finished messages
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
- `018-session-archive-cli` – the `pi-web-archive` command, which replaces the script `pi-web-convert-session-archive-<version>.py` of earlier releases, see [Session archive conversion](#session-archive-conversion): the `bin` entry, the code of the command in `src/server/sessionArchiveCli/` with its vitest tests and fixtures, the exports of existing modules it uses, `knip.json`, `@opencode-ai/sdk` as a dev dependency for its types and the hint of the session archive store to run `pi-web-archive --repair`; the command never removes a file as a copy of another path that is one directory entry with it, and it differs from the script as follows
  - it takes the flags of the script by their full names and numbers only as plain ASCII decimals, so abbreviations, `1_000`, `inf` or `٥` give exit code 2, and its error messages are its own
  - it reads times only in the form `2026-01-02T03:04:05.678Z` that pi, pi-web, opencode and the script write and takes other stamps as missing
  - it reads JSON by the rules of Node, so `NaN` or `Infinity` make a file unreadable, `1.0` counts as the integer `1` and `true` as no number, where the script takes `true` for `1` and `1.0` for no integer, and it writes numbers as Node does, such as `0` and `0.00005` where the script writes `0.0` and `5e-05`
    - an object keeps its keys that are integers, such as `"1"`, before the others, where the script keeps the order of writing
  - it writes a lone UTF-16 surrogate in a session name or a first message to `summary.json` and `archived-sessions.json` escaped as `\udXXX`, where the script stops with exit code 2
  - the first Ctrl+C prints a notice to stderr and lets the file operation in progress end or remove its temporary file, then the run writes its summaries, prints `interrupted` and the counters and dies by SIGINT
    - the script stops the same way, but prints a trace instead of the line and the counters
    - a second Ctrl+C stops it at once, as `kill -INT` does, and `--repair` picks up what is left
  - in tool calls and files of opencode it takes `0.0.0-…` versions of preview builds for ones whose `read` counts lines from 1, reads `data:` and `;base64` of a data URL in any case and sizes base64 data by its decoded bytes
  - an interrupted tool call of opencode with part of its output in `metadata.output` gives a result with that output, an empty line and the error, as pi does for an aborted `bash`, where the script gives only the error, and the result is marked as an error, while its `custom` entry keeps the error and the output opencode had, so the part can be rebuilt as it was
  - it splits an `apply_patch` of opencode on several files at the headers opencode reads: from the start of a line, with or without a space after the colon and with a path that is not empty after trimming; the script also takes indented ones and needs the space
  - it gives a reply of opencode that a content filter of the provider stopped, `finish: "content-filter"` without an error, the stop reason `error` and the error message `Provider finish_reason: content-filter`, as pi does, where the script gives the stop reason `stop`
  - it keeps a user text of opencode marked `ignored`, which opencode shows only to the user, out of the pi user message and only in its `opencode-import.message` entry, where the script makes it a user text
  - it keeps a `text/plain` or `application/x-directory` file, which opencode never gives the model, only in that entry too, where the script adds an attachment note
  - it gives an opencode reply with tool calls that ended in an error, abort or filter `toolUse` and keeps its error message, as pi drops it but not its results; the script writes `error`, `aborted` or, for a filter, `stop`
  - it makes an opencode summary with an error an ordinary reply, as opencode does not compact on it, where the script compacts whenever the summary has a text
  - it replaces a lone UTF-16 surrogate in a session name, which a repeated `--opencode` carries from the earlier session file, with the replacement character `U+FFFD` in the session file, `summary.json` and `archived-sessions.json` alike, where the script keeps the surrogate in the name and fails to write `summary.json`; it does the same with a name `--name-unnamed` appends
  - `--opencode` needs Node 22.19+, 23.10+ or 24+ and stops with exit code 2 on other versions, as Node 23.0–23.9 has no `node:sqlite` or cannot open the database immutable
  - on an integer outside ±(2^53 − 1) in the opencode database `--opencode` stops with exit code 2, where the script reads it; opencode keeps milliseconds there, which never reach such values
  - `--repair` and `--opencode` stop with code 2 and no change on `archived-projects/` or a directory under it they cannot list, with `error: cannot list <dir>: <reason>`; the script skips such a directory under it with its sessions, losing their records or importing them twice, and stops on `archived-projects/` itself with the bare system error
    - `--reverse` stops with exit code 2 and `error: cannot list <dir>: <reason>` when it cannot list `archived-projects/`, a project directory or a year directory, or cannot check (`stat`) an entry of one of them in that walk; `<dir>` is the directory it lists, not the entry, in place of the bare system error of the script
      - a session file it cannot read stops it with exit code 2 and `error: cannot read <file>: <reason>`
      - anything else it cannot read or check, such as a month or a day directory when it looks for the file of a record, the files in them, the indexes and the summaries, apart from the two cases above, stops it with exit code 2 and the bare system error `error: <system error>`, as in the script
  - `--repair` leaves a session and its records as they are with a problem when a session file it cannot read may hold it, as `--opencode` does, where the script places a readable file of the session and drops those of its records whose name no file of the tree has
  - with `--fix-mtime`, `--repair` keeps the access time a file had before the first read of the run, where the script sets the current one, which its own read has already moved
  - it keeps an index renamed before as `archived-sessions.json.migrated-<UTC time>` in the same second and renames the new one with `-2`, `-3` and so on after that name, where the script replaces the earlier file
  - the default mode, like the other modes that place sessions, stops with exit code 2 before any write when the PI WEB config it takes the agent directory from is unreadable, not JSON or has a value PI WEB refuses at start, such as a wrong `port`, as PI WEB does, where the script skips such a config; `--reverse` does not read it
  - it names the file of an old index record in `archived-projects/` after its `originalPath`, as PI WEB names a session it archives, where the script keeps the name of a renamed `archived-sessions/` file, under which `--reverse` and PI WEB do not find it
  - a file of `archived-sessions/` without an index record whose session has a record in `summary.json`, as a killed `--reverse` leaves it, takes the name of that `originalPath` and the day PI WEB looks for it in, where the script keeps the file name
    - the record keeps its `originalPath` and `archivedAt`, where the script takes them from the file
  - it refuses to run while the session daemon of the data dir runs, also with `--dry-run`
    - the daemon counts as running by the pid in its marker, so one in another pid namespace, such as a container with the same data dir, is not seen
  - a repeated `--opencode` leaves a file of the import since p010 that pi continued by a user message without an answer as it is with a warning, where the script overwrites it and loses the message
    - such a message has an id outside the chain the import numbers its entries with; a file of the import before p010, whose ids are random, is told by the roles alone and overwritten, as by the script
    - a `message` entry counts as written by the import only with a role the import writes, `user`, `toolResult` or `assistant` with the `api` of opencode, so a `bashExecution` of `!cmd` or another role of pi leaves the file as it is too
  - a repeated `--opencode` rewrites once a file the script imported if the script wrote a number differently, such as the cost `0.0` as `0`, where the script counts it present; otherwise the file stays as it is
    - the file gets the time of its latest entry as its mtime, as on any update, also where a copy had another one, and keeps its access time
  - the default mode stops with exit code 2 and no change on an `archived-sessions/` it cannot list, with `error: cannot list <dir>: <reason>`, and keeps the index, where the script renames the index and exits with 0
  - `--repair` stops the same way on an `archived-sessions/` it cannot list while it looks there for unfinished `.copying` copies, after the cleanup of the month directories and before any move, where the script skips it
  - any error of a run gives `error: <message>`, the counters and exit code 2, where the script stops with a trace and exit code 1 on an error that is none of the system, of a value or of SQLite
  - the modes that place sessions stop with exit code 2 before any write on an agent directory PI WEB refuses: empty, relative, `~user`, with control characters or under an empty or relative `HOME`, after the surrounding spaces are dropped; the script takes it as it is; a data directory that is missing or empty ends every mode but `--opencode` with exit code 0 before that check, as in the script
  - `~//x` in the agent and session directory variables and in `sessionDir` is `<HOME>/x`, where the script gives `/x`
  - a `sessionDir` of a `settings.json` written as a `file:///x` URL is `/x`, a wrong one, such as `file://host/x` or one with `%2F`, gives the default, and the variables take such a value as a path; the script takes every URL as a path
  - a `sessionDir` of a project that is no string, such as `null`, a number or an object, overrides the one of the agent and gives the default of pi, where the script skips it
  - `--fix-mtime` sets the mtime of a file only when it is later than the latest entry by 1 µs or more, so a time the command set itself is not set again
  - a hidden `.copying` copy is removed only by the call that made it, and one that is already there stops the copy as an error and stays, where the script removes it; a copy gets its data, mode, times and `fsync` before it takes the place of the target
  - in a hunk of opencode cut at its end, the empty rest after the last line feed is no context line, where the script counts it as one
  - it writes values in its messages as JSON, with `None` for a missing one, where the script writes them as Python shows them, such as `'a'`
  - it sets times to the microsecond, as Node does, and reads them back for its registry of times, which compares them exactly, where the script sets nanoseconds
  - it never removes a file as a copy of another path when the two are one directory entry, where the script removes the file and leaves a dangling link; hard links stay two entries, one of which goes as before
    - two paths are one directory entry in any of these cases:
      - one path after `realpath`, as a symbolic link to the file or to a directory on its path makes it
      - one `dev` and `ino` without proof of two entries, as a bind mount of a file or another spelling of the name in a directory without case shows it
      - one name in two directories with the same `dev` and `ino`, as a bind mount of a directory shows it
    - hard links are proved two entries, one of which goes as before, only by all of these together:
      - a link count of at least 2
      - each name listed in its parent directory after `realpath`
      - different pairs of the `dev` and `ino` of the parent and the name
    - for a pair that is one entry it warns `<link> links to <target>, both are kept` with the path through a link first, or `<path> is <kept path> under another path, the file is kept`
      - a pair warns once a run, but a file without a record whose original links to it warns each time it is met
      - a pair kept once, also after a failed check, stays kept for the rest of the run, whichever of its paths comes first
    - when the check fails with an error of the file system other than a missing file, it removes nothing and reports the problem `cannot check whether <path> is <kept path> under another path: <error>, both are kept`, so the exit code is 1
    - a move to the day, a session with several copies and a `.moving` leftover stay as they are with their records, and `--repair` leaves a file without a record that is one entry with its original
    - `--repair` does not remove a file with a record whose original is one entry with it and keeps its records, but places it as usual: it moves to its day, and the path through a bind mount no longer shows it
    - as the script does, `--repair` keeps an archived file with a record that its original links to without a warning, and one without a record with the warning `<original> links to <path>, both are kept`
  - where Node differs from Python:
    - `\d` of its patterns takes only ASCII digits, and `$` does not match before a final line feed, where the patterns of the script take any Unicode digit and match there
    - a path `//a` becomes `/a`, where the script keeps both slashes, and base and directory names keep the `.` parts and double slashes that `pathlib` of the script drops
    - under an empty `HOME` it does not expand `~` to `/` as the script does
    - numbers past 2^53, such as line numbers of a hunk of opencode, lose precision, where the script keeps them exact
    - the MIME type of a data URL loses a surrounding U+FEFF, which the script keeps
    - a BLOB of the opencode database, which opencode does not write, is read as bytes of Node, where the script gets `bytes` of Python
    - the reason of a system error in its messages is the text of Node, such as `ENOENT: no such file or directory`, where the script gives the one of Python
    - it compares files by their contents every time, where `filecmp` of the script reuses a result for files with the same size and mtime
    - it runs on Linux and macOS, as PI WEB does, without the Windows branches of the script
    - the copy of a file, a hidden `.copying` one, does not carry ACLs, extended attributes or `chflags` flags, which `copystat()` of the script carries
  - it does not follow the script on inputs that pi, PI WEB and opencode do not write: a path with bytes that are no UTF-8, which the script keeps as the surrogates `U+DC80`–`U+DCFF`; keys that become equal once a lone surrogate is replaced, which it merges; a lone surrogate in a session id, on which the script fails; an opencode database in UTF-16, which it does not read; an entry type that is no string; `messageCount: true`, which the script accepts and it refuses, and `messageCount: 1.0`, which the script refuses and it accepts; a line of a session file in UTF-16 or UTF-32, which the script decodes and it does not; an `originalPath` ending in `/.`, whose file name the script gives as the name before it and it as `.`

## Session archive conversion

`pi-web-archive`, a command of this package from `018-session-archive-cli`, converts the session archive of a data directory between the old and the new layout and imports opencode sessions into the new one. It replaces the script `pi-web-convert-session-archive-<version>.py` of earlier releases with the same flags; the differences, exit codes among them, are listed under the patch. Stop PI WEB before running it: the command refuses to run while the session daemon of the data directory runs.

- `pi-web-archive [--data-dir DIR] [--dry-run]` – moves `archived-sessions.json` with `archived-sessions/` into `archived-projects/`; after every record and file is converted without problems the index is renamed to `archived-sessions.json.migrated-<UTC time>`, otherwise the records that were not converted stay in it for the next run; session files without an index record are added from their header
- `--name-unnamed [--pi PATH] [--model PROVIDER/MODEL] [--name-limit N] [--name-timeout SECONDS]` – in the same run names unnamed sessions from their first user message with `pi -p --no-session --no-tools --no-extensions --no-skills --no-context-files` and the prompts of the pi-web title generator removed by `003-agent-session-title`, then appends the name to the session file as pi does, through a hidden copy that replaces the file, with the time of the latest entry of the file and keeping its access and modification times, so the session keeps its place in the list; a failed or empty answer leaves the session unnamed, and so does a read-only session file, with a warning
- `--reverse` – moves `archived-projects/` back into `archived-sessions/` and merges the records into `archived-sessions.json` without replacing records already there
- `--repair [--fix-mtime]` – puts the session files of `archived-projects/` and their records where the project directory they lie in says, not where their cwd says: the cwd of a project directory is the one among the cwds of the records of its summaries, of the headers of its session files and of the PI WEB projects in `projects.json` whose directory name it has, and a directory that fits no cwd or several is reported as a problem and its files are left as is; before the first change it indexes every session file at any depth of a project directory, except hidden `.copying` and `.moving` files, and every record of every summary by session id, so a record is found in any project and is removed as the record of a missing file only when the file is nowhere in the tree, not even as a file that cannot be read, while a session with several files is reported as a problem and left as is unless they are identical copies in one project with a known creation time, as an interrupted move leaves them, of which the one in its day directory stays and the others go; every file goes into the `YYYY/MM/DD` day directory of its creation time from its UUIDv7 id, else the time prefix of its file name, as the files of opencode sessions have it, else its header, inside its own project directory unless another file already takes its place there, which is reported as a problem and leaves the file and its record as they are, and its record goes into the summary of that month with the cwd of the project, taking `archivedAt`, the name and the message count from the record wherever it was, or for a file without a record from its mtime and contents; a header with another cwd is rewritten through a hidden copy that replaces the file and keeps its times, while absolute paths in the messages stay; a record that gets another cwd and a file without a record get as `originalPath` the file name in the pi session directory of the project: the directory the other records of the project name most often, else the one computed as pi does (see below); the `parentSession` of an archived file and the `parentSessionPath` of its record follow a parent whose `originalPath` changes, and a parent that is neither a file nor the `originalPath` of a record is looked up by file name among the `originalPath` values of the records and in the known session directories of pi, staying as it was with a warning when it is not found, while session files of pi itself are never searched or changed; `--fix-mtime` also sets the mtime of every session file `--repair` has placed that is later than the time of its latest entry by 1 µs or more to that time, as for files PI WEB archived by copying and files of earlier opencode imports, and without it no mtime changes; it also takes the name from the last `session_info` of the file when it has one, removes an archived file with its record when its `originalPath` holds the same contents, as an interrupted archive or restore leaves it, warns about an archived file and its original when one is a strict prefix of the other and keeps both, and warns when an `originalPath` exists with other contents; it also cleans up after an interrupted operation: puts a summary back from its hidden backup when the summary is missing, removes the other backups, summary temp files and unfinished `.copying` copies in the archive, in `archived-sessions/` and next to recorded original paths, removes a `*.moving` file identical to the archived session file or the original it belongs to, which is looked for next to the recorded original paths and in the session directory of the project computed as pi does (`PI_WEB_AGENT_SESSION_DIR`, `PI_CODING_AGENT_SESSION_DIR`, `sessionDir` in the project and agent `settings.json`, else `sessions/--<project>--` in the agent directory from `PI_WEB_AGENT_DIR`, `PI_CODING_AGENT_DIR`, `agent.dir` of the PI WEB config or `~/.pi/agent`), and reports the other `*.moving` files, where one whose original is not found stays in place with a warning; run it with PI WEB stopped after PI WEB was killed while archiving, restoring or renaming or reported a failed undo, and after moving archived files or month directories between projects
- `--opencode DB [--name-unnamed …]` – imports the sessions of an opencode SQLite database into `archived-projects/` or updates the ones imported before; run it with opencode quit: the database is opened read-only as immutable and left as is, and one whose `-wal` file is not empty is refused; every session with messages, archived in opencode or not, becomes an archived pi session file `<creation time>_<opencode session id>.jsonl` keeping the opencode id, with the opencode session directory as cwd (a child session in another directory gets that of its root session) and `archivedAt` from the opencode archive time or else its last update; a child session started by the opencode `task` tool becomes a separate session with its parent in `parentSession` and `parentSessionPath` and goes into the project of its parent even when it ran in another directory; user and assistant text, reasoning, images, model changes, token usage, cost and errors are kept, token usage sums all steps of an opencode message with reasoning counted in the output, other attachments become a note with their type and, when embedded, size, and every opencode compaction with a summary and without an error becomes a pi `compaction` entry with the model change, reasoning and token usage of the summarizing message, where a summary with an error stays an ordinary reply, while all the messages stay in the file; tool calls with a pi counterpart become the built-in pi tools for the cards of PI WEB – `edit` with `path` and `edits`, `write`, `read` with the offset counted from 1 as pi counts it whatever opencode version wrote it, `bash` with the timeout in seconds, `grep` with `include` as `glob`, `glob` as `find` and `list` as `ls` – keeping the other arguments under their opencode names, while other tools keep their names and arguments; the result of `edit` gets the `details` of pi with the display diff, the unified patch and the first changed line, built from the file texts with the diff algorithm of pi – except for an edit of more than 2000 changed lines, where the common head and tail stay and the rest becomes one removed and one added block – or from the hunks of the opencode diff when opencode kept no texts, a `write` result gets them only when opencode kept both texts, and an `apply_patch` on several files becomes one call per file with its part of the patch, its own result with the lines of the output about that file and its details; the rest of opencode – the session row without its share link, the project, the todo list, the agent and model switches, the message and part rows with the tool input, metadata, titles and times, steps, snapshots, patches and parts of unknown types – goes into pi `custom` entries `opencode-import.session`, `opencode-import.event`, `opencode-import.message` and `opencode-import.part` right after the entries they belong to, which pi keeps out of the model context and PI WEB out of the chat, so the opencode messages and parts can be rebuilt from the file without loss, except the share secret and link and the `set-cookie` headers of API errors, which are not kept; the file gets the time of its latest entry as its mtime, so imported sessions keep their place in the list; a real opencode title becomes the session name, while a session with the default `New session - <time>` or `Child session - <time>` title stays unnamed unless `--name-unnamed` names it; sessions without messages are skipped; a session imported before is found by its id anywhere in `archived-projects/`, also where `--repair` moved it, and in `archived-sessions/`, and is rewritten in place only when its contents change, keeping its path, the cwd and `parentSession` of its header, the `archivedAt` and `originalPath` of its record and every later `session_info` with its id and time at the end, while its summary or `archived-sessions.json` record gets the new message count and name, and `--name-unnamed` names it when it is unnamed, except in `archived-sessions/`; a file found without a summary record outside its own day directory is updated in place as well and stays without one, with a warning to run `--repair`, while one in its day directory gets its record; a file with entries the import does not write, as a session continued in pi and archived again, is left as is with a warning and counted as present; a session whose file lies at the original path of its summary record, as after a restore, or in its pi session directory is counted as present too and is never named; a child of a session that is skipped or not imported because of a problem gets no parent; at the end every session directory that is not a PI WEB project gets a warning with its number of sessions, since PI WEB shows archived sessions only under their project

`--data-dir` defaults to `PI_WEB_DATA_DIR` or `~/.pi-web`. Every run can be repeated, and an interrupted run, including one cut by a power loss, is first repeated as is: a run stopped by an error or Ctrl+C keeps the records of the files it has already moved, and `--repair` after it picks up a file moved right before the stop. `--dry-run` only reports; the exit code is 1 when a problem left a file or record unconverted or unrepaired or a session with messages not imported, while warnings keep both files and leave it 0. Every 5 seconds or so, between sessions, records and opencode messages, a run prints `processed N/TOTAL` with the counters so far, without the total in `--repair`, and `--name-unnamed` prints `naming <file>…` before every pi call.

The golden test in `tests/archive-golden/` checks `pi-web-archive` against the script it replaced. `run.py` runs a command on every case of `cases/` and compares its exit code, final counters and file tree with `expected.json`, captured from the script and frozen since; JSON numbers count by their exact value. `deviations/` lists the agreed differences, each with a `summary`.

A case may give `databases`, a path mapped to the SQL the runner builds an opencode SQLite file from before the call, and proves that the call left that file and its journals unchanged. A case may also give `history`, the calls of the tested command and the file actions the runner plays before the compared call, so an error of the command there shows as a difference from `expected.json` too, as long as its result reaches the compared call; a later step of the history that overwrites it, such as `write` or `remove` in `update-renamed`, hides it.

A case may give `interrupt`, a path the compared call makes, such as `fake-pi.stdin` of the fake pi: once it is not empty and has not grown for a poll, the runner sends SIGINT to the process group of the call, as Ctrl+C of a terminal does, also when the runner itself ignores SIGINT; a call that has ended by then is an error of the case. The counters of such a call are not compared, since the script stops with a trace instead of its report.

The tests job of the recipe, `scripts/build.sh test`, runs the tests and the typecheck of `pi2lc`, the upstream lint, tests and typecheck and the build of pi-web, then `selftest.py`, which checks that the runner fails the command broken in every compared part, and then the golden test on the command it has built; the npm target, `scripts/build.sh npm`, only builds and packs both packages. Under root the job runs `selftest.py` and `run.py` as nobody through `setpriv --reuid=65534 --regid=65534 --clear-groups`, since root reads a file of mode `000` and the cases with `needs_permissions` would be skipped. `run.py` stops with exit code 2 before any case when an absolute path in a selected case, such as the cwd of a project, has `.pi/settings.json` on the machine: the command reads it and its `sessionDir` would change the session directory of the case. The golden test command: `python3 -B sources/pi-web/tests/archive-golden/run.py --deviations -- node "<pi-web>/dist/server/sessionArchiveCli/index.js"`, with `selftest.py` taking the command after `--` the same way. `run.py --capture` writes only a missing `expected.json`.

The JSONL fixtures and `schema.sql` of the vitest tests of the command in `src/server/sessionArchiveCli/fixtures/` are frozen results of the functions of the script it ports.

The deviations are split by step: `deviations/<step>-<name>.json` holds the agreed deviations of a step, such as `01-scaffold.json`; `run.py` reads all of them in the order of names, and a repeated deviation is an error.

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

The tests in `pi2lc/test/` run in the tests job of the recipe, and a failing test fails the job; by hand, run `npm ci && npm test` in `sources/pi-web/pi2lc`.
