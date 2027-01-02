#!/usr/bin/env bash
set -euo pipefail
# cspell:ignore ldflags trimpath goproxy modzip
# cspell:ignore duplicacy gilbertchen xargs GOARCH lzma gomod endgroup GOARM riscv ppc
# cspell:ignore GOFLAGS GOMODCACHE GONOSUMDB GOSUMDB modcacherw modcache qemu aarch
# cspell:ignore urandom sftp logf highwayhash ERASURECODE reread rclone Rclone rustfs
MODULE='duplicacy.invalid/v3'
MODZIP_DIR="${GRAVES_SOURCE_DIR:?}/../../_shared/modzip"
EXTRA_DIR="${GRAVES_SOURCE_DIR:?}/extra-modules"
# The patched rclone module: the GOPROXY archive of its release, downloaded through
# downloads of build.yaml, and the replace that prepare adds, since the patches leave
# go.mod and go.sum intact
RCLONE_PROXY='rclone-1_76_0-p003-goproxy'
RCLONE_REQUIRE='github.com/rclone/rclone@v1.76.0'
RCLONE_REPLACE='github.com/rclone/rclone=rclone.invalid@v1.76.0-p003'
# <GOOS>/<GOARCH> of the release binaries
# shellcheck disable=SC2034 # read by _shared/helpers/batches.sh
PLATFORMS=(
  linux/amd64 linux/arm64 linux/386 linux/arm linux/riscv64 linux/ppc64le
  darwin/amd64 darwin/arm64 windows/amd64 windows/386 freebsd/amd64 freebsd/arm64
)
# Top-level tests of ./src by pack: each tests job runs one pack, and check_src_packs
# fails the job unless every test of go test -list is in exactly one pack, so that a new
# test of upstream or of a patch is not skipped silently. The packs balance the tests jobs
# by the measured time of the tests.
declare -A SRC_PACKS=(
  [p1]='
    TestBackupManager_Backup TestBackupManager_Backup_Cancel
    TestBackupManager_CopySnapshots TestBackupManager_Restore
    TestBackupManager_Restore_Cancel TestPruneMultipleThread
    TestPruneWithRetentionPolicy TestPruneWithRetentionPolicyAndTag TestRateLimit
    TestSnapshotManager_CheckSnapshots TestSnapshotManager_CheckSnapshots_Cancel
    TestSnapshotManager_PruneSnapshots TestSnapshotManager_PruneSnapshots_Cancel
    TestWorkerErrorsPruneFossilize
  '
  [p2]='
    TestBackupManager TestBackupManager_Backup_LogErrors
    TestBackupManager_CopySnapshots_Cancel TestBackupManager_CopySnapshots_LogErrors
    TestBackupManager_Restore_LogErrors TestBackupManager_Restore_PreferencePath
    TestCatchLogException
    TestCatchLogException_Embedding TestChunkBasic TestChunkChecksum TestChunkMaker
    TestChunkOperator TestChunkOperator_DownloadChunk TestChunk_Decrypt TestCleanStorage
    TestCreateRcloneStorage TestCreateStorage TestDependencies_Rclone
    TestDependencies_Embedding TestDownloadConfig TestEntryEncoding TestErrorCause_Rclone
    TestEntryExcludeByAttribute TestEntryList TestEntryOrder TestEntrySort
    TestErasureCoding TestGetPassword TestImportEffects_Rclone TestRcloneDrive_Rclone
    TestRcloneDriveRoot_Rclone TestRcloneDriveMove_Rclone TestBackupCycle_RcloneDrive
    TestRcloneDriveDelete_Rclone TestNativeFossils_Rclone Test_readDriveTokenFile
    TestIsDeletable
    TestListEntries TestMatchPattern TestMetadataChunkNesting TestPersistRestore
    TestPruneAndResurrect TestPruneGhostSnapshots TestPruneMultipleHost
    TestPruneNewSnapshots TestPruneSingleHost TestPruneSingleRepository
    TestPruneWithFossils TestPruneWithInactiveHost TestRcloneStorage_DownloadFile
    TestRcloneStorage_GetFileInfo TestRcloneStorage_IsFastListing
    TestBackupCycle_Rclone TestBackupFaults_Rclone TestRcloneRateLimits_Rclone
    TestCreateStorage_RcloneOptions TestCreateStorage_RcloneSFTP TestRcloneErrors_Rclone
    Test_isRcloneOptionObscured Test_rcloneOptions_Set Test_rcloneOptions_mask
    Test_readRcloneOptions TestRcloneStorage_FossilDirectory TestSaveRcloneToken
    TestFossilDirectoryChange_Rclone Test_saveRcloneTokenToPreferences
    TestSaveRcloneToken_Repositories
    Test_replaceFile Test_replaceFile_AccessList
    TestRcloneStorage_CreateDirectory TestRcloneStorage_DeleteFile
    TestRcloneStorage_ListFiles TestRcloneStorage_MoveFile
    TestRcloneStorage_UploadFile TestRcloneStorage_UploadFile_LeftTemporary
    TestRcloneStorage_UploadFile_LocalReason
    TestRcloneStorage_UploadFile_Retry TestCreateStorage_RcloneS3
    TestRcloneS3Requests_Rclone TestRcloneS3Faults_Rclone
    TestConfigStorage_RcloneS3 TestPruneSnapshots_RcloneS3 TestRcloneS3Region_Rclone
    TestCreateStorage_RcloneSchemes Test_newSwiftConnection Test_readGCSTokenFile
    TestRcloneSwift_Rclone TestRcloneGCS_Rclone TestRcloneAzure_Rclone
    TestRcloneSMB_Rclone TestSFTPLogin_Rclone TestSFTPHostKey_Rclone
    TestSFTPHostKeys_Rclone
    TestSFTPStorage_Rclone TestSFTPConnections_Rclone TestSFTPRename_Rclone
    TestBackupCycle_RcloneSFTP TestSFTPMkdirRace_Rclone TestSFTPMethodOrder_Rclone
    TestSFTPGetFileInfo_Rclone TestSFTPSymlinkRoot_Rclone TestSFTPRefusedContent_Rclone
    TestCreateStorage_RcloneSFTPContext TestRedirectStandardLog TestStorage_Rclone
    TestSavePassword TestSnapshotManager_CheckSnapshots_LogErrors
    TestSnapshotManager_PruneSnapshots_LogErrors TestSnapshot_ListLocalFiles
    TestStandardLog_Embedding TestStorage TestWorkerErrorsBackupChunkUpload
    TestWorkerErrorsBackupFailSnapshot TestWorkerErrorsBackupLocalListing
    TestWorkerErrorsBackupMetadataUpload TestWorkerErrorsBackupRemoteDownload
    TestWorkerErrorsBackupRemoteListing TestWorkerErrorsBackupSnapshotFile
    TestWorkerErrorsBackupSnapshotSequences TestWorkerErrorsBenchmark
    TestWorkerErrorsBenchmarkNoFaults TestWorkerErrorsCheckChunks
    TestWorkerErrorsCheckFiles TestWorkerErrorsChunkOperator
    TestWorkerErrorsCopyChunkDownload TestWorkerErrorsCopyChunkUpload
    TestWorkerErrorsCopyExistingOperator TestWorkerErrorsCopyFailureOrder
    TestWorkerErrorsCopyMetadata TestWorkerErrorsCopyNoFaults
    TestWorkerErrorsCopySnapshotFile TestWorkerErrorsDiff
    TestWorkerErrorsPrintAfterFailure TestWorkerErrorsPruneAfterHistory
    TestWorkerErrorsPruneAfterListing TestWorkerErrorsPruneDownload
    TestWorkerErrorsPruneExclusiveDelete TestWorkerErrorsPruneFossilizeLookup
    TestWorkerErrorsPruneNoFaults TestWorkerErrorsPruneResurrect
    TestWorkerErrorsRecordFirst TestWorkerErrorsRestoreChunkDownload
    TestWorkerErrorsRestoreDropBranches TestWorkerErrorsRestoreDroppedChunk
    TestWorkerErrorsRestoreEarlyReturn TestWorkerErrorsRestoreListing
    TestWorkerErrorsRestorePrefetch Test_logf_Embedding Test_logf_LogErrors
    Test_sftpAuthMethods Test_workerErrors_raise
  '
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
# rclone_proxy unpacks the rclone archive once into GRAVES_DOWNLOADS_DIR, which fetch
# recreates, and points go at it; RCLONE_PROXY_DIR is the unpacked proxy.
rclone_proxy() {
  RCLONE_PROXY_DIR="${GRAVES_DOWNLOADS_DIR:?}/${RCLONE_PROXY}"
  if [[ ! -d "${RCLONE_PROXY_DIR}" ]]; then
    local unpack
    unpack="$(mktemp -d -p "${GRAVES_DOWNLOADS_DIR}")"
    tar -C "${unpack}" -xf "${GRAVES_DOWNLOADS_DIR}/${RCLONE_PROXY}.txz"
    mv -T "${unpack}/${RCLONE_PROXY}" "${RCLONE_PROXY_DIR}"
    rm -rf "${unpack}"
  fi
  # go mod tidy needs go.mod of segmentio/go-env, which proxy.golang.org lacks:
  # extra-modules has it
  GOPROXY="file://${RCLONE_PROXY_DIR},file://${EXTRA_DIR}"
  export GOPROXY="${GOPROXY},https://proxy.golang.org,direct"
  export GONOSUMDB='rclone.invalid'
}
# pick_platforms and check_batches use the PLATFORMS table above.
# shellcheck source=/dev/null
source "${GRAVES_SOURCE_DIR:?}/../../_shared/helpers/batches.sh"
# check_src_packs fails unless the tests of go test -list ./src and the names of
# SRC_PACKS are the same and no name is in two packs.
check_src_packs() {
  local pack name listed
  local -a names
  local -A packs=() seen=()
  for pack in "${!SRC_PACKS[@]}"; do
    read -r -d '' -a names <<<"${SRC_PACKS[${pack}]}" || true
    for name in "${names[@]}"; do
      if [[ -n "${packs[${name}]:-}" ]]; then
        echo "${name} is in the packs ${packs[${name}]} and ${pack}" >&2
        exit 1
      fi
      packs["${name}"]="${pack}"
    done
  done
  listed="$(go test -list '.*' ./src)"
  while IFS= read -r name; do
    if [[ ! "${name}" =~ ^(Test|Benchmark|Example|Fuzz) ]]; then
      continue
    fi
    if [[ -z "${packs[${name}]:-}" ]]; then
      echo "${name} of go test -list ./src is in no pack of SRC_PACKS" >&2
      exit 1
    fi
    seen["${name}"]=1
  done <<<"${listed}"
  for name in "${!packs[@]}"; do
    if [[ -z "${seen[${name}]:-}" ]]; then
      echo "${name} of the pack ${packs[${name}]} is not a test of ./src" >&2
      exit 1
    fi
  done
  echo "${#packs[@]} tests of ./src are in ${#SRC_PACKS[@]} packs once"
}
# pack_regex prints the -run expression of the tests of the pack $1.
pack_regex() {
  local -a names
  read -r -d '' -a names <<<"${SRC_PACKS[$1]}" || true
  local IFS='|'
  echo "^(${names[*]})\$"
}
# fingerprint prints the SHA256 of every chunk and snapshot file of the storage $1.
fingerprint() {
  (cd "$1" && find chunks snapshots -type f -exec sha256sum {} + | sort)
}
# forget_cache makes the next command read every chunk and snapshot file from the storage:
# the cache of the repository $1 has the list of the chunks that check -chunks skips as
# verified and copies of the snapshot files and metadata chunks.
forget_cache() {
  rm -rf "$1/.duplicacy/cache"
}
trap step_fail EXIT
case "${STAGE}" in
prepare)
  cd "${GRAVES_UPSTREAM_DIR:?}"
  step_begin 'rename module'
  go mod edit -module "${MODULE}"
  grep -rlZ --include='*.go' 'github.com/gilbertchen/duplicacy/' . |
    xargs -0 sed -i "s#github.com/gilbertchen/duplicacy/#${MODULE}/#g"
  step_end
  step_begin 'rclone module'
  rclone_proxy
  go mod edit -require="${RCLONE_REQUIRE}" -replace="${RCLONE_REPLACE}"
  go mod tidy
  step_end
  ;;
