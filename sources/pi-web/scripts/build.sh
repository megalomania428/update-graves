#!/usr/bin/env bash
set -euo pipefail
# cspell:ignore PYTHONDONTWRITEBYTECODE selftest setpriv reuid regid subshell
# The tests job runs every check of the recipe on the Pi of the pi recipe from its deps:
# bash scripts/build.sh test. The npm target only builds and packs pi2lc and pi-web
# from the devDependencies: bash scripts/build.sh npm.
fail() {
  echo "build.sh: $*" >&2
  exit 1
}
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
# Prints the only Pi tarball of the pi/npm dependency: with several the tests could
# run on a stale one.
pi_tarball() {
  local dir found=()
  [[ -n "${GRAVES_DEPS_DIR:-}" ]] ||
    fail 'GRAVES_DEPS_DIR is not set: the tests job declares no deps'
  dir="${GRAVES_DEPS_DIR}/pi/npm"
  [[ -d "${dir}" ]] || fail "no ${dir}: GRAVES_DEPS_DIR lacks the pi/npm dependency"
  mapfile -t found < <(find "${dir}" -maxdepth 1 -type f -name 'pi-*.tgz' | sort)
  [[ "${#found[@]}" -eq 1 ]] || fail "expected one pi-*.tgz in ${dir}, found ${#found[@]}"
  printf '%s\n' "${found[0]}"
}
# Fails unless the upstream tree resolves Pi to the files of the tarball $1, so the
# checks below cannot run on the registry Pi of the lockfile. An ESM evaluation resolves
# bare specifiers from the working directory, as the modules of the tree do.
check_pi() {
  local root version file expected
  # jscpd:ignore-start
  root="$(node --input-type=module -e '
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const name = "@earendil-works/pi-coding-agent";
let dir = path.dirname(fileURLToPath(import.meta.resolve(name)));
for (;;) {
  const manifest = path.join(dir, "package.json");
  if (existsSync(manifest) && JSON.parse(readFileSync(manifest, "utf8")).name === name) {
    break;
  }
  if (path.dirname(dir) === dir) {
    throw new Error("no package.json of " + name + " above the resolved entry point");
  }
  dir = path.dirname(dir);
}
console.log(dir);
')" || fail "${PWD} does not resolve @earendil-works/pi-coding-agent"
  # jscpd:ignore-end
  version="$(node -p 'require(process.argv[1]).version' "${root}/package.json")"
  expected="$(mktemp)"
  for file in package.json dist/core/agent-session.js; do
    tar -xOzf "$1" "package/${file}" >"${expected}" || fail "no package/${file} in $1"
    [[ -f "${root}/${file}" ]] ||
      fail "the tests would run Pi ${version} of ${root}, it has no ${file}"
    cmp -s "${expected}" "${root}/${file}" ||
      fail "the tests would run Pi ${version} of ${root}, its ${file} differs from $1"
  done
  rm -f "${expected}"
  echo "the tests run Pi ${version} of ${root} from $1"
}
case "${STAGE}" in
test)
  pi_tgz="$(pi_tarball)"
  # The image may configure git (commit signing) and break the git fixtures of the tests.
  export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
  (
    enter_pi2lc
    npm test
    npm run typecheck
  )
  npm ci --include=dev
  # The Pi of the pi recipe replaces the registry Pi of the lockfile. --no-save keeps
  # package.json and the lockfile as the patches left them, which the copies prove.
  manifests="$(mktemp -d)"
  cp package.json package-lock.json "${manifests}/"
  npm install --no-save --ignore-scripts --no-audit --no-fund "${pi_tgz}"
  for file in package.json package-lock.json; do
    cmp -s "${manifests}/${file}" "${file}" ||
      fail "npm install --no-save changed ${file}"
  done
  rm -rf "${manifests}"
  check_pi "${pi_tgz}"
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
