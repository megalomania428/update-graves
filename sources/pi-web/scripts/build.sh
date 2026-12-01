#!/usr/bin/env bash
set -euo pipefail
# cspell:ignore PYTHONDONTWRITEBYTECODE selftest
cd "${GRAVES_UPSTREAM_DIR:?}"
# The code of pi-web-archive is a fork directory that the patches do not carry yet.
"${GRAVES_SOURCE_DIR:?}/scripts/archive-cli-overlay.sh" "${GRAVES_UPSTREAM_DIR}"
# The tests of the session archive conversion script need neither node_modules nor
# the network, so a broken script stops the build before npm does anything.
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover \
  -s "${GRAVES_SOURCE_DIR:?}/tests" -p 'test_*.py' -v
# A golden runner that passes a broken program would hide every error of the port.
PYTHONDONTWRITEBYTECODE=1 python3 "${GRAVES_SOURCE_DIR}/tests/archive-golden/selftest.py"
# pi2lc has its own semver in its package.json, and a draft adds the graves run to it.
# It builds in a scratch copy, so nothing lands in the source tree, and failing tests
# stop the build before pi-web is built.
pi2lc_version="$(node -p "require('${GRAVES_SOURCE_DIR}/pi2lc/package.json').version")"
if [[ "${GRAVES_MODE:?}" != 'release' ]]; then
  pi2lc_version="${pi2lc_version}-dev.${GRAVES_RUN:?}"
fi
pi2lc_dir="$(mktemp -d)"
trap 'rm -rf "${pi2lc_dir}"' EXIT
for name in package.json package-lock.json tsconfig.json src test; do
  cp -a "${GRAVES_SOURCE_DIR}/pi2lc/${name}" "${pi2lc_dir}/"
done
(
  cd "${pi2lc_dir}"
  npm ci --no-audit --no-fund
  npm test
  npm run typecheck
  npm pkg set "version=${pi2lc_version}"
  npm run build
  mkdir -p "${GRAVES_OUT_DIR:?}"
  tarball="$(npm pack --ignore-scripts --pack-destination "${GRAVES_OUT_DIR}" | tail -n1)"
  mv -v "${GRAVES_OUT_DIR}/${tarball}" "${GRAVES_OUT_DIR}/pi2lc-${pi2lc_version}.tgz"
)
npm ci --include=dev
# Patched sources must pass the upstream lint, which npm test and typecheck skip.
npm run lint
# Run the whole upstream suite on the patched sources before the package metadata
# changes, so a failing test stops the build before anything is built.
npm test
# graves provides a ready semver in GRAVES_VERSION and the file-name form in
# GRAVES_FILE_VERSION, so this script does no version parsing.
npm pkg set 'name=@raven428/pi-web' "version=${GRAVES_VERSION:?}" 'repository.type=git' \
  'repository.url=git+https://github.com/megalomania428/update-graves.git'
npm run typecheck
npm run build
# pi-web-archive must give the exit codes, counters and files the script gave on every
# golden case, apart from the agreed deviations.
PYTHONDONTWRITEBYTECODE=1 python3 "${GRAVES_SOURCE_DIR}/tests/archive-golden/run.py" \
  --deviations -- node "${PWD}/dist/server/sessionArchiveCli/index.js"
mkdir -p "${GRAVES_OUT_DIR:?}"
# npm pack prints the created file name on stdout and the listing on stderr.
tarball="$(npm pack --ignore-scripts --pack-destination "${GRAVES_OUT_DIR}" | tail -n1)"
mv -v "${GRAVES_OUT_DIR}/${tarball}" \
  "${GRAVES_OUT_DIR}/pi-web-${GRAVES_FILE_VERSION:?}.tgz"
# The session archive conversion script is a separate release asset.
cp -v "${GRAVES_SOURCE_DIR:?}/scripts/convert-session-archive.py" \
  "${GRAVES_OUT_DIR}/pi-web-convert-session-archive-${GRAVES_FILE_VERSION}.py"
