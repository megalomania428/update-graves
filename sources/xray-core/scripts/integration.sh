#!/usr/bin/env bash
set -euo pipefail
# cspell:ignore xray mktemp pids PYTHONDONTWRITEBYTECODE GOMAXPROCS
source_dir="${GRAVES_SOURCE_DIR:?}"
file_version="${GRAVES_FILE_VERSION:?}"
archive="${GRAVES_OUT_DIR:?}/xray-${file_version}-linux-amd64.txz"
client="${GRAVES_UPSTREAM_DIR:?}/.integration/xray-client"
read -r client_sha _ <"${source_dir}/scripts/client.sha256"
binary="xray-${file_version}-linux-amd64"
results_base="${RUNNER_TEMP:-${TMPDIR:-/var/tmp}}/xray-integration"
mkdir -p "${results_base}"
results="$(mktemp -d "${results_base}/run.XXXXXXXX")"
work="$(mktemp -d "${TMPDIR:-/var/tmp}/xray-integration.XXXXXXXX")"
pids=()
cancelled=0
waiting=0
cancel() {
  if ((cancelled == 0)); then
    cancelled="$1"
    if ((waiting)); then
      exit "${cancelled}"
    fi
  fi
}
check_cancelled() {
  if ((cancelled)); then
    exit "${cancelled}"
  fi
}
cleanup() {
  trap '' INT TERM
  local pid running
  running=" $(jobs -pr | tr '\n' ' ') "
  for pid in "${pids[@]}"; do
    if [[ "${running}" == *" ${pid} "* ]]; then
      kill -TERM "${pid}" 2>/dev/null || true
    fi
  done
  for pid in "${pids[@]}"; do
    wait "${pid}" 2>/dev/null || true
  done
  rm -rf -- "${work}"
  check_cancelled
}
trap cleanup EXIT
trap 'cancel 130' INT
trap 'cancel 143' TERM
members="$(tar -tJf "${archive}")"
if [[ "${members}" != "${binary}" ]]; then
  echo "unexpected members in ${archive}: ${members}" >&2
  exit 1
fi
tar -xJf "${archive}" --no-same-owner --same-permissions -C "${work}" "${binary}"
if [[ ! -f "${work}/${binary}" || -L "${work}/${binary}" ||
  ! -x "${work}/${binary}" ]]; then
  echo 'the Linux amd64 archive must contain a regular executable' >&2
  exit 1
fi
printf '%s  %s\n' "${client_sha}" "${client}" | sha256sum --check --strict
export PYTHONDONTWRITEBYTECODE=1 GOMAXPROCS="${GOMAXPROCS:-4}"
failed=()
run_pair() {
  local scenario="$1" header index code=0
  shift
  check_cancelled
  pids=()
  for header in srtp dtls; do
    check_cancelled
    python3 "${source_dir}/scripts/check-mkcp.py" \
      --server "${work}/${binary}" --client "${client}" \
      --expect-client-sha256 "${client_sha}" \
      --output-dir "${results}/${scenario}-${header}" --headers "${header}" \
      --rate-mbps 88 --rss-mib 512 "$@" \
      >"${results}/${scenario}-${header}.json" \
      2>"${results}/${scenario}-${header}.log" &
    pids+=("$!")
    check_cancelled
  done
  for index in "${!pids[@]}"; do
    header='srtp'
    if [[ "${index}" -eq 1 ]]; then
      header='dtls'
    fi
    waiting=1
    check_cancelled
    if wait "${pids[index]}"; then
      waiting=0
      check_cancelled
      echo "PASS: ${scenario}/${header}"
    else
      waiting=0
      check_cancelled
      code=1
      echo "FAIL: ${scenario}/${header}" >&2
      tail -n 10 "${results}/${scenario}-${header}.log" >&2
      tail -n 1 "${results}/${scenario}-${header}.json" >&2
    fi
  done
  pids=()
  return "${code}"
}
run_pair transfer --bytes-per-case 777000000 --parallel 1 --drain 30 \
  --reconnect 120 --min-rate-ratio 0.92 --timeout 450 || failed+=(transfer)
run_pair parallel --duration 30 --parallel 3 --drain 30 --reconnect 6 \
  --min-rate-ratio 0.92 --timeout 230 || failed+=(parallel)
run_pair paused-reader --duration 12 --parallel 1 --pause-reader 8 --drain 30 \
  --reconnect 0 --min-rate-ratio 0.5 --timeout 230 || failed+=(paused-reader)
for rtt in 50 100; do
  run_pair "rtt-${rtt}" --duration 12 --parallel 1 --rtt-ms "${rtt}" --drain 30 \
    --reconnect 0 --min-rate-ratio 0.92 --rtt-throughput-report-only \
    --timeout 180 || failed+=("rtt-${rtt}")
done
printf 'Integration results: %s\n' "${results}"
if [[ "${#failed[@]}" -gt 0 ]]; then
  printf 'Failed integration scenarios: %s\n' "${failed[*]}" >&2
  exit 1
fi
