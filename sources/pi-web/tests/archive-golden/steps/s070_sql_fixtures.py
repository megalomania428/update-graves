# Fixtures of step 070: the opencode schema for the vitest tests of the command.

from __future__ import annotations

from typing import Protocol

# MegaLinter runs pyright with no search path to the modules of this directory.
from opencode_sql import schema  # pyright: ignore[reportMissingImports]


class LinesWriter(Protocol):
  # The part of the fixtures writer of fixtures.py this step uses.
  lines: list[str]


# The import mode has no TS code yet, so the step adds no golden case.
CASES: dict[str, dict[str, object]] = {}


def schema_fixture(writer: LinesWriter) -> None:
  # The vitest tests run in a copy of archive-cli without this directory next to it.
  writer.lines.extend(schema().splitlines())


# File name in the fixtures directory -> function that fills it.
FIXTURES = {
  'schema.sql': schema_fixture,
}
