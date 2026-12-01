#!/usr/bin/env bash
# Copies the fork of pi-web-archive into an upstream tree after the patches.
set -euo pipefail
if [[ "$#" -ne 1 ]]; then
  echo "usage: ${0##*/} <upstream dir>" >&2
  exit 2
fi
upstream="$1"
fork="$(cd "$(dirname "${BASH_SOURCE[0]}")/../archive-cli" && pwd)"
[[ -d "${upstream}" ]] || {
  echo "no upstream directory: ${upstream}" >&2
  exit 2
}
existing=()
while IFS= read -r -d '' path; do
  relative="${path#"${fork}"/}"
  if [[ -e "${upstream}/${relative}" || -L "${upstream}/${relative}" ]]; then
    existing+=("${relative}")
  fi
done < <(find "${fork}" -type f -print0 | sort -z)
if [[ "${#existing[@]}" -gt 0 ]]; then
  echo 'the fork must not overwrite upstream files:' >&2
  printf '  %s\n' "${existing[@]}" >&2
  exit 1
fi
cp -a "${fork}/." "${upstream}/"
