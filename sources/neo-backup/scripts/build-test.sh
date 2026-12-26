#!/usr/bin/env bash
# Regression checks of scripts/build.sh with stubs: tests rerun despite the build cache,
# an upstream path with a quote reaches Gradle, and the key is removed when the
# composite root cannot be.
set -euo pipefail
# cspell:ignore gradlew sdkmanager apksigner zipalign genpkey pkeyopt keygen topk nocrypt
# cspell:ignore outform testcase classname
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
WORK="$(mktemp -d "${RUNNER_TEMP:-/tmp}/neo-backup-test.XXXXXXXX")"
cleanup() {
  chmod -R u+w -- "${WORK}" 2>/dev/null || true
  rm -rf -- "${WORK}"
}
trap cleanup EXIT
FAILURES=0
# expect <name> <command>... reports whether the command succeeds.
expect() {
  if "${@:2}"; then
    printf 'ok      %s\n' "$1"
  else
    printf 'FAILED  %s\n' "$1" >&2
    FAILURES=$((FAILURES + 1))
  fi
}
# next_line_is <line> <next> <file> checks that <next> follows <line> in <file>.
next_line_is() {
  grep -A1 -xF -- "$1" "$3" | tail -n 1 | grep -qxF -- "$2"
}
stub() {
  mkdir -p -- "$(dirname -- "$1")"
  cat >"$1"
  chmod 755 "$1"
}
# The apostrophe used to end the Groovy string of the upstream path in settings.gradle.
UPSTREAM="${WORK}/it's upstream"
SDK="${WORK}/sdk"
LOG="${WORK}/log"
mkdir -p -- "${UPSTREAM}" "${LOG}" "${SDK}/platforms/android-37.1" \
  "${SDK}/build-tools/36.0.0"
touch "${UPSTREAM}/gradle.properties" "${SDK}/platforms/android-37.1/package.xml" \
  "${SDK}/build-tools/36.0.0/package.xml"
stub "${WORK}/jdk/bin/java" <<'EOF'
#!/bin/sh
echo 'stub java'
EOF
stub "${SDK}/cmdline-tools/latest/bin/sdkmanager" <<'EOF'
#!/bin/sh
echo 'sdkmanager must not run: all packages are installed' >&2
exit 1
EOF
stub "${SDK}/build-tools/36.0.0/zipalign" <<'EOF'
#!/bin/sh
[ "$1" = -c ] && exit 0
cp -- "$4" "$5"
EOF
stub "${SDK}/build-tools/36.0.0/apksigner" <<'EOF'
#!/bin/sh
case "$1" in
--version) echo stub ;;
sign)
  while [ $# -gt 1 ]; do
    [ "$1" = --out ] && out="$2"
    shift
  done
  cp -- "$1" "${out}"
  ;;
esac
EOF
# The wrapper stub reads includeBuild from settings.gradle as Groovy would, from an
# environment variable or a single-quoted string ending at the first quote, and writes
# the results into that build.
stub "${UPSTREAM}/gradlew" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
root=''
previous=''
for arg in "$@"; do
  [[ "${previous}" == -p ]] && root="${arg}"
  previous="${arg}"
done
printf '%s\n' "$@" >"${STUB_LOG}/args"
line="$(grep -m 1 '^includeBuild(' "${root}/settings.gradle")"
env_prefix="includeBuild(System.getenv('"
upstream=''
case "${line}" in
"${env_prefix}"*"')) {")
  name="${line#"${env_prefix}"}"
  name="${name%"')) {"}"
  upstream="${!name-}"
  ;;
"includeBuild('"*)
  upstream="${line#"includeBuild('"}"
  upstream="${upstream%%"'"*}"
  ;;
esac
if [[ ! -x "${upstream}/gradlew" ]]; then
  printf 'Included build not found: %s\n' "${upstream}" >&2
  exit 1
fi
case " $* " in
*' :neo-backup:testReleaseUnitTest '*)
  mkdir -p -- "${upstream}/build/test-results/testReleaseUnitTest"
  printf '%s\n' '<testsuite><testcase classname="Stub" name="runs"/></testsuite>' \
    >"${upstream}/build/test-results/testReleaseUnitTest/TEST-Stub.xml"
  ;;
*' :neo-backup:assembleRelease '*)
  mkdir -p -- "${upstream}/build/outputs/apk/release"
  printf 'apk' >"${upstream}/build/outputs/apk/release/stub.apk"
  ;;
esac
EOF
# The rm stub fails on the composite root and logs it, also for root, which a read-only
# directory would not stop.
stub "${WORK}/bin/rm" <<'EOF'
#!/usr/bin/env bash
for arg in "$@"; do
  if [[ "${arg##*/}" == neo-backup-gradle.* ]]; then
    printf '%s\n' "${arg}" >>"${STUB_LOG}/rm-failed"
    exit 1
  fi
done
PATH="${PATH#*:}" exec rm "$@"
EOF
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "${WORK}/key.pem" \
  2>/dev/null
openssl pkcs8 -topk8 -nocrypt -outform DER -in "${WORK}/key.pem" -out "${WORK}/key.pk8"
openssl req -x509 -new -key "${WORK}/key.pem" -subj /CN=neo-backup-test -days 1 \
  -out "${WORK}/cert.pem"
run_build() {
  local temp="$1"
  shift
  mkdir -p -- "${temp}"
  env GRAVES_SOURCE_DIR="${SCRIPT_DIR}/.." GRAVES_UPSTREAM_DIR="${UPSTREAM}" \
    JAVA_HOME_21_X64="${WORK}/jdk" ANDROID_HOME="${SDK}" RUNNER_TEMP="${temp}" \
    STUB_LOG="${LOG}" PATH="${WORK}/bin:${PATH}" bash "${SCRIPT_DIR}/build.sh" "$@"
}
printf '==> %s\n' 'test mode'
code=0
run_build "${WORK}/temp-test" test || code=$?
expect 'test mode succeeds with a quote in the upstream path' test "${code}" -eq 0
expect 'unit tests rerun instead of coming from the build cache' \
  next_line_is :neo-backup:testReleaseUnitTest --rerun "${LOG}/args"
printf '==> %s\n' 'build mode with a failing removal of the composite root'
code=0
rm -f -- "${LOG}/rm-failed"
GRAVES_OUT_DIR="${WORK}/out" GRAVES_FILE_VERSION=test \
  APK_SIGNING_KEY="$(base64 -w0 "${WORK}/key.pk8")" \
  APK_SIGNING_CERT="$(cat "${WORK}/cert.pem")" run_build "${WORK}/temp-build" ||
  code=$?
expect 'build mode succeeds with a quote in the upstream path' test "${code}" -eq 0
expect 'the removal of the composite root fails' test -s "${LOG}/rm-failed"
expect 'the signed APK is the only output' \
  test "$(ls -A "${WORK}/out")" = neo-backup-test.apk
expect 'the signing key is removed' \
  test -z "$(find "${WORK}/temp-build" -name 'apk-signing.*')"
if [[ "${FAILURES}" -ne 0 ]]; then
  printf '%s regression checks failed\n' "${FAILURES}" >&2
  exit 1
fi
printf 'All regression checks passed\n'
