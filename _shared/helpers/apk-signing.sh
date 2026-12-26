#!/usr/bin/env bash
# APK signing of happ and neo-backup. A build script sources this file, sets
# apk_signing_on_exit as its EXIT trap and calls apk_signing_prepare before any work on
# the APK.
# cspell:ignore zipalign apksigner pkey pubout noout idsig
APK_SIGNING_DIR=''
APK_ZIPALIGN=''
APK_APKSIGNER=''
APK_CLEANUP_PATHS=()
# apk_require_commands fails with 127 unless every command $@ is on PATH.
apk_require_commands() {
  local command
  for command in "$@"; do
    command -v "${command}" >/dev/null || {
      printf 'Required command is unavailable: %s\n' "${command}" >&2
      exit 127
    }
  done
}
# apk_require_tools fails with 127 unless every file $@ is executable.
apk_require_tools() {
  local file
  for file in "$@"; do
    [[ -x "${file}" ]] || {
      printf 'Required tool is unavailable: %s\n' "${file}" >&2
      exit 127
    }
  done
}
# A key that does not match APK_SIGNING_CERT fails here, before the long build.
apk_signing_prepare() {
  local build_tools key_public cert_public
  apk_require_commands java openssl base64
  build_tools="$(find "${ANDROID_HOME:?}/build-tools" -mindepth 1 -maxdepth 1 -type d \
    -printf '%f\n' | sort -V | tail -n 1)"
  if [[ -z "${build_tools}" ]]; then
    printf 'No Android build-tools in %s/build-tools\n' "${ANDROID_HOME}" >&2
    exit 1
  fi
  APK_ZIPALIGN="${ANDROID_HOME}/build-tools/${build_tools}/zipalign"
  APK_APKSIGNER="${ANDROID_HOME}/build-tools/${build_tools}/apksigner"
  apk_require_tools "${APK_ZIPALIGN}" "${APK_APKSIGNER}"
  printf 'Android build-tools %s\n' "${build_tools}"
  printf 'apksigner %s\n' "$("${APK_APKSIGNER}" --version)"
  printf '==> %s\n' 'unpack signing key and certificate'
  APK_SIGNING_DIR="$(mktemp -d "${RUNNER_TEMP:-/tmp}/apk-signing.XXXXXXXX")"
  (
    umask 077
    printf '%s' "${APK_SIGNING_KEY:?}" | base64 -d >"${APK_SIGNING_DIR}/key.pk8"
    printf '%s\n' "${APK_SIGNING_CERT:?}" >"${APK_SIGNING_DIR}/cert.pem"
  )
  key_public="$(openssl pkey -inform DER -in "${APK_SIGNING_DIR}/key.pk8" -pubout)"
  cert_public="$(openssl x509 -in "${APK_SIGNING_DIR}/cert.pem" -noout -pubkey)"
  if [[ "${key_public}" != "${cert_public}" ]]; then
    printf 'APK_SIGNING_KEY does not match the public key of APK_SIGNING_CERT\n' >&2
    exit 1
  fi
  printf 'Signing key matches the certificate\n'
}
# apk_sign signs $1 into $2 without a v4 signature and requires $2 to be the only entry
# of its directory, so nothing unsigned is published next to it.
apk_sign() {
  local input="$1" output="$2" out_dir entries
  out_dir="$(dirname -- "${output}")"
  printf '==> %s\n' 'align APK'
  "${APK_ZIPALIGN:?}" -f -p 4 "${input}" "${APK_SIGNING_DIR:?}/aligned.apk"
  printf '==> %s\n' "sign ${output##*/}"
  mkdir -p -- "${out_dir}"
  rm -f -- "${output}" "${output}.idsig"
  "${APK_APKSIGNER}" sign --key "${APK_SIGNING_DIR}/key.pk8" \
    --cert "${APK_SIGNING_DIR}/cert.pem" --v4-signing-enabled false \
    --out "${output}" "${APK_SIGNING_DIR}/aligned.apk"
  printf '==> %s\n' "verify ${output##*/}"
  if ! "${APK_ZIPALIGN}" -c -p 4 "${output}" ||
    ! "${APK_APKSIGNER}" verify "${output}" >"${APK_SIGNING_DIR}/verify.txt" 2>&1; then
    cat "${APK_SIGNING_DIR}/verify.txt" >&2 || true
    rm -f -- "${output}"
    exit 1
  fi
  entries="$(find "${out_dir}" -mindepth 1 -maxdepth 1 | wc -l)"
  if [[ "${entries}" -ne 1 ]]; then
    printf 'Expected only %s in %s, found %s entries\n' "${output##*/}" \
      "${out_dir}" "${entries}" >&2
    exit 1
  fi
  printf 'APK signature verified successfully\nSigned APK: %s\n' "${output}"
}
apk_signing_cleanup() {
  if [[ -n "${APK_SIGNING_DIR}" ]]; then
    rm -rf -- "${APK_SIGNING_DIR}" || true
  fi
}
# apk_remove_on_exit adds the temporary path $1 of the caller to the removal on exit.
apk_remove_on_exit() {
  APK_CLEANUP_PATHS+=("$1")
}
# The key goes first and no failed removal stops the trap, so a temporary path that
# cannot be removed never leaves the key behind.
apk_signing_on_exit() {
  local code=$? path
  apk_signing_cleanup
  for path in "${APK_CLEANUP_PATHS[@]}"; do
    rm -rf -- "${path}" || true
  done
  exit "${code}"
}
