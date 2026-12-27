#!/usr/bin/env bash
set -euo pipefail
# cspell:ignore CONTAINERFILE
# The stand of pi-web, see «Stand» in README.md. It runs on the runner, outside the
# image of the tests section: the tests-stand-<k> jobs of build.yaml call it with
# --batch k/N, by hand it needs GRAVES_UPSTREAM_DIR and GRAVES_DEPS_DIR.
#   bash scripts/stand.sh [--batch k/N] [--record] [file or directory under stand/]...
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=/dev/null
source "${here%/sources/*}/_shared/stand/lib.sh"
# shellcheck disable=SC2034 # read by _shared/stand/lib.sh
STAND_NAME='stand-pi-web'
# The scenarios drive pi-web in Chromium through Playwright, which the image lacks.
# stand/image/package-lock.json pins it, the browser comes from that Playwright, and
# the scenarios resolve playwright through /node_modules.
# shellcheck disable=SC2034 # read by _shared/stand/lib.sh
STAND_CONTEXT="${here}/stand/image"
# shellcheck disable=SC2034 # read by _shared/stand/lib.sh
STAND_CONTAINERFILE='FROM ghcr.io/megalomania428/node-builder:latest
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/playwright/browsers
COPY package.json package-lock.json /opt/playwright/
RUN npm ci --prefix /opt/playwright --no-audit --no-fund \
  && /opt/playwright/node_modules/.bin/playwright install --with-deps chromium \
  && ln -s /opt/playwright/node_modules /node_modules \
  && apt-get clean && rm -rf /var/lib/apt/lists/*'
# A browser per scenario needs more of the runner than a Pi process.
# shellcheck disable=SC2034 # read by _shared/stand/lib.sh
STAND_JOBS="${STAND_JOBS:-2}"
# pi-web is built from the patched upstream tree of the job on the Pi of the pi/npm
# dependency, as the tests job builds it.
# shellcheck disable=SC2154 # stand_* are set by stand_main of _shared/stand/lib.sh
stand_prepare() {
  local pi
  pi="$(stand_tarball "${stand_deps}/pi/npm" 'pi-*.tgz')"
  # shellcheck disable=SC2016 # expanded by the shell of the container
  stand_upstream_script '
    npm install --no-save --ignore-scripts --no-audit --no-fund "$1"
    npm run build' "${pi}"
  # shellcheck disable=SC2034 # read by _shared/stand/lib.sh
  STAND_SCENARIO_ENV=(-e "STAND_WEB_ROOT=${stand_upstream}")
}
stand_main "${here}" "$@"
