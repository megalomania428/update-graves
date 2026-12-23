#!/usr/bin/env bash
# Make and remove a reviewer's temporary shared clone of WT_DIR or a root snapshot.
# cspell:ignore NOSYSTEM
set -euo pipefail
for name in "${!GIT_@}"; do
  unset "${name}"
done
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
marker='.pi-review-clone'

fail() {
  echo "error: $1" >&2
  exit "${2:-1}"
}

usage() {
  echo 'usage: review-clone.sh create <source>' >&2
  echo '       review-clone.sh remove <clone>' >&2
  exit 2
}

temp_root() {
  local root="${TMPDIR:-/tmp}"
  [[ -d "${root}" ]] || fail "missing temporary directory: ${root}" 2
  (cd "${root}" && pwd -P)
}

create() {
  local src="$1" base dir
  if [[ "${src}" != /* || ! -d "${src}" ]]; then
    fail "not an absolute directory: ${src}" 2
  fi
  git -C "${src}" rev-parse --git-dir >/dev/null 2>&1 ||
    fail "not a git repository: ${src}" 2
  base="$(temp_root)"
  dir="$(mktemp -d "${base}/review-clone.XXXXXXXXXX")"
  trap 'rm -rf -- "${dir}"' EXIT
  printf '%s\n' "${src}" >"${dir}/${marker}"
  git clone --quiet --shared -- "${src}" "${dir}/tree"
  trap - EXIT
  printf '%s\n' "${dir}/tree"
}

remove() {
  local clone="$1" dir base real
  if [[ "${clone}" != /* || ! -d "${clone}" || -L "${clone}" ]]; then
    fail "not an absolute directory: ${clone}" 2
  fi
  dir="$(dirname -- "${clone}")"
  [[ "$(basename -- "${clone}")" == tree ]] || fail "not a review clone: ${clone}" 2
  [[ -f "${dir}/${marker}" ]] || fail "not a review clone made by this script: ${clone}" 2
  base="$(temp_root)"
  real="$(cd "${dir}" && pwd -P)"
  if [[ "$(dirname -- "${real}")" != "${base}" ]] ||
    [[ "$(basename -- "${real}")" != review-clone.* ]]; then
    fail "review clone outside ${base}: ${clone}" 2
  fi
  rm -rf -- "${real}"
}

[[ "$#" -eq 2 ]] || usage
case "$1" in
create) create "$2" ;;
remove) remove "$2" ;;
*) usage ;;
esac
