# Helpers the case modules of the steps share.

from __future__ import annotations

from typing import TYPE_CHECKING, Protocol

if TYPE_CHECKING:
  from collections.abc import Sequence


class Writer(Protocol):
  # What a step needs of the fixtures writer of fixtures.py.
  def call(self, name: str, *given: object) -> None:
    ...


DATA = ('--data-dir', 'data')
NAMING = (
  '--name-unnamed',
  '--pi',
  '{root}/no-pi',
  '--model',
  'provider/model',
  '--name-limit',
  '-1',
  '--name-timeout',
  '0.5',
)


def case(
  *args: str,
  dirs: Sequence[str] = (),
  env: dict[str, str] | None = None,
) -> dict[str, object]:
  return {
    'args': list(args),
    'dirs': list(dirs),
    'env': env or {},
    'files': {},
  }
