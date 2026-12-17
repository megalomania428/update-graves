#!/usr/bin/env bash
set -euo pipefail
# cspell:ignore goproxy modzip gomod endgroup failpoint failpoints bsonutil wcwrapper
# cspell:ignore dumprestore mongodump mongoexport mongorestore GOFLAGS GOMODCACHE
# cspell:ignore GONOSUMDB GOSUMDB modcacherw modcache gssapi toollog
MODULE='mongo-tools.invalid'
UPSTREAM_MODULE='github.com/mongodb/mongo-tools'
MODZIP_DIR="${GRAVES_SOURCE_DIR:?}/../../_shared/modzip"
TOOLLOG_DIR="${GRAVES_SOURCE_DIR:?}/scripts/toollog"
# mongodump, mongoexport and mongorestore and the packages of the module they import:
# their unit tests need no server
TEST_PACKAGES=(
  ./common ./common/util ./common/json ./common/bsonutil ./common/db ./common/db/dsc
  ./common/log ./common/failpoint ./common/password ./common/wcwrapper
  ./common/options ./common/intents ./common/archive ./common/auth
  ./common/dumprestore ./common/text ./common/progress ./common/idx ./common/txn
  ./mongodump ./mongoexport ./mongorestore ./mongorestore/ns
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
trap step_fail EXIT
# jscpd:ignore-end
case "${STAGE}" in
prepare)
  step_begin 'upstream commit'
  git -C "${GRAVES_UPSTREAM_DIR:?}" log -1 --format='%H %cI'
  step_end
  # The calls of the global logger move to the logger of the instance, see README.md
  step_begin 'logger of the instance'
  go -C "${TOOLLOG_DIR}" run . -w "${GRAVES_UPSTREAM_DIR:?}"
  step_end
  ;;
test)
  step_begin 'toollog vet and tests'
  go -C "${TOOLLOG_DIR}" vet ./...
  go -C "${TOOLLOG_DIR}" test -count=1 ./...
  step_end
  cd "${GRAVES_UPSTREAM_DIR:?}"
  # Both runs of the unit tests below check the moved calls of mongodump
  cp "${TOOLLOG_DIR}/testdata/graves_log_test.go" mongodump/graves_log_test.go
  step_begin 'go build ./...'
  go build ./...
  step_end
  # Upstream selects its tests by build tags: the tests with a server have other tags
  step_begin 'go test -tags unit'
  go test -count=1 -tags unit "${TEST_PACKAGES[@]}"
  step_end
  # The tags of the upstream release without gssapi, which needs cgo and Kerberos;
  # failpoints also enables the tests of common/failpoint
  step_begin 'go test -tags unit,failpoints'
  go test -count=1 -tags unit,failpoints "${TEST_PACKAGES[@]}"
  step_end
  ;;
gomod)
  OUT_DIR="${GRAVES_OUT_DIR:?}"
  FILE_VERSION="${GRAVES_FILE_VERSION:?}"
  # The module path has no /v100, so Go accepts only v0 and v1: the release 100.20.1-p000
  # becomes v0.100.20-1.p000, and a draft keeps its .dev.<run>.<attempt> suffix
  version_re='^([0-9]+)\.([0-9]+)\.([0-9]+)-(p[0-9]+.*)$'
  if [[ ! "${GRAVES_VERSION:?}" =~ ${version_re} ]]; then
    echo "::error::unexpected release version ${GRAVES_VERSION}"
    exit 1
  fi
  m=("${BASH_REMATCH[@]}")
  GO_VERSION="v0.${m[1]}.${m[2]}-${m[3]}.${m[4]}"
  mkdir -p "${OUT_DIR}"
  cd "${GRAVES_UPSTREAM_DIR:?}"
  # Upstream tags have no v, so the module replaces the pseudo-version of the commit
  commit="$(git rev-parse HEAD)"
  stamp="$(TZ=UTC git log -1 --date=format-local:%Y%m%d%H%M%S --format=%cd)"
  UPSTREAM_VERSION="v0.0.0-${stamp}-${commit:0:12}"
  # jscpd:ignore-start
  step_begin 'upstream go.mod and go.sum'
  if ! git diff --exit-code HEAD -- go.mod go.sum; then
    echo '::error::the patches or this script changed go.mod or go.sum of upstream'
    exit 1
  fi
  # git diff hides end-of-line changes that .gitattributes normalizes
  for name in go.mod go.sum; do
    if ! cmp -s <(git show "HEAD:${name}") "${name}"; then
      echo '::error::the patches or this script changed go.mod or go.sum of upstream'
      exit 1
    fi
  done
  step_end
  # The test step of the same tree copied the test of the logger here: the module has
  # no such file
  rm -f mongodump/graves_log_test.go
  work="$(mktemp -d)"
  proxy="mongo-tools-${FILE_VERSION}-goproxy"
  step_begin 'module zip'
  echo "${MODULE} ${GO_VERSION} replaces ${UPSTREAM_MODULE} ${UPSTREAM_VERSION}"
  go -C "${MODZIP_DIR}" run . "${MODULE}" "${GO_VERSION}" "$(pwd)" \
    "${work}/${proxy}" "$(git log -1 --format=%cI)"
  step_end
  step_begin 'consumer check'
  (
    check="$(mktemp -d)"
    trap 'rm -rf "${check}"' EXIT
    mkdir "${check}/consumer"
    cd "${check}/consumer"
    printf 'module consumer.invalid\n\ngo 1.26.8\n\nrequire %s %s\n\n' \
      "${UPSTREAM_MODULE}" "${UPSTREAM_VERSION}" >go.mod
    printf 'replace %s => %s %s\n' "${UPSTREAM_MODULE}" "${MODULE}" "${GO_VERSION}" \
      >>go.mod
    printf 'package consumer\n\nimport _ "%s/mongodump"\n' "${UPSTREAM_MODULE}" \
      >consumer.go
    export GOPROXY="file://${work}/${proxy},https://proxy.golang.org,direct"
    export GONOSUMDB="${MODULE}" GOSUMDB='sum.golang.org'
    export GOFLAGS="${GOFLAGS:-} -mod=mod -modcacherw" GOMODCACHE="${check}/modcache"
    go mod tidy
    go build ./...
    # The h1: hashes of the module and of its go.mod in the go.sum of a consumer
    hashes="$(awk -v m="${MODULE}" -v v="${GO_VERSION}" \
      '$1 == m && ($2 == v || $2 == v "/go.mod")' go.sum)"
    echo "${hashes}"
    if [[ "$(grep -c ' h1:' <<<"${hashes}")" != 2 ]]; then
      echo '::error::go.sum of the consumer lacks the hashes of the module'
      exit 1
    fi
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
  echo 'usage: build.sh <prepare|test|gomod>' >&2
  exit 1
  ;;
esac
