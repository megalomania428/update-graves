#!/usr/bin/env bash
# cspell:ignore trixie
set -euo pipefail
# Runs every run-*.mjs runner and type-checks every tsconfig*.json under this directory
# inside a disposable Node container; the pi runtime is installed afresh on each run
# from the npm tarball of the pi recipe named by PI_TARBALL.
tests_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
usage() {
  cat >&2 <<'USAGE'
PI_TARBALL must name the npm tarball of the pi recipe, built from the repository root with
  GRAVES_SOURCE=pi GRAVES_TARGET=npm GRAVES_MODE=draft go -C golang run ./cmd/graves fetch
  GRAVES_SOURCE=pi GRAVES_TARGET=npm GRAVES_MODE=draft go -C golang run ./cmd/graves build
  PI_TARBALL=.graves/out/pi-0_85_1-p003_dev_0_0.tgz harness/pi-dev/tests/run-tests.sh
USAGE
  exit 2
}
if [[ "${1:-}" != '--inside' ]]; then
  [[ -n "${PI_TARBALL:-}" ]] || usage
  # A missing path gives an empty result here and the usage below,
  # not the exit code of realpath.
  tarball="$(realpath -e -- "${PI_TARBALL}" 2>/dev/null || true)"
  if [[ ! -f "${tarball}" || "${tarball}" != *.tgz ]]; then
    echo "PI_TARBALL is not a .tgz file: ${PI_TARBALL}" >&2
    usage
  fi
  repo_dir="$(cd "${tests_dir}/../../.." && pwd -P)"
  exec podman run --rm --pull=newer --security-opt label=disable \
    -v "${repo_dir}:${repo_dir}:ro" -v "${tarball}:/run/pi-tarball/pi.tgz:ro" \
    -e PI_TARBALL=/run/pi-tarball/pi.tgz -w "${tests_dir}" \
    mirror.gcr.io/library/node:24-trixie-slim bash "${tests_dir}/run-tests.sh" --inside
fi
cd "${tests_dir}"
if [[ ! -f "${PI_TARBALL:-}" ]]; then
  echo "PI_TARBALL is not a file inside the container: ${PI_TARBALL:-}" >&2
  exit 2
fi
mapfile -t runners < <(find . -name node_modules -prune -o -type f -name 'run-*.mjs' \
  -print | sort)
mapfile -t configs < <(find . -name node_modules -prune -o -type f \
  -name 'tsconfig*.json' -print | sort)
if ((${#runners[@]} + ${#configs[@]} == 0)); then
  echo "no run-*.mjs or tsconfig*.json found under ${tests_dir}" >&2
  exit 1
fi
runtime='/home/coder/.local/pi-dev'
mkdir -p "${runtime}"
# The tarball bundles pi-ai and pi-agent-core of the same build,
# so no overrides are needed.
npm install --no-audit --no-fund --install-strategy=nested --prefix "${runtime}" \
  "${PI_TARBALL}" @types/node@24 typescript@5.9.3
failed=()
for runner in "${runners[@]}"; do
  echo "==> node ${runner}"
  PI_OFFLINE=1 PI_TELEMETRY=0 node "${runner}" || failed+=("${runner}")
done
for config in "${configs[@]}"; do
  echo "==> tsc --noEmit -p ${config}"
  "${runtime}/node_modules/.bin/tsc" --noEmit -p "${config}" || failed+=("${config}")
done
if ((${#failed[@]} > 0)); then
  printf 'FAILED: %s\n' "${failed[@]}" >&2
  exit 1
fi
