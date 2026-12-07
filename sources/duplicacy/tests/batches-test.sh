#!/usr/bin/env bash
set -euo pipefail
exec bash "$(dirname "${BASH_SOURCE[0]}")/../../xray-core/tests/batches-test.sh" \
  duplicacy 4
