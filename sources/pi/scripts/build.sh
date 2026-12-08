#!/usr/bin/env bash
set -euo pipefail
# cspell:ignore earendil esbuild NOSYSTEM shrinkwrap vitest USERCONFIG GLOBALCONFIG
STAGE="${1:-}"
usage() {
  echo "usage: $0 test|npm" >&2
  exit 1
}
case "${STAGE}" in
test | npm) ;;
*) usage ;;
esac
cd "${GRAVES_UPSTREAM_DIR:?}"
upstream_dir="${PWD}"
# The package keeps the plain upstream version: pi-web peers and pi-subagents need it.
version="${GRAVES_VERSION:?}"
version="${version%%-*}"
package_version="$(node -p 'require("./packages/coding-agent/package.json").version')"
if [[ "${package_version}" != "${version}" ]]; then
  echo "packages/coding-agent is ${package_version}, build.yaml gives ${version}" >&2
  exit 1
fi
# npm view @earendil-works/pi-ai@0.85.1 dist.integrity; update together with the ref.
PI_AI_INTEGRITY='sha512-+VgVIJDkDO2efYJKEEqvPTH4zmnIaXdAppGbO+vKFA9qy5PdhFiAe'
PI_AI_INTEGRITY+='nuFAkU+oiCSfOC4dMHDyrjdQeL4ZoC5CQ=='
work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT
# The model data generators need network sources, so the data comes from the
# published pi-ai of the same version.
mkdir "${work}/pi-ai"
data_tarball="$(cd "${work}" && npm pack "@earendil-works/pi-ai@${version}" | tail -n1)"
integrity="$(node -e '
  const data = require("fs").readFileSync(process.argv[1]);
  const hash = require("crypto").createHash("sha512").update(data);
  console.log("sha512-" + hash.digest("base64"));
' "${work}/${data_tarball}")"
if [[ "${integrity}" != "${PI_AI_INTEGRITY}" ]]; then
  echo "${data_tarball}: integrity ${integrity}, expected ${PI_AI_INTEGRITY}" >&2
  exit 1
fi
tar -xzf "${work}/${data_tarball}" -C "${work}/pi-ai" --strip-components=1
rm -rf packages/ai/src/providers/data
cp -a "${work}/pi-ai/dist/providers/data" packages/ai/src/providers/data
npm ci
npm run build:offline
case "${STAGE}" in
test)
  # Like upstream test.sh: no API keys, auth.json, local LLM probes or git config.
  test_root="${work}/test"
  mkdir -p "${test_root}/home/.config" "${test_root}/tmp" "${test_root}/cache/npm"
  touch "${test_root}/npmrc" "${test_root}/npmrc-global"
  test_env=(
    "PATH=${PATH}"
    "HOME=${test_root}/home"
    "TMPDIR=${test_root}/tmp"
    "TMP=${test_root}/tmp"
    "TEMP=${test_root}/tmp"
    "XDG_CONFIG_HOME=${test_root}/home/.config"
    "XDG_CACHE_HOME=${test_root}/cache"
    'LANG=C'
    'LC_ALL=C'
    'TZ=UTC'
    'GIT_CONFIG_NOSYSTEM=1'
    'GIT_CONFIG_GLOBAL=/dev/null'
    'GIT_CONFIG_SYSTEM=/dev/null'
    'GIT_TERMINAL_PROMPT=0'
    "NPM_CONFIG_USERCONFIG=${test_root}/npmrc"
    "NPM_CONFIG_GLOBALCONFIG=${test_root}/npmrc-global"
    "NPM_CONFIG_CACHE=${test_root}/cache/npm"
    'PI_NO_LOCAL_LLM=1'
    'AWS_EC2_METADATA_DISABLED=true'
  )
  for name in CI GITHUB_ACTIONS; do
    [[ -z "${!name-}" ]] || test_env+=("${name}=${!name}")
  done
  env -i "${test_env[@]}" npm run test:scripts
  # The coding-agent tests need fd and rg, which the image lacks, and 18 of them fail
  # as root. npm run check is skipped too: biome runs with --write and edits the tree.
  env -i "${test_env[@]}" npm test --workspace packages/ai --workspace packages/agent
  ;;
npm)
  mkdir -p "${GRAVES_OUT_DIR:?}"
  packs="${work}/packs"
  stage="${work}/stage"
  mkdir -p "${packs}" "${stage}"
  for dir in chord telemetry ai tui agent coding-agent; do
    (cd "packages/${dir}" &&
      npm pack --ignore-scripts --pack-destination "${packs}" >/dev/null)
  done
  tar -xzf "${packs}/earendil-works-pi-coding-agent-${version}.tgz" -C "${stage}" \
    --strip-components=1
  cd "${stage}"
  # npm ci checks devDependencies against the shrinkwrap, which lists only runtime
  # packages; the shrinkwrap itself stays the upstream file.
  npm pkg delete devDependencies
  npm ci --omit=dev --ignore-scripts
  for name in chord pi-telemetry pi-ai pi-tui pi-agent-core; do
    rm -rf "node_modules/@earendil-works/${name}"
    mkdir "node_modules/@earendil-works/${name}"
    tar -xzf "${packs}/earendil-works-${name}-${version}.tgz" --strip-components=1 \
      -C "node_modules/@earendil-works/${name}"
  done
  diff -r "${upstream_dir}/packages/ai/dist" node_modules/@earendil-works/pi-ai/dist
  cmp "${upstream_dir}/packages/coding-agent/npm-shrinkwrap.json" npm-shrinkwrap.json
  if grep -q '"file:' npm-shrinkwrap.json; then
    echo 'npm-shrinkwrap.json refers to local files' >&2
    exit 1
  fi
  # npm ignores the shrinkwrap of a tarball installed by URL, so the bundle pins
  # every runtime dependency.
  node -e '
    const fs = require("fs");
    const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
    const deps = { ...pkg.dependencies, ...pkg.optionalDependencies };
    pkg.bundleDependencies = Object.keys(deps);
    fs.writeFileSync("package.json", JSON.stringify(pkg, null, 2) + "\n");
  '
  # npm pack prints the created file name on stdout and the listing on stderr.
  tarball="$(npm pack --ignore-scripts --pack-destination "${GRAVES_OUT_DIR}" | tail -n1)"
  mv -v "${GRAVES_OUT_DIR}/${tarball}" "${GRAVES_OUT_DIR}/pi-${GRAVES_FILE_VERSION:?}.tgz"
  ;;
esac
