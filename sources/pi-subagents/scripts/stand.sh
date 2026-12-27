#!/usr/bin/env bash
set -euo pipefail
# cspell:ignore CONTAINERFILE
# The stand of pi-subagents, see «Stand» in README.md. It runs on the runner, outside
# the image of the tests section: the tests-stand-<k> jobs of build.yaml call it with
# --batch k/N, by hand it needs GRAVES_UPSTREAM_DIR and GRAVES_DEPS_DIR.
#   bash scripts/stand.sh [--batch k/N] [--record] [file or directory under stand/]...
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=/dev/null
source "${here%/sources/*}/_shared/stand/lib.sh"
# shellcheck disable=SC2034 # read by _shared/stand/lib.sh
STAND_NAME='stand-pi-subagents'
# tmux drives the interactive Pi of the terminal scenarios; the image has none.
# shellcheck disable=SC2034 # read by _shared/stand/lib.sh
STAND_CONTAINERFILE='FROM ghcr.io/megalomania428/node-builder:latest
RUN apt-get update -o Acquire::Retries=3 \
  && apt-get install -y --no-install-recommends -o Acquire::Retries=3 tmux \
  && apt-get clean && rm -rf /var/lib/apt/lists/*'
# The scenarios load pi-subagents from the patched upstream tree of the job, the way
# the tests do, and pi-web and Pi from one prefix of the dependency tarballs.
# shellcheck disable=SC2154 # stand_* are set by stand_main of _shared/stand/lib.sh
stand_prepare() {
  local web pi prefix="${stand_work}/prefix"
  web="$(stand_tarball "${stand_deps}/pi-web/npm" 'pi-web-*.tgz')"
  pi="$(stand_tarball "${stand_deps}/pi/npm" 'pi-*.tgz')"
  # shellcheck disable=SC2016 # expanded by the shell of the container
  stand_upstream_script '
    mkdir -p "$1"
    cd "$1"
    npm init -y >/dev/null
    npm add --no-audit --no-fund "$2" "$3"' "${prefix}" "${web}" "${pi}"
  # shellcheck disable=SC2034 # read by _shared/stand/lib.sh
  STAND_SCENARIO_ENV=(
    -e "STAND_WEB_ROOT=${prefix}/node_modules/@raven428/pi-web"
    -e "STAND_PI_ROOT=${prefix}/node_modules/@earendil-works/pi-coding-agent"
    -e "STAND_PACKAGE=${stand_upstream}"
  )
}
stand_main "${here}" "$@"
