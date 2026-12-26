#!/usr/bin/env bash
# Neo Backup: builds and signs the release APK, or with "test" runs the JVM unit tests
# of the release variant, with the JDK 21 and the Android SDK of the runner.
set -euo pipefail
# cspell:ignore gradlew sdkmanager testcase classname APKS Dorg Pandroid
MODE="${1:-build}"
UPSTREAM_DIR="${GRAVES_UPSTREAM_DIR:?}"
# compileSdk 37 with compileSdkMinor 1 and the default build-tools of AGP 9.5.3
SDK_PACKAGES=('platforms;android-37.1' 'build-tools;36.0.0')
RESULTS_DIR="${UPSTREAM_DIR}/build/test-results/testReleaseUnitTest"
APK_DIR="${UPSTREAM_DIR}/build/outputs/apk/release"
stage_start() {
  printf '==> %s\n' "$1"
}
# apk_signing_prepare and apk_sign sign the release APK, apk_signing_on_exit removes the
# key and the paths given to apk_remove_on_exit.
# shellcheck source=/dev/null
source "${GRAVES_SOURCE_DIR:?}/../../_shared/helpers/apk-signing.sh"
trap apk_signing_on_exit EXIT
case "${MODE}" in
build)
  OUTPUT_APK="${GRAVES_OUT_DIR:?}/neo-backup-${GRAVES_FILE_VERSION:?}.apk"
  ;;
test) ;;
*)
  printf 'Unknown mode: %s\n' "${MODE}" >&2
  exit 2
  ;;
esac
stage_start 'check JDK 21 and Android SDK'
export JAVA_HOME="${JAVA_HOME_21_X64:?}"
export PATH="${JAVA_HOME}/bin:${PATH}"
SDKMANAGER="${ANDROID_HOME:?}/cmdline-tools/latest/bin/sdkmanager"
apk_require_tools "${JAVA_HOME}/bin/java" "${SDKMANAGER}" "${UPSTREAM_DIR}/gradlew"
java -version
if [[ "${MODE}" == test ]]; then
  apk_require_commands python3
fi
stage_start 'install missing Android SDK packages'
MISSING=()
for package in "${SDK_PACKAGES[@]}"; do
  [[ -f "${ANDROID_HOME}/${package//;//}/package.xml" ]] || MISSING+=("${package}")
done
if [[ "${#MISSING[@]}" -gt 0 ]]; then
  printf 'Running: sdkmanager --install %s\n' "${MISSING[*]}"
  "${SDKMANAGER}" --install "${MISSING[@]}" < <(yes)
  for package in "${MISSING[@]}"; do
    [[ -f "${ANDROID_HOME}/${package//;//}/package.xml" ]] || {
      printf 'Android SDK package is still missing: %s\n' "${package}" >&2
      exit 1
    }
  done
fi
printf 'Installed Android SDK packages: %s\n' "${MISSING[*]:-none}"
# The signing tools come from the installed build-tools; a wrong key fails before Gradle.
if [[ "${MODE}" == build ]]; then
  apk_signing_prepare
fi
stage_start 'prepare Gradle composite root'
# The daemon JVM criteria of the clone ask for a JetBrains JDK, which Gradle would
# download; a composite build reads them only from its own root.
GRADLE_ROOT="$(mktemp -d "${RUNNER_TEMP:-/tmp}/neo-backup-gradle.XXXXXXXX")"
apk_remove_on_exit "${GRADLE_ROOT}"
cp -- "${UPSTREAM_DIR}/gradle.properties" "${GRADLE_ROOT}/gradle.properties"
# The path reaches Groovy as data, so quotes in it cannot break settings.gradle.
export NEO_BACKUP_UPSTREAM_DIR="${UPSTREAM_DIR}"
cat >"${GRADLE_ROOT}/settings.gradle" <<'EOF'
rootProject.name = 'neo-backup-root'
includeBuild(System.getenv('NEO_BACKUP_UPSTREAM_DIR')) {
  name = 'neo-backup'
}
EOF
# No daemon outlives the step, the log stays plain, a JDK that misses the toolchain
# criteria fails instead of a download, and stdin from /dev/null keeps the wrapper
# client from hanging on a terminal.
GRADLE=("${UPSTREAM_DIR}/gradlew" -p "${GRADLE_ROOT}" --no-daemon --console=plain
  -Dorg.gradle.java.installations.auto-download=false)
if [[ "${MODE}" == test ]]; then
  stage_start 'run unit tests of the release variant'
  rm -rf -- "${RESULTS_DIR}"
  GRADLE_CODE=0
  # --rerun: the build cache restored from the tests cache would skip the tests and
  # restore their reports.
  "${GRADLE[@]}" -Pandroid.onlyEnableUnitTestForTheTestedBuildType=false \
    :neo-backup:testReleaseUnitTest --rerun </dev/null || GRADLE_CODE=$?
  stage_start 'summarize JUnit reports'
  SUMMARY_CODE=0
  python3 - "${RESULTS_DIR}" <<'EOF' || SUMMARY_CODE=$?
import sys
from pathlib import Path
from xml.etree import ElementTree

reports = sorted(Path(sys.argv[1]).glob("TEST-*.xml"))
if not reports:
    print(f"No JUnit reports in {sys.argv[1]}", file=sys.stderr)
    sys.exit(1)
counts = {"passed": 0, "failed": 0, "skipped": 0}
for report in reports:
    for case in ElementTree.parse(report).getroot().iter("testcase"):
        if case.find("failure") is not None or case.find("error") is not None:
            status = "failed"
        elif case.find("skipped") is not None:
            status = "skipped"
        else:
            status = "passed"
        counts[status] += 1
        print(f"{status:7} {case.get('classname')} > {case.get('name')}")
executed = counts["passed"] + counts["failed"]
print(f"Executed {executed}, failed {counts['failed']}, skipped {counts['skipped']}")
if executed == 0:
    print("No unit test was executed", file=sys.stderr)
    sys.exit(1)
if counts["failed"]:
    sys.exit(1)
EOF
  if [[ "${GRADLE_CODE}" -ne 0 ]]; then
    exit "${GRADLE_CODE}"
  fi
  exit "${SUMMARY_CODE}"
fi
stage_start 'assemble the release APK'
"${GRADLE[@]}" :neo-backup:assembleRelease </dev/null
stage_start 'find the release APK'
# A failing find stops the script here instead of hiding a second APK.
APK_LIST="$(find "${APK_DIR}" -mindepth 1 -maxdepth 1 -type f -name '*.apk' | sort)"
APKS=()
if [[ -n "${APK_LIST}" ]]; then
  mapfile -t APKS <<<"${APK_LIST}"
fi
if [[ "${#APKS[@]}" -ne 1 ]]; then
  printf 'Expected one APK in %s, found %s:\n' "${APK_DIR}" "${#APKS[@]}" >&2
  printf '  %s\n' "${APKS[@]}" >&2
  exit 1
fi
printf 'Release APK: %s\n' "${APKS[0]}"
apk_sign "${APKS[0]}" "${OUTPUT_APK}"
