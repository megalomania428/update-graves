# shellcheck shell=bash
# cspell:ignore userns Containerfile cpus taskset
# The runner of the stands of recipes, sourced by scripts/stand.sh of a recipe, which
# sets STAND_NAME and STAND_CONTAINERFILE, optionally STAND_CONTEXT, the directory the
# Containerfile copies from, defines stand_prepare and calls stand_main with the recipe
# directory and its own arguments. stand_main runs on the host: it builds the image,
# lets stand_prepare set up the shared files and STAND_SCENARIO_ENV, and runs every
# selected scenario in a container of its own, STAND_JOBS at a time.
#   stand.sh [--batch k/N] [--record] [file or directory under stand/]...
#   stand.sh --plan N
# --plan prints the batches of N jobs by durations.json and runs no scenario; it still
# prepares podman and builds the image when it is missing, since plan.ts runs there.
# The stand tests the upstream tree and the deps of the job, GRAVES_UPSTREAM_DIR and
# GRAVES_DEPS_DIR, which have to lie inside the repository mounted into the containers.
# STAND_JOBS defaults to 4, STAND_TIMEOUT to 300 s per scenario, STAND_TMP to /var/tmp;
# STAND_KEEP=1 keeps the work directory of a passed run. STAND_CPUS, a list like 0-1,
# pins every scenario to those CPUs to repeat a small runner on a large host.
stand_lib="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
stand_fail() {
  echo "stand: $*" >&2
  exit 1
}
# Runs a command in the image of the stand with the repository and the work directory
# at their host paths, as the runner user: $1 is the network, the rest is the command.
stand_in_image() {
  local network="$1"
  shift
  podman run --rm --init --userns=keep-id --network="${network}" \
    -v "${STAND_ROOT}:${STAND_ROOT}" -v "${stand_work}:${stand_work}" \
    -e "HOME=${stand_work}/home" -w "${STAND_DIR}" "${stand_image}" "$@"
}
# The tag follows the Containerfile and the files of its context, so a changed pin
# builds a new image and an unchanged one reuses the image of an earlier run.
stand_build_image() {
  local hash context="${STAND_CONTEXT:-${stand_work}/context}"
  mkdir -p "${context}"
  hash="$({
    printf '%s\n' "${STAND_CONTAINERFILE}"
    cd "${context}" && find . -type f -print0 | sort -z | xargs -0r sha256sum
  } | sha256sum | cut -c1-12)"
  stand_image="localhost/${STAND_NAME}:${hash}" # DevSkim: ignore DS162092
  if podman image exists "${stand_image}"; then
    return
  fi
  podman build --quiet -t "${stand_image}" -f - "${context}" <<<"${STAND_CONTAINERFILE}"
}
# node --test passes with a skipped test or with none at all; a scenario does not.
stand_scenario() {
  local file="$1" number="$2" run rc=0 start seconds pin=()
  run="${stand_work}/runs/${number}"
  mkdir -p "${run}/home" "${run}/tmp"
  local name="${STAND_NAME}-$$-${number}"
  # Set inside the container: the runtime resets the affinity a container inherits.
  [[ -z "${STAND_CPUS:-}" ]] || pin=(taskset -c "${STAND_CPUS}")
  start="$(date +%s)"
  # A hung scenario ends long before the job limit, with the preparation and two rounds
  # of the pool inside it, so its log still reaches the output of the job.
  timeout --kill-after=30 "${STAND_TIMEOUT:-300}" \
    podman run --rm --init --userns=keep-id --network=none --name "${name}" \
    -v "${STAND_ROOT}:${STAND_ROOT}" -v "${stand_work}:${stand_work}" -w "${STAND_DIR}" \
    -e "HOME=${run}/home" -e "TMPDIR=${run}/tmp" "${STAND_SCENARIO_ENV[@]}" \
    "${stand_image}" "${pin[@]}" node --experimental-strip-types --test \
    --test-reporter=spec --test-reporter-destination=stdout \
    --test-reporter=tap --test-reporter-destination="${run}/tap.txt" \
    "${file}" >"${run}/log.txt" 2>&1 || rc=$?
  podman rm -f --ignore "${name}" >/dev/null 2>&1 || true
  if [[ "${rc}" == 0 ]]; then
    for line in '# fail 0' '# cancelled 0' '# skipped 0' '# todo 0'; do
      grep -qx "${line}" "${run}/tap.txt" || rc=1
    done
    grep -Eqx '# pass [1-9][0-9]*' "${run}/tap.txt" || rc=1
  fi
  seconds="$(($(date +%s) - start))"
  printf '%s\t%s\t%s\n' "${file}" "${seconds}" "${rc}" >"${run}/done"
  # A job cut at its limit keeps only what it has printed, so a failure prints its log at
  # once; the lock keeps the logs of parallel scenarios apart.
  if [[ "${rc}" != 0 ]]; then
    {
      echo "FAIL ${file} ${seconds} s rc=${rc}, log:"
      cat "${run}/log.txt"
    } >"${run}/report.txt"
    flock "${stand_work}/output.lock" cat "${run}/report.txt"
  fi
}
# Runs the script $1 in the image on the upstream tree of the job after npm ci, with the
# Git configuration of the host cut off; the script gets the rest as $1 and on.
stand_upstream_script() {
  local script="$1"
  shift
  # shellcheck disable=SC2016 # expanded by the shell of the container
  stand_in_image host bash -euo pipefail -c '
    export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
    cd "$1"
    shift
    npm ci --include=dev --no-audit --no-fund
    '"${script}" prepare "${stand_upstream}" "$@"
}
# A stale second tarball would make the stand test a release other than the deps.
stand_tarball() {
  local found=()
  mapfile -t found < <(find "$1" -maxdepth 1 -type f -name "$2" | sort)
  [[ "${#found[@]}" == 1 ]] || stand_fail "expected one $2 in $1, found ${#found[@]}"
  printf '%s\n' "${found[0]}"
}
stand_main() {
  local batch=all record='' plan='' selectors=() files=() number=0 failed=() start
  STAND_DIR="$1/stand"
  STAND_ROOT="${1%/sources/*}"
  shift
  while [[ $# -gt 0 ]]; do
    case "$1" in
    --batch)
      [[ $# -ge 2 ]] || stand_fail '--batch needs k/N'
      batch="$2"
      shift 2
      ;;
    --record)
      record=1
      shift
      ;;
    --plan)
      [[ "${2:-}" =~ ^[1-9][0-9]*$ ]] || stand_fail '--plan needs N'
      plan="$2"
      shift 2
      ;;
    -*) stand_fail "unknown option $1" ;;
    *)
      selectors+=("$1")
      shift
      ;;
    esac
  done
  : "${STAND_NAME:?}" "${STAND_CONTAINERFILE:?}"
  STAND_SCENARIO_ENV=()
  bash "${stand_lib}/../helpers/podman-host.sh"
  stand_work="$(mktemp -d "${STAND_TMP:-/var/tmp}/stand.XXXXXX")"
  mkdir -p "${stand_work}/home" "${stand_work}/runs"
  echo "stand: work directory ${stand_work}"
  start="$(date +%s)"
  stand_build_image
  if [[ -n "${plan}" ]]; then
    stand_in_image none node --experimental-strip-types "${stand_lib}/plan.ts" \
      select "${STAND_DIR}" "${STAND_JOBS:-4}" "1/${plan}" "${selectors[@]}" >/dev/null
    rm -rf "${stand_work}"
    return
  fi
  stand_upstream="$(cd "${GRAVES_UPSTREAM_DIR:?}" && pwd)"
  stand_deps="$(cd "${GRAVES_DEPS_DIR:?}" && pwd)"
  for dir in "${stand_upstream}" "${stand_deps}"; do
    [[ "${dir}/" == "${STAND_ROOT}/"* ]] || stand_fail "${dir} is outside ${STAND_ROOT}"
  done
  stand_prepare
  echo "stand: prepared in $(($(date +%s) - start)) s"
  mapfile -t files < <(stand_in_image none node --experimental-strip-types \
    "${stand_lib}/plan.ts" select "${STAND_DIR}" "${STAND_JOBS:-4}" "${batch}" \
    "${selectors[@]}")
  [[ "${#files[@]}" -gt 0 ]] || stand_fail 'no scenarios selected'
  for file in "${files[@]}"; do
    number=$((number + 1))
    while [[ "$(jobs -rp | wc -l)" -ge "${STAND_JOBS:-4}" ]]; do
      wait -n || true
    done
    stand_scenario "${file}" "${number}" &
  done
  wait
  : >"${stand_work}/durations.tsv"
  for ((index = 1; index <= number; index++)); do
    local done_file="${stand_work}/runs/${index}/done" file seconds rc
    if [[ ! -f "${done_file}" ]]; then
      echo "FAIL ${files[index - 1]}: no result"
      failed+=("${files[index - 1]}")
      continue
    fi
    IFS=$'\t' read -r file seconds rc <"${done_file}"
    if [[ "${rc}" == 0 ]]; then
      echo "PASS ${file} ${seconds} s"
      printf '%s\t%s\n' "${file}" "${seconds}" >>"${stand_work}/durations.tsv"
    else
      echo "FAIL ${file} ${seconds} s rc=${rc}, log above"
      failed+=("${file}")
    fi
  done
  if [[ -n "${record}" ]]; then
    stand_in_image none node --experimental-strip-types "${stand_lib}/plan.ts" \
      record "${STAND_DIR}" "${stand_work}/durations.tsv"
  fi
  echo "stand: ${number} scenarios in $(($(date +%s) - start)) s"
  if [[ "${#failed[@]}" != 0 ]]; then
    # The work directory is gone with a CI job, so the logs to read are the printed ones.
    stand_fail "failed: ${failed[*]}; their logs are in the «FAIL … log:» blocks above" \
      "and, for a local run, in ${stand_work}/runs"
  fi
  if [[ "${STAND_KEEP:-}" != 1 ]]; then
    rm -rf "${stand_work}"
  fi
}
