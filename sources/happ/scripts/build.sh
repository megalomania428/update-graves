#!/usr/bin/env bash
set -euo pipefail
# cspell:ignore apktool nproc smali
# cspell:ignore PYTHONDONTWRITEBYTECODE
stage_start() {
  printf '==> %s\n' "$1"
}
# apk_signing_prepare and apk_sign sign the rebuilt APK, apk_signing_on_exit removes the
# key and the paths given to apk_remove_on_exit.
# shellcheck source=/dev/null
source "${GRAVES_SOURCE_DIR:?}/../../_shared/helpers/apk-signing.sh"
trap apk_signing_on_exit EXIT
stage_start 'check tools and inputs'
APKTOOL="${GRAVES_DOWNLOADS_DIR:?}/apktool_3.0.3.jar"
INPUT_APK="${GRAVES_UPSTREAM_ASSET:?}"
DECODED_DIR="${GRAVES_UPSTREAM_DIR:?}/decoded"
OUTPUT_APK="${GRAVES_OUT_DIR:?}/happ-${GRAVES_FILE_VERSION:?}.apk"
NEUTRALIZE="${GRAVES_SOURCE_DIR}/scripts/001-neutralize.py"
apk_require_commands java python3
for file in "${APKTOOL}" "${INPUT_APK}" "${NEUTRALIZE}"; do
  [[ -f "${file}" ]] || {
    printf 'Required file not found: %s\n' "${file}" >&2
    exit 1
  }
done
java -version
apk_signing_prepare
stage_start "decode ${INPUT_APK##*/}"
java -jar "${APKTOOL}" decode --force --all-src --jobs "$(nproc)" \
  --output "${DECODED_DIR}" "${INPUT_APK}"
stage_start 'neutralize smali traps'
PYTHONDONTWRITEBYTECODE=1 python3 "${NEUTRALIZE}" "${DECODED_DIR}"
stage_start 'build unsigned APK'
TMP_DIR="$(mktemp -d "${RUNNER_TEMP:-/tmp}/happ-build.XXXXXXXX")"
apk_remove_on_exit "${TMP_DIR}"
java -jar "${APKTOOL}" build --force --jobs "$(nproc)" \
  --output "${TMP_DIR}/unsigned.apk" "${DECODED_DIR}"
apk_sign "${TMP_DIR}/unsigned.apk" "${OUTPUT_APK}"
