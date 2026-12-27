#!/usr/bin/env bash
set -euo pipefail
# cspell:ignore mktemp
# A failed scenario prints its log as soon as it ends and a hung one ends at the default
# STAND_TIMEOUT of 300 s, so a job cut at its own limit still shows both.
lib="$(cd "$(dirname "${BASH_SOURCE[0]}")/../stand" && pwd)/lib.sh"
work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT
mkdir -p "${work}/bin" "${work}/stand/runs"
# The last argument of podman run is the scenario file, whose name sets its behavior.
cat >"${work}/bin/podman" <<'STUB'
#!/usr/bin/env bash
[[ "$1" == 'run' ]] || exit 0
case "${!#}" in
fail.test.ts)
  echo 'the log of the failed scenario'
  exit 1
  ;;
hang.test.ts)
  echo 'the log of the hung scenario'
  exec sleep 600
  ;;
esac
echo "unexpected scenario: ${!#}" >&2
exit 2
STUB
# The stub of timeout records the limit that the library asks for and runs the scenario
# with a short one, so the default limit is checked without waiting for it.
cat >"${work}/bin/timeout" <<STUB
#!/usr/bin/env bash
echo "\$2" >>'${work}/limits'
exec '$(command -v timeout)' "\$1" 2 "\${@:3}"
STUB
chmod +x "${work}/bin/podman" "${work}/bin/timeout"
export PATH="${work}/bin:${PATH}"
unset STAND_TIMEOUT
# shellcheck source=/dev/null
source "${lib}"
# shellcheck disable=SC2034 # read by stand_scenario of lib.sh
{
  STAND_NAME=stand-lib-test
  STAND_ROOT="${work}"
  STAND_DIR="${work}"
  STAND_SCENARIO_ENV=()
  stand_image=none
  stand_work="${work}/stand"
}
for item in 'fail 1 failed' 'hang 124 hung'; do
  read -r name rc kind <<<"${item}"
  out="${work}/${name}.out"
  start="$(date +%s)"
  stand_scenario "${name}.test.ts" "${name}" >"${out}"
  [[ "$(($(date +%s) - start))" -lt 30 ]]
  grep -Eqx "FAIL ${name}\.test\.ts [0-9]+ s rc=${rc}, log:" "${out}"
  grep -Fqx "the log of the ${kind} scenario" "${out}"
  echo "PASS: ${name}"
done
[[ "$(sort -u "${work}/limits")" == 300 ]]
echo 'PASS: default limit'
