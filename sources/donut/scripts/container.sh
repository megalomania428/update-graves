#!/usr/bin/env bash
set -euo pipefail
# cspell:ignore nullglob msvc xwin nsis lzma libdonutbrowser appimage rustup rustc
# cspell:ignore RUSTFLAGS donutbrowser metainfo endgroup
# Runs in the toolchain image from the upstream clone: builds GRAVES_TARGET and
# leaves its only asset in GRAVES_OUT_DIR, or runs the upstream tests for tests.
upstream="${GRAVES_UPSTREAM_DIR:?}"
target_dir="${upstream}/src-tauri/target"
name="donutbrowser-${GRAVES_FILE_VERSION:?}"
# build.rs embeds BUILD_TAG as the application version.
export BUILD_TAG="v${GRAVES_VERSION:?}"
export STABLE_RELEASE=true
export PNPM_CONFIG_STORE_DIR=/cache/pnpm-store
export XDG_CACHE_HOME=/cache/xdg
shopt -s nullglob
# Node with pnpm lives in the cached mount /cache/node; the Rust version is defined
# by the rust-builder image only, so a warm cache installs nothing.
node_version='26.13.0'
node_sha256="d28\
a96af6c38596f6d9d97c0ee531c13d238d757742387d1928de822d959e997" # DevSkim: ignore DS173237
node_dir="/cache/node/node-v${node_version}-linux-x64"
if [[ ! -x "${node_dir}/bin/node" ]]; then
  work="$(mktemp -d -p /cache/node)"
  curl -fsSLo "${work}/node.tar.xz" \
    "https://nodejs.org/dist/v${node_version}/node-v${node_version}-linux-x64.tar.xz"
  echo "${node_sha256}  ${work}/node.tar.xz" | sha256sum -c -
  tar -xJf "${work}/node.tar.xz" -C "${work}" --no-same-owner
  rm -rf "${node_dir}"
  mv "${work}/node-v${node_version}-linux-x64" "${node_dir}"
  rm -rf "${work}"
fi
export PATH="${node_dir}/bin:${PATH}"
if [[ "$(pnpm --version 2>/dev/null || true)" != "${PNPM_VERSION:?}" ]]; then
  npm install -g "pnpm@${PNPM_VERSION}"
fi
# The upstream tree is the working directory, so its rust-toolchain file would make
# the rustup proxy download another toolchain; `rustup default` ignores overrides.
image_toolchain="$(rustup default)"
image_toolchain="${image_toolchain%% *}"
if [[ -z "${image_toolchain}" ]]; then
  echo 'the image has no default Rust toolchain' >&2
  exit 1
fi
export RUSTUP_TOOLCHAIN="${image_toolchain}" RUSTUP_AUTO_INSTALL=0
if [[ "${GRAVES_TARGET:?}" == win-* ]] &&
  ! rustup target list --installed | grep -qx 'x86_64-pc-windows-msvc'; then
  echo 'the image lacks the x86_64-pc-windows-msvc Rust target' >&2
  exit 1
fi
rustc --version
# build.rs never reruns when BUILD_TAG changes, so the cached target trees keep
# dependencies only: own crates, sidecars and bundles are removed before the
# build and again before the cache is saved.
clean_own() {
  local dir
  for dir in "${target_dir}/release" "${target_dir}/x86_64-pc-windows-msvc/release"; do
    rm -rf "${dir}/bundle" "${dir}/nsis" "${dir}/licenses" "${dir}/incremental" \
      "${dir}"/donutbrowser* "${dir}"/libdonutbrowser* "${dir}"/donut-proxy* \
      "${dir}"/donut_proxy* "${dir}"/xray* "${dir}"/.fingerprint/donutbrowser-* \
      "${dir}"/build/donutbrowser-* "${dir}"/deps/donutbrowser* \
      "${dir}"/deps/libdonutbrowser* "${dir}"/deps/donut_proxy*
  done
  rm -rf "${target_dir}/appimage"
}
clean_own
if [[ "${GRAVES_TARGET:?}" != 'tests' ]]; then
  out="${GRAVES_OUT_DIR:?}"
  mkdir -p "${out}"
fi
pnpm install --frozen-lockfile
case "${GRAVES_TARGET:?}" in
lnx-app)
  # Rootless containers have no FUSE device, so run AppImage tools by extraction.
  export APPIMAGE_EXTRACT_AND_RUN=1
  pnpm tauri build --bundles appimage
  images=("${target_dir}/release/bundle/appimage/"*.AppImage)
  if [[ "${#images[@]}" -ne 1 ]]; then
    echo "expected one AppImage, found ${#images[@]}" >&2
    exit 1
  fi
  cp -v "${images[0]}" "${out}/${name}-linux-x86_64.AppImage"
  ;;