batches)
  step_begin 'platform batches'
  check_batches "${GRAVES_SOURCE_DIR:?}/build.yaml"
  step_end
  ;;
test)
  pack="${2:-}"
  # An empty key is a bad subscript of an associative array, so it is checked first
  if [[ -z "${pack}" || -z "${SRC_PACKS[${pack}]:-}" ]]; then
    echo "usage: build.sh test <pack>, where the pack is one of: ${!SRC_PACKS[*]}" >&2
    exit 1
  fi
  cd "${GRAVES_UPSTREAM_DIR:?}"
  rclone_proxy
  step_begin 'packs of ./src'
  check_src_packs
  step_end
  step_begin "go test ./src ${pack}"
  go test -count=1 -v -run "$(pack_regex "${pack}")" ./src
  step_end
  ;;
others)
  cd "${GRAVES_UPSTREAM_DIR:?}"
  rclone_proxy
  step_begin 'go test ./src/internal/...'
  go test -count=1 ./src/internal/...
  step_end
  programs="$(mktemp -d)"
  step_begin 'rustfs and duplicacy 3.3.1'
  unzip -q -d "${programs}" \
    "${GRAVES_DOWNLOADS_DIR:?}/rustfs-linux-x86_64-musl-v1.0.7.zip" rustfs
  cp "${GRAVES_DOWNLOADS_DIR}/duplicacy_linux_x64_3.3.1" "${programs}/duplicacy"
  chmod +x "${programs}/rustfs" "${programs}/duplicacy"
  step_end
  step_begin 'go test ./duplicacy'
  # Without the variables the test of the compatibility with 3.3.1 is skipped
  DUPLICACY_TEST_RUSTFS="${programs}/rustfs" \
    DUPLICACY_TEST_UPSTREAM="${programs}/duplicacy" go test -count=1 ./duplicacy
  rm -rf "${programs}"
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
stress)
  cd "${GRAVES_UPSTREAM_DIR:?}"
  rclone_proxy
  # A return of the race in the test of patch 002 hangs a run for 60 s and fails the step
  step_begin 'stress of DownloadChunkPoolLog'
  go test -count=300 \
    -run '^TestSnapshotManager_CheckSnapshots_LogErrors$/^DownloadChunkPoolLog$' ./src
  step_end
  ;;
