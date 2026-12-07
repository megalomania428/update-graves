#!/usr/bin/env bash
set -euo pipefail
# cspell:ignore mktemp strenv xray duplicacy
# usage: batches-test.sh [<source> <number of bin-N targets>], xray-core 5 by default
name="${1:-xray-core}"
want_batches="${2:-5}"
src="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/${name}"
work="$(mktemp -d -p /var/tmp)"
trap 'rm -rf "${work}"' EXIT
failed=0
comment="# PLATFORMS_LIST='no-such-platform' bash scripts/build.sh bin"
hello="echo hello # PLATFORMS_LIST='linux-amd64'"
sep="echo ok;# PLATFORMS_LIST='x'"
in_bin1='(.targets[] | select(.name == "bin-1") | .steps)'
pick='.steps[] | select(tag == "!!str" and test("PLATFORMS_LIST="))'
step1="(.targets[] | select(.name == \"bin-1\") | ${pick})"
step2="(.targets[] | select(.name == \"bin-2\") | ${pick})"
# run_case <case> <ok|fail> <text of the output> <yq expression> [<step>]
run_case() {
  local dir="${work}/$1" out rc=0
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
run_case comment-one-line ok "${ok}" "${in_bin1} += [strenv(STEP)]" "${comment}"
run_case comment-several-lines ok "${ok}" "${in_bin1} += [strenv(STEP)]" \
  "$(printf '# first\n   # indented\n\n\t%s\n#' "${comment}")"
run_case comment-in-tests ok "${ok}" '.tests.steps += [strenv(STEP)]' "${comment}"
run_case comment-in-other-target ok "${ok}" \
  '.targets += [{"name": "extra", "steps": [strenv(STEP)]}]' "${comment}"
run_case comment-and-command ok "${ok}" \
  "${step1} = \"# note\n\" + ${step1}"
run_case comment-blank-and-command ok "${ok}" \
  "${step1} = \"# note\n\n\" + ${step1}"
run_case blank-and-command ok "${ok}" "${step1} = \"\n\" + ${step1}"
run_case comment-and-echo-bin1 ok "${ok}" "${in_bin1} += [strenv(STEP)]" \
  "$(printf '%s\necho hello' "${comment}")"
run_case comment-and-echo-tests ok "${ok}" '.tests.steps += [strenv(STEP)]' \
  "$(printf '%s\necho hello' "${comment}")"
run_case comment-and-echo-other-target ok "${ok}" \
  '.targets += [{"name": "extra", "steps": [strenv(STEP)]}]' \
  "$(printf '%s\necho hello' "${comment}")"
run_case command-and-other-comment ok "${ok}" "${step1} += strenv(STEP)" \
  "$(printf '\n%s' "${comment}")"
run_case comment-and-extra-command fail "${form}" "${in_bin1} += [strenv(STEP)]" \
  "$(printf '%s\nPLATFORMS_LIST=%s bash scripts/build.sh bin && true' \
    "${comment}" "'linux-amd64'")"
run_case command-and-comment ok "${ok}" "${step1} += strenv(STEP)" \
  ' # note'
run_case echo-comment-list-bin1 ok "${ok}" "${in_bin1} += [strenv(STEP)]" "${hello}"
run_case echo-comment-list-tests ok "${ok}" '.tests.steps += [strenv(STEP)]' \
  "${hello}"
run_case echo-comment-list-other-target ok "${ok}" \
  '.targets += [{"name": "extra", "steps": [strenv(STEP)]}]' "${hello}"
run_case hash-line-in-list fail 'unknown platform #linux-386' \
  "${step1} |= sub(\"(PLATFORMS_LIST=.)\"; \"\$1\n#linux-386\n\")"
run_case hash-in-double-quotes fail "${form}" "${in_bin1} += [strenv(STEP)]" \
  "echo \"a # b\" && PLATFORMS_LIST='linux-amd64' bash scripts/build.sh bin"
run_case hash-line-in-double-quotes fail "${form}" \
  "${in_bin1} += [strenv(STEP)]" \
  "$(printf 'echo "a\n#PLATFORMS_LIST=%s\nb"' "'linux-amd64'")"
run_case separator-comment-bin1 ok "${ok}" "${in_bin1} += [strenv(STEP)]" "${sep}"
run_case separator-comment-tests ok "${ok}" '.tests.steps += [strenv(STEP)]' \
  "${sep}"
run_case separator-comment-other-target ok "${ok}" \
  '.targets += [{"name": "extra", "steps": [strenv(STEP)]}]' "${sep}"
for mark in '&' '|' '(' ')' '<' '>'; do
  run_case "separator-${mark}-comment" ok "${ok}" '.tests.steps += [strenv(STEP)]' \
    "echo ok${mark}# PLATFORMS_LIST='x'"
done
run_case hash-inside-word fail "${form}" '.tests.steps += [strenv(STEP)]' \
  "echo a#PLATFORMS_LIST='linux-amd64'"
run_case step-bool ok "${ok}" "${in_bin1} += [true]"
run_case step-number ok "${ok}" "${in_bin1} += [1]"
run_case step-null ok "${ok}" "${in_bin1} += [null]"
run_case step-null-tests ok "${ok}" '.tests.steps += [null]'
run_case step-scalars-other-target ok "${ok}" \
  '.targets += [{"name": "extra", "steps": [true, 1.5, null]}]'
first_gap="(PLATFORMS_LIST='[^' ]+) "
run_case newline-in-list ok "${ok}" \
  "${step1} |= sub(\"${first_gap}\"; \"\$1\n\")"
run_case literal-lf-in-list fail 'literal <LF>' \
  "${step1} |= sub(\"${first_gap}\"; \"\$1<LF>\")"
run_case only-step-commented fail 'bin-1 needs exactly one PLATFORMS_LIST step, found 0' \
  "${step1} = strenv(STEP)" "${comment}"
run_case duplicate-platform fail 'is in 2 batches instead of one' \
  "${step2} = ${step1}"
run_case missing-platform fail 'is in 0 batches instead of one' \
  'del(.targets[] | select(.name == "bin-2"))'
run_case double-quotes fail "${form}" "${in_bin1} += [strenv(STEP)]" \
  'PLATFORMS_LIST="linux-amd64" bash scripts/build.sh bin'
run_case extra-command fail "${form}" "${in_bin1} += [strenv(STEP)]" \
  "PLATFORMS_LIST='linux-amd64' bash scripts/build.sh bin && true"
exit "${failed}"
