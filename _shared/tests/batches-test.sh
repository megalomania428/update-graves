#!/usr/bin/env bash
set -euo pipefail
# cspell:ignore mktemp strenv xray duplicacy
# usage: batches-test.sh <source> <number of bin-N targets>, e.g. xray-core 5
name="${1:?usage: batches-test.sh <source> <number of bin-N targets>}"
want_batches="${2:?usage: batches-test.sh <source> <number of bin-N targets>}"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
src="${root}/sources/${name}"
work="$(mktemp -d -p /var/tmp)"
trap 'rm -rf "${work}"' EXIT
# Cases are recipes under ${work}/sources, so their scripts find _shared as in the repo.
ln -s "${root}/_shared" "${work}/_shared"
failed=0
in_bin1='(.targets[] | select(.name == "bin-1") | .steps)'
pick='.steps[] | select(tag == "!!str" and test("PLATFORMS_LIST="))'
step1="(.targets[] | select(.name == \"bin-1\") | ${pick})"
step2="(.targets[] | select(.name == \"bin-2\") | ${pick})"
# run_case <case> <ok|fail> <text of the output> <yq expression> [<step>]
run_case() {
  local dir="${work}/sources/$1" out rc=0
  mkdir -p "${dir}"
  cp "${src}/build.yaml" "${dir}/build.yaml"
  if [[ -n "$4" ]]; then
    STEP="${5:-}" yq -i "$4" "${dir}/build.yaml"
  fi
  out="$(GRAVES_SOURCE_DIR="${dir}" bash "${src}/scripts/build.sh" batches 2>&1)" ||
    rc=$?
  if [[ "$2" == 'ok' && "${rc}" -eq 0 && "${out}" == *"$3"* ]] ||
    [[ "$2" == 'fail' && "${rc}" -ne 0 && "${out}" == *"$3"* ]]; then
    echo "PASS: ${name} $1"
  else
    echo "FAIL: ${name} $1 (rc=${rc}, expected $2 with '$3')"
    echo "${out}"
    failed=1
  fi
}
ok="${want_batches} batches cover all"
form='only a bin-N step of the form'
run_case current ok "${ok}" ''
run_case duplicate-platform fail 'is in 2 batches instead of one' \
  "${step2} = ${step1}"
run_case missing-platform fail 'is in 0 batches instead of one' \
  'del(.targets[] | select(.name == "bin-2"))'
run_case unknown-platform fail 'unknown platform no-such-platform' \
  "${step1} |= sub(\"(PLATFORMS_LIST=.)\"; \"\${1}no-such-platform \")"
run_case empty-list fail 'the platform list is empty' "${step1} = strenv(STEP)" \
  "PLATFORMS_LIST='' bash scripts/build.sh bin"
run_case no-list fail 'bin-1 needs exactly one PLATFORMS_LIST step, found 0' \
  "${step1} = strenv(STEP)" 'echo hello'
run_case two-lists fail 'bin-1 needs exactly one PLATFORMS_LIST step, found 2' \
  "${in_bin1} |= . + [.[-1]]"
run_case list-not-last fail 'bin-1: the PLATFORMS_LIST step must be the last one' \
  "${in_bin1} += [strenv(STEP)]" 'echo done'
run_case double-quotes fail "${form}" "${step1} |= sub(\"'\"; \"\\\"\")"
run_case extra-command fail "${form}" "${step1} += strenv(STEP)" ' && true'
run_case list-in-tests fail "tests: ${form}" '.tests.steps += [strenv(STEP)]' \
  "PLATFORMS_LIST='linux-amd64' bash scripts/build.sh bin"
run_case list-in-other-target fail "extra: ${form}" \
  '.targets += [{"name": "extra", "steps": [strenv(STEP)]}]' \
  "PLATFORMS_LIST='linux-amd64' bash scripts/build.sh bin"
first_gap="(PLATFORMS_LIST='[^' ]+) "
run_case newline-in-list ok "${ok}" \
  "${step1} |= sub(\"${first_gap}\"; \"\$1\n\n\")"
exit "${failed}"
