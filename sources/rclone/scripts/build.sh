#!/usr/bin/env bash
set -euo pipefail
# cspell:ignore ldflags trimpath goproxy modzip gomod endgroup lzma buildmode cmount syso
# cspell:ignore GOARCH GOARM GOMIPS softfloat mips mipsle loong riscv ppc aix illumos
# cspell:ignore dragonfly openbsd netbsd freebsd GOFLAGS GOMODCACHE GONOSUMDB GOSUMDB
# cspell:ignore modcacherw modcache WinFsp chunker azureblob protondrive ctxlog linkbox
# cspell:ignore iclouddrive
MODULE='rclone.invalid'
UPSTREAM_MODULE='github.com/rclone/rclone'
MODZIP_DIR="${GRAVES_SOURCE_DIR:?}/../../_shared/modzip"
CTXLOG_DIR="${GRAVES_SOURCE_DIR:?}/scripts/ctxlog"
# Backends whose upstream code has go vet findings before any change
VET_SKIP='/backend/(linkbox|iclouddrive)$'
# Packages whose tests need neither the network nor external servers
TEST_PACKAGES=(
  ./fs/... ./lib/... ./backend/local ./backend/s3 ./backend/memory ./backend/crypt
  ./backend/union ./backend/chunker ./backend/hasher ./backend/compress
  ./backend/combine ./backend/alias ./backend/archive/... ./backend/http ./backend/cache
  ./backend/azureblob/auth ./backend/protondrive
)
# Packages whose TestIntegration* start FTP and Swift docker servers: tested without them
SERVER_TEST_PACKAGES=(./backend/ftp ./backend/swift)
# <GOOS>/<GOARCH>[-v6|-v7] <GOOS> <GOARCH> [<VAR=value>...]: every pair that rclone builds
# with CGO_ENABLED=0 and the ARM variants of the upstream release, with its GOARM, GO386
# and GOMIPS values, in the order of the bin-N targets
# shellcheck disable=SC2034 # read by _shared/helpers/batches.sh
PLATFORMS=(
  'linux/386 linux 386 GO386=softfloat'
  'linux/amd64 linux amd64'
  'linux/arm linux arm GOARM=5'
  'linux/arm-v6 linux arm GOARM=6'
  'linux/arm-v7 linux arm GOARM=7'
  'linux/arm64 linux arm64'
  'linux/loong64 linux loong64'
  'linux/mips linux mips GOMIPS=softfloat'
  'linux/mips64 linux mips64'
  'linux/mips64le linux mips64le'
  'linux/mipsle linux mipsle GOMIPS=softfloat'
  'linux/ppc64 linux ppc64'
  'linux/ppc64le linux ppc64le'
  'linux/riscv64 linux riscv64'
  'linux/s390x linux s390x'
  'freebsd/386 freebsd 386 GO386=softfloat'
  'freebsd/amd64 freebsd amd64'
  'freebsd/arm freebsd arm GOARM=5'
  'freebsd/arm-v6 freebsd arm GOARM=6'
  'windows/386 windows 386 GO386=softfloat'
  'freebsd/arm-v7 freebsd arm GOARM=7'
  'freebsd/arm64 freebsd arm64'
  'netbsd/386 netbsd 386 GO386=softfloat'
  'netbsd/amd64 netbsd amd64'
  'windows/amd64 windows amd64'
  'netbsd/arm netbsd arm GOARM=5'
  'netbsd/arm-v6 netbsd arm GOARM=6'
  'netbsd/arm-v7 netbsd arm GOARM=7'
  'netbsd/arm64 netbsd arm64'
  'windows/arm64 windows arm64'
  'openbsd/386 openbsd 386 GO386=softfloat'
  'openbsd/amd64 openbsd amd64'
  'openbsd/arm openbsd arm GOARM=5'
  'openbsd/arm64 openbsd arm64'
  'plan9/386 plan9 386 GO386=softfloat'
  'openbsd/riscv64 openbsd riscv64'
  'darwin/amd64 darwin amd64'
  'darwin/arm64 darwin arm64'
  'aix/ppc64 aix ppc64'
  'plan9/amd64 plan9 amd64'
  'plan9/arm plan9 arm GOARM=5'
  'android/arm64 android arm64'
  'dragonfly/amd64 dragonfly amd64'
  'illumos/amd64 illumos amd64'
  'solaris/amd64 solaris amd64'
)
# jscpd:ignore-start
STAGE="${1:-}"
STEP=''
STEP_START=0
step_begin() {
  STEP="$1"
  STEP_START="${SECONDS}"
  echo "::group::${STAGE}: ${STEP} (started $(date -u '+%H:%M:%S') UTC)"
}
step_end() {
  echo '::endgroup::'
  echo "${STAGE}: ${STEP} done in $((SECONDS - STEP_START))s"
  STEP=''
}
step_fail() {
  local code=$?
  if [[ -n "${STEP}" ]]; then
    echo '::endgroup::'
    echo "::error::${STAGE}: ${STEP} failed after $((SECONDS - STEP_START))s"
  fi
  exit "${code}"
}
# pick_platforms and check_batches use the PLATFORMS table above.
# shellcheck source=/dev/null
source "${GRAVES_SOURCE_DIR:?}/../../_shared/helpers/batches.sh"
trap step_fail EXIT
# jscpd:ignore-end
case "${STAGE}" in
prepare)
  # Log calls without a context get the one in scope,
  # see "Context of log calls" in README.md
  step_begin 'context of log calls'
  go -C "${CTXLOG_DIR}" run . -w "${GRAVES_UPSTREAM_DIR:?}"
  step_end
  ;;
