#!/usr/bin/env bash
set -euo pipefail
# The tests job runs every check of the recipe: bash scripts/build.sh test. The npm
# target only builds and packs: bash scripts/build.sh npm.
STAGE="${1:-}"
case "${STAGE}" in
test | npm) ;;
*)
  echo 'usage: build.sh <test|npm>' >&2
  exit 1
  ;;
esac
cd "${GRAVES_UPSTREAM_DIR:?}"
npm ci --include=dev
case "${STAGE}" in
test)
  # The image may configure git (commit signing) and break the git fixtures of the tests.
  export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
  # The native Pi and isolated pi-web tests skip themselves without their opt-in
  # environment.
  npm run test:all
  npm run typecheck
  ;;
npm)
  # graves provides a ready semver in GRAVES_VERSION and the file-name form in
  # GRAVES_FILE_VERSION, so this script does no version parsing.
  npm pkg set 'name=@raven428/pi-subagents' "version=${GRAVES_VERSION:?}" \
    'repository.type=git' \
    'repository.url=git+https://github.com/megalomania428/update-graves.git'
  # The published package is the compiled dist-pkg tree, as upstream publishes it.
  npm run build:pkg
  mkdir -p "${GRAVES_OUT_DIR:?}"
  # npm pack prints the created file name on stdout and the listing on stderr.
  tarball="$(npm pack --ignore-scripts --pack-destination "${GRAVES_OUT_DIR}" ./dist-pkg |
    tail -n1)"
  mv -v "${GRAVES_OUT_DIR}/${tarball}" \
    "${GRAVES_OUT_DIR}/pi-subagents-${GRAVES_FILE_VERSION:?}.tgz"
  ;;
esac
