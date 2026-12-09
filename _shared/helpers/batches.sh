#!/usr/bin/env bash
# Batch functions of xray-core, duplicacy and rclone: their scripts/build.sh sources
# this file after its PLATFORMS table, whose entries start with the platform name.
# pick_platforms sets SELECTED to the PLATFORMS entries named in the space-separated
# list $1, in its order; an empty list, an unknown name or a repeat is an error.
pick_platforms() {
  local name entry found
  local -a names
  local -A seen=()
  # A list folded or written over several lines keeps every name.
  read -r -a names <<<"${1//$'\n'/ }"
  if [[ "${#names[@]}" -eq 0 ]]; then
    echo 'the platform list is empty' >&2
    exit 1
  fi
  SELECTED=()
  for name in "${names[@]}"; do
    if [[ -n "${seen[${name}]:-}" ]]; then
      echo "platform ${name} is listed twice" >&2
      exit 1
    fi
    seen["${name}"]=1
    found=''
    for entry in "${PLATFORMS[@]}"; do
      if [[ "${entry%% *}" == "${name}" ]]; then
        found="${entry}"
        break
      fi
    done
    if [[ -z "${found}" ]]; then
      echo "unknown platform ${name}" >&2
      exit 1
    fi
    SELECTED+=("${found}")
  done
}
# check_batches fails unless every bin-N target of the recipe $1 ends with its only
# PLATFORMS_LIST step of the form PLATFORMS_LIST='<platforms>' bash scripts/build.sh bin,
# no other step names PLATFORMS_LIST, and the lists name every platform once.
check_batches() {
  local table name step entry platform
  local -i found batches=0
  local -a fields steps
  local -A count=()
  local pattern="^ ?PLATFORMS_LIST='([^']*)' bash scripts/build\.sh bin ?\$"
  # yq of the runner image parses YAML like graves does, aliases included. Every run of
  # spaces, tabs and line breaks in a step becomes one space; nothing else is changed.
  table="$(yq --yaml-fix-merge-anchor-to-spec=true -r 'explode(.) |
    ([.tests // {}] + .targets)[] | [.name // "tests"] +
    [(.steps // [])[] | to_string | sub("[ \t\n]+"; " ")] | join("\t")' "$1")"
  while IFS=$'\t' read -r -a fields; do
    name="${fields[0]}"
    steps=("${fields[@]:1}")
    found=0
    for step in "${steps[@]}"; do
      if [[ "${step}" != *PLATFORMS_LIST* ]]; then
        continue
      fi
      if [[ ! "${name}" =~ ^bin-[0-9]+$ || ! "${step}" =~ ${pattern} ]]; then
        echo "$1: ${name}: only a bin-N step of the form" \
          "PLATFORMS_LIST='<platforms>' bash scripts/build.sh bin may set it" >&2
        exit 1
      fi
      found+=1
      pick_platforms "${BASH_REMATCH[1]}"
      for entry in "${SELECTED[@]}"; do
        platform="${entry%% *}"
        count["${platform}"]=$((${count[${platform}]:-0} + 1))
      done
    done
    if [[ "${name}" =~ ^bin-[0-9]+$ ]]; then
      if [[ "${found}" -ne 1 ]]; then
        echo "$1: ${name} needs exactly one PLATFORMS_LIST step, found ${found}" >&2
        exit 1
      fi
      if [[ "${steps[-1]}" != *PLATFORMS_LIST* ]]; then
        echo "$1: ${name}: the PLATFORMS_LIST step must be the last one" >&2
        exit 1
      fi
    fi
    batches+=found
  done <<<"${table}"
  for entry in "${PLATFORMS[@]}"; do
    platform="${entry%% *}"
    if [[ "${count[${platform}]:-0}" -ne 1 ]]; then
      echo "${platform} is in ${count[${platform}]:-0} batches instead of one" >&2
      exit 1
    fi
  done
  echo "${batches} batches cover all ${#PLATFORMS[@]} platforms once"
}
