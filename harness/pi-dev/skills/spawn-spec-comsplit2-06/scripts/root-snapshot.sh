#!/usr/bin/env bash
# Commit the current state of a work tree into a bare repository for reviewer clones.
# cspell:ignore toplevel NOSYSTEM cntrl
set -euo pipefail
for name in "${!GIT_@}"; do
  unset "${name}"
done
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
marker='pi-root-snapshot'

fail() {
  echo "error: $1" >&2
  exit "${2:-1}"
}

usage() {
  echo 'usage: root-snapshot.sh create <work-tree> <snapshot-dir>' >&2
  echo '       root-snapshot.sh remove <snapshot-dir>' >&2
  exit 2
}

quote_alternate() {
  local path="$1" char escaped i LC_ALL=C
  printf '"'
  for ((i = 0; i < ${#path}; i++)); do
    char="${path:i:1}"
    case "${char}" in
    \\ | '"') printf '\\%s' "${char}" ;;
    [[:cntrl:]])
      printf -v escaped '\\%03o' "'${char}"
      printf '%s' "${escaped}"
      ;;
    *) printf '%s' "${char}" ;;
    esac
  done
  printf '"\n'
}

create() {
  local tree="$1" snap="$2" top common format head hash commit
  if [[ "${tree}" != /* || ! -d "${tree}" ]]; then
    fail "not an absolute directory: ${tree}" 2
  fi
  top="$(git -C "${tree}" rev-parse --show-toplevel)" ||
    fail "not a git work tree: ${tree}" 2
  if [[ "${top}" != "$(cd "${tree}" && pwd -P)" ]]; then
    fail "not a work tree root: ${tree}" 2
  fi
  if [[ "${snap}" != /* || -e "${snap}" || -L "${snap}" ]] ||
    [[ ! -d "$(dirname -- "${snap}")" ]]; then
    fail "snapshot must be a new absolute path in an existing directory: ${snap}" 2
  fi
  common="$(git -C "${tree}" rev-parse --path-format=absolute --git-common-dir)" ||
    fail 'cannot locate shared object directory'
  format="$(git -C "${tree}" rev-parse --show-object-format)" ||
    fail 'cannot determine object format'
  head="$(git -C "${tree}" rev-parse --verify 'HEAD^{commit}')" ||
    fail 'work tree has no HEAD' 2
  trap 'rm -rf -- "${snap}"' EXIT
  git init -q --bare --template= --initial-branch=master \
    --object-format="${format}" "${snap}"
  quote_alternate "${common}/objects" >"${snap}/objects/info/alternates"
  export GIT_DIR="${snap}" GIT_WORK_TREE="${tree}" GIT_INDEX_FILE="${snap}/snapshot-index"
  git read-tree "${head}"
  git add -A
  hash="$(git write-tree)"
  commit="$(GIT_AUTHOR_NAME=snapshot GIT_AUTHOR_EMAIL=snapshot@snapshot.invalid \
    GIT_COMMITTER_NAME=snapshot GIT_COMMITTER_EMAIL=snapshot@snapshot.invalid \
    git commit-tree -p "${head}" -m "snapshot of ${tree}" "${hash}")"
  git update-ref refs/heads/master "${commit}"
  rm -f -- "${GIT_INDEX_FILE}"
  unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
  printf '%s\n' "${tree}" >"${snap}/${marker}"
  trap - EXIT
  printf '%s\n' "${commit}"
}

remove() {
  local snap="$1"
  if [[ "${snap}" != /* || ! -d "${snap}" || -L "${snap}" ]]; then
    fail "not an absolute directory: ${snap}" 2
  fi
  [[ -f "${snap}/${marker}" ]] || fail "not a snapshot made by this script: ${snap}" 2
  rm -rf -- "${snap}"
}

[[ "$#" -ge 2 ]] || usage
mode="$1"
shift
case "${mode}" in
create)
  [[ "$#" -eq 2 ]] || usage
  create "$1" "$2"
  ;;
remove)
  [[ "$#" -eq 1 ]] || usage
  remove "$1"
  ;;
*) usage ;;
esac