arm64)
  cd "${GRAVES_UPSTREAM_DIR:?}"
  rclone_proxy
  qemu="${GRAVES_DOWNLOADS_DIR:?}/qemu-aarch64-static"
  chmod +x "${qemu}"
  step_begin 'go test ./src/internal/... on arm64'
  GOARCH=arm64 go test -count=1 -exec "${qemu}" ./src/internal/...
  step_end
  step_begin 'chunk tests of ./src on arm64'
  chunks='TestErasureCoding|TestChunkChecksum|TestChunkBasic|TestChunk_Decrypt'
  chunks+='|TestChunkMaker|TestChunkOperator'
  GOARCH=arm64 go test -count=1 -v -exec "${qemu}" -run "^(${chunks})\$" ./src
  step_end
  work="$(mktemp -d)"
  old="${work}/duplicacy-3.0.1"
  new="${work}/duplicacy"
  step_begin 'go build ./duplicacy for linux/arm64'
  cp "${GRAVES_DOWNLOADS_DIR}/duplicacy_linux_arm64_3.0.1" "${old}"
  chmod +x "${old}"
  CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -o "${new}" ./duplicacy
  step_end
  # The official arm64 binary of 3.0.1 hashes the shards with the wrong table
  step_begin 'storage of duplicacy 3.0.1'
  mkdir "${work}/repository" "${work}/storage"
  for i in 1 2 3; do
    head -c 300000 /dev/urandom >"${work}/repository/file${i}"
  done
  cd "${work}/repository"
  # samba:// makes the local directory cache the snapshot files as a remote storage does
  "${qemu}" "${old}" init -erasure-coding 5:2 arm64 "samba://${work}/storage"
  "${qemu}" "${old}" backup -threads 1
  # The checks below run without the copies of the snapshot files that the backup cached
  forget_cache "${work}/repository"
  step_end
  step_begin 'check -chunks of the 3.0.1 storage'
  before="$(fingerprint "${work}/storage")"
  log="$("${qemu}" "${new}" -log -d check -a -chunks 2>&1)" || {
    echo "${log}"
    exit 1
  }
  warning='was calculated with a wrong version of highwayhash'
  wrong="$(grep -c "${warning}" <<<"${log}" || true)"
  # Decrypt logs this debug entry once for every chunk file with erasure coding
  decoded="$(grep -c 'CHUNK_ERASURECODE Chunk size: ' <<<"${log}" || true)"
  echo "${wrong} warnings of a wrong highwayhash for ${decoded} chunk files read"
  if [[ "${wrong}" -eq 0 || "${wrong}" -ne "${decoded}" ]] ||
    grep -q 'Recovering ' <<<"${log}"; then
    echo "${log}"
    echo 'every chunk file read must log one warning of a wrong highwayhash' >&2
    exit 1
  fi
  if [[ "$(fingerprint "${work}/storage")" != "${before}" ]]; then
    echo 'check -chunks without -rewrite has changed the storage' >&2
    exit 1
  fi
  step_end
  step_begin 'check -chunks -rewrite of the 3.0.1 storage'
  # The cache of the check above is kept: what it has read with a wrong hash must not be
  # skipped by -rewrite
  "${qemu}" "${new}" -log check -a -chunks -rewrite
  after_all="$(fingerprint "${work}/storage")"
  after="$(grep -v '\.fsl$' <<<"${after_all}")"
  # A lost file would also leave no unchanged hash, so the paths are compared first
  paths_before="$(awk '{print $2}' <<<"${before}" | sort)"
  paths_after="$(awk '{print $2}' <<<"${after}" | sort)"
  if [[ "${paths_before}" != "${paths_after}" ]]; then
    diff <(echo "${paths_before}") <(echo "${paths_after}") || true
    echo 'check -chunks -rewrite has added or removed chunk or snapshot files' >&2
    exit 1
  fi
  kept="$(comm -12 <(echo "${before}") <(echo "${after}"))"
  if [[ -n "${kept}" ]]; then
    echo "${kept}"
    echo 'check -chunks -rewrite has not rewritten these files' >&2
    exit 1
  fi
  # Only fossils <path>.fsl of replaced chunk files with their old content may appear
  extra="$(comm -13 <(awk '$2 ~ /^chunks\// {print $0 ".fsl"}' <<<"${before}" | sort) \
    <(grep '\.fsl$' <<<"${after_all}" | sort))"
  if [[ -n "${extra}" ]]; then
    echo "${extra}"
    echo 'check -chunks -rewrite has left fossils that are not old chunk files' >&2
    exit 1
  fi
  step_end
  step_begin 'check -chunks of the rewritten storage'
  forget_cache "${work}/repository"
  log="$("${qemu}" "${new}" -log -d check -a -chunks 2>&1)" || {
    echo "${log}"
    exit 1
  }
  # A corrupted shard is only warned about, such as by Recovering, so any warning fails
  if grep -q ' WARN ' <<<"${log}"; then
    echo "${log}"
    echo 'check -chunks of the rewritten storage has warnings' >&2
    exit 1
  fi
  reread="$(grep -c 'CHUNK_ERASURECODE Chunk size: ' <<<"${log}" || true)"
  echo "${reread} chunk files of the rewritten storage read"
  if [[ "${reread}" -ne "${decoded}" ]]; then
    echo "${log}"
    echo 'check -chunks of the rewritten storage has not read every chunk file' >&2
    exit 1
  fi
  step_end
  cd /
  rm -rf "${work}"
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
  rclone_proxy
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
  rclone_proxy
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
    # go ignores the replace of a dependency, so the consumer repeats it
    go mod edit -require="${RCLONE_REQUIRE}" -replace="${RCLONE_REPLACE}"
    GOPROXY="file://${work}/${proxy},file://${RCLONE_PROXY_DIR}"
    export GOPROXY="${GOPROXY},https://proxy.golang.org,direct"
    export GONOSUMDB='duplicacy.invalid,rclone.invalid' GOSUMDB='sum.golang.org'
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
  echo 'usage: build.sh <prepare|batches|test <pack>|others|stress|arm64|bin|gomod>' >&2
  exit 1
  ;;
esac
