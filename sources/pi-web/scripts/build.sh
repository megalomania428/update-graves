#!/usr/bin/env bash
set -euo pipefail
# cspell:ignore PYTHONDONTWRITEBYTECODE selftest setpriv reuid regid subshell
# The tests job runs every check of the recipe: bash scripts/build.sh test. The npm
# target only builds and packs pi2lc and pi-web: bash scripts/build.sh npm.
STAGE="${1:-}"
case "${STAGE}" in
test | npm) ;;
*)
  echo 'usage: build.sh <test|npm>' >&2
  exit 1
  ;;
esac
cd "${GRAVES_UPSTREAM_DIR:?}"
# pi2lc builds in a scratch copy, so nothing lands in the source tree. The caller runs
# this in a subshell, whose exit removes the copy.
enter_pi2lc() {
  pi2lc_dir="$(mktemp -d)"
  trap 'rm -rf "${pi2lc_dir}"' EXIT
  for name in package.json package-lock.json tsconfig.json src test; do
    cp -a "${GRAVES_SOURCE_DIR:?}/pi2lc/${name}" "${pi2lc_dir}/"
  done
  cd "${pi2lc_dir}"
  npm ci --no-audit --no-fund
}
# The golden runner must fail a broken command before it checks the built one. Root
# reads a file of mode 000, so under root both run as nobody and the cases of the
# permissions are checked as well.
golden() {
  local archive=(node "${PWD}/dist/server/sessionArchiveCli/index.js")
  local user=()
  if [[ "$(id -u)" == '0' ]]; then
    user=(setpriv --reuid=65534 --regid=65534 --clear-groups)
  fi
  "${user[@]}" env PYTHONDONTWRITEBYTECODE=1 python3 \
    "${GRAVES_SOURCE_DIR:?}/tests/archive-golden/selftest.py" -- "${archive[@]}"
  "${user[@]}" env PYTHONDONTWRITEBYTECODE=1 python3 \
    "${GRAVES_SOURCE_DIR}/tests/archive-golden/run.py" --deviations -- "${archive[@]}"
}
case "${STAGE}" in
test)
  # The image may configure git (commit signing) and break the git fixtures of the tests.
  export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
  (
    enter_pi2lc
    npm test
    npm run typecheck
  )
  npm ci --include=dev
  # Patched sources must pass the upstream lint, which npm test and typecheck skip.
  npm run lint
  npm test
  npm run typecheck
  npm run build
  golden
  ;;
npm)
  # pi2lc has its own semver in its package.json, and a draft adds the graves run to it.
  pi2lc_version="$(node -p \
    "require('${GRAVES_SOURCE_DIR:?}/pi2lc/package.json').version")"
  if [[ "${GRAVES_MODE:?}" != 'release' ]]; then
    pi2lc_version="${pi2lc_version}-dev.${GRAVES_RUN:?}"
  fi
  mkdir -p "${GRAVES_OUT_DIR:?}"
  (
    enter_pi2lc
    npm pkg set "version=${pi2lc_version}"
    npm run build
    tarball="$(npm pack --ignore-scripts \
      --pack-destination "${GRAVES_OUT_DIR}" | tail -n1)"
    mv -v "${GRAVES_OUT_DIR}/${tarball}" "${GRAVES_OUT_DIR}/pi2lc-${pi2lc_version}.tgz"
  )
  npm ci --include=dev
  # graves provides a ready semver in GRAVES_VERSION and the file-name form in
  # GRAVES_FILE_VERSION, so this script does no version parsing.
  npm pkg set 'name=@raven428/pi-web' "version=${GRAVES_VERSION:?}" \
    'repository.type=git' \
    'repository.url=git+https://github.com/megalomania428/update-graves.git'
  npm run build
  # npm pack prints the created file name on stdout and the listing on stderr.
  tarball="$(npm pack --ignore-scripts --pack-destination "${GRAVES_OUT_DIR}" | tail -n1)"
  mv -v "${GRAVES_OUT_DIR}/${tarball}" \
    "${GRAVES_OUT_DIR}/pi-web-${GRAVES_FILE_VERSION:?}.tgz"
  ;;
esac
