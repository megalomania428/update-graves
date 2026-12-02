#!/usr/bin/env bash
# Checks a copy of archive-cli/ the way the build will once the copy is a patch again.
set -euo pipefail
# cspell:ignore PYTHONDONTWRITEBYTECODE selftest
if [[ "$#" -ne 1 ]]; then
  echo "usage: ${0##*/} <copy of archive-cli>" >&2
  exit 2
fi
if [[ ! -d "$1" ]]; then
  echo "no directory: $1" >&2
  exit 2
fi
copy="$(CDPATH='' cd -- "$1" && pwd -P)"
# npm ci and the build write node_modules and dist, which must never land in a
# repository, so any .git above the copy, a file of a worktree included, is refused.
dir="${copy}"
while true; do
  if [[ -e "${dir}/.git" ]]; then
    echo "the directory is inside the git work tree ${dir}: ${copy}" >&2
    exit 2
  fi
  if [[ "${dir}" == '/' ]]; then
    break
  fi
  dir="$(dirname -- "${dir}")"
done
here="$(dirname -- "${BASH_SOURCE[0]}")"
golden="$(CDPATH='' cd -- "${here}/../tests/archive-golden" && pwd -P)"
cd "${copy}"
npm ci --include=dev
# Commit signing from the git config of the user fails the tests of the git plugin.
GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null npm run verify
npm run build
PYTHONDONTWRITEBYTECODE=1 python3 "${golden}/selftest.py"
PYTHONDONTWRITEBYTECODE=1 python3 "${golden}/run.py" --deviations -- \
  node "${copy}/dist/server/sessionArchiveCli/index.js"