batches)
  step_begin 'platform batches'
  check_batches "${GRAVES_SOURCE_DIR:?}/build.yaml"
  step_end
  ;;
test)
  step_begin 'ctxlog vet and tests'
  go -C "${CTXLOG_DIR}" vet ./...
  go -C "${CTXLOG_DIR}" test -count=1 ./...
  step_end
  cd "${GRAVES_UPSTREAM_DIR:?}"
  step_begin 'go build ./...'
  go build ./...
  step_end
  step_begin 'go vet'
  backends="$(go list ./backend/...)"
  mapfile -t vet_backends < <(grep -Ev "${VET_SKIP}" <<<"${backends}")
  go vet ./fs/... ./lib/... "${vet_backends[@]}"
  step_end
  step_begin 'go test'
  go test -count=1 "${TEST_PACKAGES[@]}"
  go test -count=1 -skip '^TestIntegration' "${SERVER_TEST_PACKAGES[@]}"
  step_end
  ;;
bin)
  OUT_DIR="${GRAVES_OUT_DIR:?}"
  FILE_VERSION="${GRAVES_FILE_VERSION:?}"
  VERSION="v${GRAVES_VERSION:?}"
  LDFLAGS="-s -w -X ${UPSTREAM_MODULE}/fs.Version=${VERSION}"
  step_begin 'platform list'
  pick_platforms "${PLATFORMS_LIST:-}"
  printf '%s\n' "${SELECTED[@]}"
  step_end
  mkdir -p "${OUT_DIR}"
  cd "${GRAVES_UPSTREAM_DIR:?}"
  for platform in "${SELECTED[@]}"; do
    read -r -a fields <<<"${platform}"
    label="${fields[0]}"
    os="${fields[1]}"
    arch="${fields[2]}"
    extra=("${fields[@]:3}")
    name="rclone-${FILE_VERSION}-${label/\//-}"
    ext=''
    flags=()
    if [[ "${os}" == 'windows' ]]; then
      ext='.exe'
      # The Windows profile of the upstream release: mount through WinFsp, no PIE
      flags=(-tags cmount -buildmode exe)
      step_begin "windows resource ${arch}"
      # Runs for the host and writes the version and the icon for the target GOARCH
      go run bin/resource_windows.go -arch "${arch}" -version "${VERSION}" \
        -syso "resource_windows_${arch}.syso"
      step_end
    fi
    step_begin "go build ${label}"
    # GOARM, GO386 and GOMIPS are empty unless the platform sets them
    env CGO_ENABLED=0 GOOS="${os}" GOARCH="${arch}" GOARM='' GO386='' GOMIPS='' \
      "${extra[@]}" go build -trimpath "${flags[@]}" -ldflags "${LDFLAGS}" \
      -o "${OUT_DIR}/${name}${ext}" .
    rm -f "resource_windows_${arch}.syso"
    if [[ "${label}" == 'linux/amd64' ]]; then
      out="$("${OUT_DIR}/${name}" version)"
      echo "${out}"
      if [[ "${out%%$'\n'*}" != "rclone ${VERSION}" ]]; then
        echo "${name} does not report rclone ${VERSION}" >&2
        exit 1
      fi
    fi
    # jscpd:ignore-start
    if [[ "${os}" == 'linux' || "${os}" == 'freebsd' ]]; then
      info="$(file -b "${OUT_DIR}/${name}")"
      echo "${info}"
      if [[ "${info}" != *'statically linked'* ]]; then
        echo "${name} is not statically linked" >&2
        exit 1
      fi
    fi
    step_end
    step_begin "archive ${name}"
    (
      cd "${OUT_DIR}"
      if [[ "${os}" == 'windows' ]]; then
        7z a -t7z -m0=lzma2 -mx=9 "${name}.7z" "${name}${ext}"
      else
        tar --use-compress-program='xz -T0 -9e' -cf "${name}.txz" "${name}"
      fi
      rm -f "${name}${ext}"
    )
    step_end
    # jscpd:ignore-end
  done
  ;;