win-prt | win-set)
  export TARGET='x86_64-pc-windows-msvc'
  export CARGO_BUILD_TARGET="${TARGET}"
  # MSVC CRT and SDK pins; cargo-xwin checks only the architecture of its cache.
  export XWIN_CACHE_DIR=/cache/xwin XWIN_ARCH=x86_64 XWIN_VERSION=17
  export XWIN_CRT_VERSION='14.44.17.14' XWIN_SDK_VERSION='10.0.26100'
  # cargo-xwin also logs to stdout, so only its export lines are evaluated.
  xwin_env="$(cargo xwin env --target "${TARGET}")"
  xwin_exports="$(grep '^export ' <<<"${xwin_env}")"
  eval "${xwin_exports}"
  # The empty RUSTFLAGS export would override the target flags of cargo-xwin.
  unset RUSTFLAGS
  release="${target_dir}/${TARGET}/release"
  if [[ "${GRAVES_TARGET}" == 'win-set' ]]; then
    pnpm tauri build --bundles nsis
    setups=("${release}/bundle/nsis/"*-setup.exe)
    if [[ "${#setups[@]}" -ne 1 ]]; then
      echo "expected one NSIS installer, found ${#setups[@]}" >&2
      exit 1
    fi
    cp -v "${setups[0]}" "${out}/${name}-windows-x64-setup.exe"
  else
    pnpm tauri build --no-bundle
    # Same layout as the portable ZIP of the upstream release workflow.
    portable="${name}-windows-x64-portable"
    work="$(mktemp -d)"
    mkdir -p "${work}/${portable}/licenses"
    cp -v "${release}/donutbrowser.exe" "${work}/${portable}/Donut.exe"
    cp -v "${release}/donut-proxy.exe" "${work}/${portable}/donut-proxy.exe"
    binaries="${upstream}/src-tauri/binaries"
    cp -v "${binaries}/xray-${TARGET}.exe" "${work}/${portable}/xray.exe"
    cp -v "${binaries}/xray-LICENSE.txt" \
      "${work}/${portable}/licenses/Xray-core-LICENSE.txt"
    for optional in donut-daemon.exe WebView2Loader.dll; do
      if [[ -f "${release}/${optional}" ]]; then
        cp -v "${release}/${optional}" "${work}/${portable}/"
      fi
    done
    touch "${work}/${portable}/.portable"
    seven="$(command -v 7z || command -v 7zz)"
    (cd "${work}" && "${seven}" a -t7z -m0=lzma2 -mx=9 "${out}/${portable}.7z" \
      "${portable}")
    rm -rf "${work}"
  fi
  ;;
tests)
  # The sidecars the upstream lint-rs workflow prepares before pnpm test: a debug
  # donut-proxy, which the proxy tests run too, and the verified Xray-core.
  host="$(rustc -vV | sed -n 's|host: ||p')"
  (cd src-tauri && cargo build --bin donut-proxy)
  mkdir -p src-tauri/binaries
  cp -v src-tauri/target/debug/donut-proxy "src-tauri/binaries/donut-proxy-${host}"
  node src-tauri/download-xray.mjs --target "${host}"
  # Skipped in cargo test --lib: two fail with patches 002/003, one needs non-root.
  lib_skip='--skip tests::test_no_unused_tauri_commands'
  lib_skip+=' --skip mcp_server::tests::send_feedback_checks_its_arguments'
  lib_skip+='_and_shows_the_person_what_was_sent'
  lib_skip+=' --skip profile::password::tests::a_seal_that_fails_keeps_the_copy'
  lib_skip+='_for_the_next_launch_to_seal'
  # The scripts of the upstream pnpm test chain, one by one; a check that cannot pass
  # here stays commented out with its cause.
  checks=(
    'pnpm test:themes'
    'pnpm test:tips'
    'pnpm test:window-decorations'
    'pnpm test:cookie-bot-limits'
    'pnpm test:cookie-bot-outcomes'
    'pnpm test:recipes'
    'pnpm test:agent-console'
    'pnpm test:api-examples'
    'pnpm test:backend-errors'
    'pnpm test:i18n-parity'
    'pnpm test:proxy-string'
    'pnpm test:proxy-type'
    'pnpm test:proxy-first-hop-claims'
    'pnpm test:profile-search'
    'pnpm test:palette-search'
    'pnpm test:ui-sounds'
    'pnpm test:schedules'
    'pnpm test:team-activity'
    'pnpm test:table-tools'
    'pnpm test:motion'
    'pnpm test:donut-lab'
    'pnpm test:profile-store'
    'pnpm test:licenses'
    'pnpm test:xray-packaging'
    'pnpm test:appimage-metainfo'
    "cd src-tauri && cargo test --lib -- --exact ${lib_skip}"
    'cd src-tauri && cargo test --test donut_proxy_integration'
    'cd src-tauri && cargo test --test vpn_integration'
    'pnpm test:sync-e2e'
  )
  for check in "${checks[@]}"; do
    echo "::group::tests: ${check}"
    start="${SECONDS}"
    if ! bash -euo pipefail -c "${check}"; then
      echo '::endgroup::'
      echo "::error::tests: ${check} failed after $((SECONDS - start))s"
      exit 1
    fi
    echo '::endgroup::'
    echo "tests: ${check} done in $((SECONDS - start))s"
  done
  ;;
*)
  echo "unsupported GRAVES_TARGET: ${GRAVES_TARGET}" >&2
  exit 1
  ;;
esac
clean_own
