#!/usr/bin/env bash
set -euo pipefail
# cspell:ignore subuid subgid subuids subgids newuidmap newgidmap uidmap apparmor userns
# cspell:ignore ghcup dotnet hostedtoolcache setuid xwin donutbrowser megalomania
# Runs on the runner: pulls the toolchain image and runs scripts/container.sh in it
# with the repository and the caches mounted.
root="${GRAVES_SOURCE_DIR:?}"
root="${root%/sources/*}"
case "${GRAVES_TARGET:?}" in
lnx-app | win-prt | win-set | tests) ;;
*)
  echo "unsupported GRAVES_TARGET: ${GRAVES_TARGET}" >&2
  exit 1
  ;;
esac
# A cold build keeps the image, the target tree, the toolchains and the cache archive
# on the root filesystem, so preinstalled software the build never uses is removed
# when the runner has less free space than that.
free_gib() {
  echo $(($(df --output=avail -k / | tail -n 1) / 1024 / 1024))
}
if [[ "$(free_gib)" -lt 40 ]]; then
  sudo rm -rf /usr/local/lib/android /usr/share/dotnet /usr/share/swift /opt/ghc \
    /usr/local/.ghcup /opt/hostedtoolcache/CodeQL
fi
df -h /
if [[ "$(free_gib)" -lt 20 ]]; then
  echo "less than 20 GiB free on /, the build would run out of disk space" >&2
  exit 1
fi
bash "${GRAVES_SOURCE_DIR}/../../_shared/helpers/podman-host.sh"
pnpm_version="$(jq -r '.packageManager' "${GRAVES_UPSTREAM_DIR:?}/package.json")"
pnpm_version="${pnpm_version#pnpm@}"
if [[ ! "${pnpm_version}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "unsupported packageManager pnpm version: ${pnpm_version}" >&2
  exit 1
fi
# One image with the packages of every target and the pinned Rust toolchain, built by
# the container-images repository.
image='ghcr.io/megalomania428/rust-builder:latest'
podman pull "${image}"
# Separate mounts, not one: these directories are the cache.paths of build.yaml.
cache="${HOME}/.cache/donut"
mkdir -p "${cache}/cargo/registry" "${cache}/node" "${cache}/pnpm-store" \
  "${cache}/xdg" "${cache}/xwin"
# The tests job runs as the runner user: upstream tests of refused writes fail as root.
userns=()
if [[ "${GRAVES_TARGET}" == 'tests' ]]; then
  userns=(--userns=keep-id)
fi
podman run --rm --network host "${userns[@]}" \
  -v "${root}:${root}" \
  -v "${cache}/cargo/registry:/usr/local/cargo/registry" \
  -v "${cache}/node:/cache/node" \
  -v "${cache}/pnpm-store:/cache/pnpm-store" \
  -v "${cache}/xdg:/cache/xdg" \
  -v "${cache}/xwin:/cache/xwin" \
  -w "${GRAVES_UPSTREAM_DIR}" \
  --env 'GRAVES_*' -e CI=true -e "PNPM_VERSION=${pnpm_version}" \
  "${image}" bash "${GRAVES_SOURCE_DIR}/scripts/container.sh"