gomod)
  OUT_DIR="${GRAVES_OUT_DIR:?}"
  FILE_VERSION="${GRAVES_FILE_VERSION:?}"
  GO_VERSION="v${GRAVES_VERSION:?}"
  # The upstream release that the module replaces, such as v1.76.0
  UPSTREAM_VERSION="v${GRAVES_VERSION%%-*}"
  mkdir -p "${OUT_DIR}"
  cd "${GRAVES_UPSTREAM_DIR:?}"
  step_begin 'upstream go.mod and go.sum'
  if ! git diff --exit-code HEAD -- go.mod go.sum; then
    echo '::error::the patches or this script changed go.mod or go.sum of upstream'
    exit 1
  fi
  # .gitattributes of upstream sets eol=lf, so git diff hides LF to CRLF changes
  for name in go.mod go.sum; do
    if ! cmp -s <(git show "HEAD:${name}") "${name}"; then
      echo '::error::the patches or this script changed go.mod or go.sum of upstream'
      exit 1
    fi
  done
  step_end
  work="$(mktemp -d)"
  proxy="rclone-${FILE_VERSION}-goproxy"
  step_begin 'module zip'
  go -C "${MODZIP_DIR}" run . "${MODULE}" "${GO_VERSION}" "$(pwd)" \
    "${work}/${proxy}" "$(git log -1 --format=%cI)"
  step_end
  step_begin 'consumer check'
  (
    check="$(mktemp -d)"
    trap 'rm -rf "${check}"' EXIT
    mkdir "${check}/consumer"
    cd "${check}/consumer"
    printf 'module consumer.invalid\n\ngo 1.26.0\n\nrequire %s %s\n\n' \
      "${UPSTREAM_MODULE}" "${UPSTREAM_VERSION}" >go.mod
    printf 'replace %s => %s %s\n' "${UPSTREAM_MODULE}" "${MODULE}" "${GO_VERSION}" \
      >>go.mod
    printf 'package consumer\n\nimport _ "%s/backend/all"\n' "${UPSTREAM_MODULE}" \
      >consumer.go
    # jscpd:ignore-start
    export GOPROXY="file://${work}/${proxy},https://proxy.golang.org,direct"
    export GONOSUMDB="${MODULE}" GOSUMDB='sum.golang.org'
    export GOFLAGS="${GOFLAGS:-} -mod=mod -modcacherw" GOMODCACHE="${check}/modcache"
    go mod tidy
    go build ./...
  )
  step_end
  step_begin "archive ${proxy}"
  tar -C "${work}" --use-compress-program='xz -T0 -9e' \
    -cf "${OUT_DIR}/${proxy}.txz" "${proxy}"
  rm -rf "${work}"
  step_end
  # jscpd:ignore-end
  ;;
*)
  echo 'usage: build.sh <prepare|batches|test|bin|gomod>' >&2
  exit 1
  ;;
esac
