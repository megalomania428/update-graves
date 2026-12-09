#!/usr/bin/env bash
set -euo pipefail
# cspell:ignore ldflags trimpath goproxy modzip
# cspell:ignore duplicacy gilbertchen xargs GOARCH lzma gomod endgroup GOARM riscv ppc
# cspell:ignore GOFLAGS GOMODCACHE GONOSUMDB GOSUMDB modcacherw modcache
MODULE='duplicacy.invalid/v3'
MODZIP_DIR="${GRAVES_SOURCE_DIR:?}/../../_shared/modzip"
EXTRA_DIR="${GRAVES_SOURCE_DIR:?}/extra-modules"
# <GOOS>/<GOARCH> of the release binaries
# shellcheck disable=SC2034 # read by _shared/helpers/batches.sh
PLATFORMS=(
  linux/amd64 linux/arm64 linux/386 linux/arm linux/riscv64 linux/ppc64le
  darwin/amd64 darwin/arm64 windows/amd64 windows/386 freebsd/amd64 freebsd/arm64
)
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
case "${STAGE}" in
prepare)
  cd "${GRAVES_UPSTREAM_DIR:?}"
  step_begin 'rename module'
  go mod edit -module "${MODULE}"
  grep -rlZ --include='*.go' 'github.com/gilbertchen/duplicacy/src' . |
    xargs -0 sed -i "s#github.com/gilbertchen/duplicacy/src#${MODULE}/src#g"
  step_end
  ;;
batches)
  step_begin 'platform batches'
  check_batches "${GRAVES_SOURCE_DIR:?}/build.yaml"
  step_end
  ;;
test)
  cd "${GRAVES_UPSTREAM_DIR:?}"
  step_begin 'go test ./src'
  go test -count=1 -v ./src
  step_end
  step_begin 'go test ./duplicacy'
  go test -count=1 ./duplicacy
  step_end
  step_begin 'go build duplicacy_main'
  go build -o duplicacy_main ./duplicacy
  step_end
  zone="$(mktemp -d)"
  for name in test copy_test fixed_test resume_test sparse_test threaded_test; do
    step_begin "integration test ${name}"
    (cd integration_tests && TEST_ZONE="${zone}/${name}" bash "${name}.sh")
    step_end
  done
  step_begin 'cleanup'
  rm -rf "${zone}" duplicacy_main
  step_end
  ;;
bin)
  OUT_DIR="${GRAVES_OUT_DIR:?}"
  FILE_VERSION="${GRAVES_FILE_VERSION:?}"
  step_begin 'platform list'
  pick_platforms "${PLATFORMS_LIST:-}"
  printf '%s\n' "${SELECTED[@]}"
  step_end
  mkdir -p "${OUT_DIR}"
  cd "${GRAVES_UPSTREAM_DIR:?}"
  sha="$(git rev-parse --short HEAD)"
  for platform in "${SELECTED[@]}"; do
    os="${platform%/*}"
    arch="${platform#*/}"
    name="duplicacy-${FILE_VERSION}-${os}-${arch}"
    ext=''
    if [[ "${os}" == 'windows' ]]; then
      ext='.exe'
    fi
    step_begin "go build ${platform}"
    # GOARM only affects linux/arm and is ignored by every other GOARCH
    CGO_ENABLED=0 GOOS="${os}" GOARCH="${arch}" GOARM=7 go build -trimpath -o \
      "${OUT_DIR}/${name}${ext}" \
      -ldflags "-s -w -X 'main.GitCommit=${sha} ${GRAVES_VERSION}'" ./duplicacy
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
  done
  ;;
gomod)
  OUT_DIR="${GRAVES_OUT_DIR:?}"
  FILE_VERSION="${GRAVES_FILE_VERSION:?}"
  GO_VERSION="v${GRAVES_VERSION:?}"
  mkdir -p "${OUT_DIR}"
  cd "${GRAVES_UPSTREAM_DIR:?}"
  step_begin 'clean tree'
  rm -rf duplicacy_paper.pdf images integration_tests
  git status --short
  step_end
  work="$(mktemp -d)"
  proxy="duplicacy-${FILE_VERSION}-goproxy"
  step_begin 'module zip'
  go -C "${MODZIP_DIR}" run . "${MODULE}" "${GO_VERSION}" "$(pwd)" \
    "${work}/${proxy}" "$(git log -1 --format=%cI)"
  step_end
  step_begin 'extra modules'
  go -C "${MODZIP_DIR}" run . extra "${EXTRA_DIR}" "${work}/${proxy}"
  step_end
  step_begin 'consumer check'
  (
    check="$(mktemp -d)"
    trap 'rm -rf "${check}"' EXIT
    mkdir "${check}/consumer"
    cd "${check}/consumer"
    printf 'module consumer.invalid\n\ngo 1.26.0\n\nrequire %s %s\n' "${MODULE}" \
      "${GO_VERSION}" >go.mod
    printf 'package consumer\n\nimport _ "%s/src"\n' "${MODULE}" >consumer.go
    export GOPROXY="file://${work}/${proxy},https://proxy.golang.org,direct"
    export GONOSUMDB='duplicacy.invalid' GOSUMDB='sum.golang.org'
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
  ;;
*)
  echo 'usage: build.sh <prepare|batches|test|bin|gomod>' >&2
  exit 1
  ;;
esac
