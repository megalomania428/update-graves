#!/usr/bin/env bash
# cspell:ignore sessiond
set -euo pipefail
# The second step of the tests job, after bash scripts/build.sh test: the opt-in tests
# of patch 002 on pi-web and Pi from GRAVES_DEPS_DIR. Every step runs in a new
# container, so the script prepares its whole environment itself.
fail() {
  echo "web-e2e.sh: $*" >&2
  exit 1
}
upstream="${GRAVES_UPSTREAM_DIR:-}"
deps="${GRAVES_DEPS_DIR:-}"
[[ -n "${upstream}" ]] || fail 'GRAVES_UPSTREAM_DIR is not set'
[[ -n "${deps}" ]] || fail 'GRAVES_DEPS_DIR is not set: the tests job declares no deps'
# Absolute paths survive the changes of the working directory below; with CDPATH set,
# cd would print the directory too.
unset CDPATH
upstream="$(cd "${upstream}" && pwd)" ||
  fail "no upstream directory ${GRAVES_UPSTREAM_DIR}"
deps="$(cd "${deps}" && pwd)" || fail "no dependency directory ${GRAVES_DEPS_DIR}"
# PI_SUBAGENTS_* switches of the caller would change what the tests below run.
mapfile -t inherited < <(compgen -e PI_SUBAGENTS_ || true)
for name in "${inherited[@]}"; do
  unset "${name}"
done
[[ -d "${upstream}/node_modules" ]] ||
  fail "no ${upstream}/node_modules: run npm ci there first, as build.sh test does"
# Prints the only file of a dependency directory matching the glob: with several the
# tests could run on a stale tarball.
tarball() {
  local dir="${deps}/$1" found=()
  [[ -d "${dir}" ]] || fail "no ${dir}: GRAVES_DEPS_DIR lacks the $1 dependency"
  mapfile -t found < <(find "${dir}" -maxdepth 1 -type f -name "$2" | sort)
  [[ "${#found[@]}" -eq 1 ]] || fail "expected one $2 in ${dir}, found ${#found[@]}"
  printf '%s\n' "${found[0]}"
}
web_tgz="$(tarball pi-web/npm 'pi-web-*.tgz')"
pi_tgz="$(tarball pi/npm 'pi-*.tgz')"
tar -tzf "${pi_tgz}" >/dev/null || fail "cannot read the tarball ${pi_tgz}"
# The image may configure git (commit signing) and break the git fixtures of the tests.
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT
# Prints a field of the package.json of a bundled dependency of the Pi tarball, empty
# when the tarball lacks the package.
bundled() {
  { tar -xOzf "${pi_tgz}" "package/node_modules/$1/package.json" 2>/dev/null || true; } |
    node -e '
let text = "";
process.stdin.on("data", (chunk) => (text += chunk));
process.stdin.on("end", () => console.log(text ? JSON.parse(text)[process.argv[1]] : ""));
' "$2"
}
pi_ai_version="$(bundled @earendil-works/pi-ai version)"
[[ -n "${pi_ai_version}" ]] || fail "no @earendil-works/pi-ai bundled in ${pi_tgz}"
echo '== install pi-web and Pi =='
# One prefix with the packages, as users install them: the Pi of the pi recipe
# satisfies the peer dependency of pi-web, so npm takes no Pi from the registry. Other
# peers npm takes from the registry at their latest versions, so pi-ai, which the
# pi-web server imports, is pinned to the version of the Pi tarball.
mkdir "${work}/prefix"
(
  cd "${work}/prefix"
  npm init -y >/dev/null
  npm add --no-audit --no-fund "${web_tgz}" "${pi_tgz}" \
    "@earendil-works/pi-ai@${pi_ai_version}"
)
web_root="${work}/prefix/node_modules/@raven428/pi-web"
for file in dist/server/sessiond.js dist/server/index.js; do
  [[ -f "${web_root}/${file}" ]] || fail "no ${file} in ${web_root}"
done
# Prints the root of the package $3 (by default $2) as a module of the directory $1
# resolves the specifier $2 at run time: an ESM evaluation resolves bare specifiers
# from the working directory. The root is the nearest directory above the resolved
# file whose package.json names the package.
resolve_root() {
  (cd "$1" && node --input-type=module -e '
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const [specifier, name = specifier] = process.argv.slice(1);
let dir = path.dirname(fileURLToPath(import.meta.resolve(specifier)));
for (;;) {
  const manifest = path.join(dir, "package.json");
  if (existsSync(manifest) && JSON.parse(readFileSync(manifest, "utf8")).name === name) {
    break;
  }
  if (path.dirname(dir) === dir) {
    throw new Error("no package.json of " + name + " above the resolved entry point");
  }
  dir = path.dirname(dir);
}
console.log(dir);
' "${@:2}") || fail "pi-web does not resolve $2 from $1"
}
version_of() {
  node -p 'require(process.argv[1]).version' "$1/package.json"
}
pi_root="$(resolve_root "${web_root}/dist/server" @earendil-works/pi-coding-agent)"
pi_version="$(version_of "${pi_root}")"
for file in package.json dist/core/agent-session.js; do
  tar -xOzf "${pi_tgz}" "package/${file}" >"${work}/expected" ||
    fail "no package/${file} in ${pi_tgz}"
  [[ -f "${pi_root}/${file}" ]] ||
    fail "pi-web runs Pi ${pi_version} of ${pi_root}, it has no ${file}"
  cmp -s "${work}/expected" "${pi_root}/${file}" ||
    fail "pi-web runs Pi ${pi_version} of ${pi_root}, its ${file} differs from ${pi_tgz}"
done
echo "pi-web ${web_root} runs Pi ${pi_version} of ${pi_root} from ${pi_tgz}"
# Every specifier of the scope that a module of the pi-web server imports or requires,
# with any subpath, is resolved from the directory of that module: Pi must be the one
# checked above, other packages must match the copies bundled with Pi. The TypeScript
# parser of the upstream tree reads whole modules into syntax trees, so a specifier on
# another line or after a comment counts, and text in a comment, a string or a regular
# expression does not.
node -e '
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const [upstream, server] = process.argv.slice(1);
const ts = createRequire(path.join(upstream, "package.json"))("typescript");
const found = new Set();
// Calls a function on every node of the syntax tree under node.
const visit = (node, check) => {
  check(node);
  ts.forEachChild(node, (child) => {
    visit(child, check);
  });
};
// The require functions of a module: require itself and createRequire() results, also
// of createRequire imported under another name. isRequire(callee) tells whether a call
// of callee loads a module.
const requireFunctions = (source) => {
  const factories = new Set(["createRequire"]);
  visit(source, (node) => {
    if (ts.isImportSpecifier(node)) {
      if ((node.propertyName ?? node.name).text === "createRequire") {
        factories.add(node.name.text);
      }
    }
  });
  const isFactoryCall = (node) =>
    ts.isCallExpression(node) &&
    ((ts.isIdentifier(node.expression) && factories.has(node.expression.text)) ||
      (ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "createRequire"));
  const names = new Set(["require"]);
  visit(source, (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      if (node.initializer && isFactoryCall(node.initializer)) {
        names.add(node.name.text);
      }
    }
  });
  return (callee) =>
    (ts.isIdentifier(callee) && names.has(callee.text)) || isFactoryCall(callee);
};
// Adds the module specifiers of import and export declarations, import() and calls of
// the require functions.
const collect = (node, isRequire, out) => {
  if (
    (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
    node.moduleSpecifier &&
    ts.isStringLiteralLike(node.moduleSpecifier)
  ) {
    out.push(node.moduleSpecifier.text);
  } else if (
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      isRequire(node.expression)) &&
    node.arguments.length > 0 &&
    ts.isStringLiteralLike(node.arguments[0])
  ) {
    out.push(node.arguments[0].text);
  }
  ts.forEachChild(node, (child) => {
    collect(child, isRequire, out);
  });
  return out;
};
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(file);
    } else if (/\.[cm]?js$/.test(entry.name)) {
      const text = fs.readFileSync(file, "utf8");
      const kind = ts.ScriptKind.JS;
      const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, kind);
      // A module that does not parse could hide its imports.
      const [error] = source.parseDiagnostics ?? [];
      if (error) {
        const message = ts.flattenDiagnosticMessageText(error.messageText, " ");
        throw new Error(file + ": " + message);
      }
      const isRequire = requireFunctions(source);
      for (const specifier of collect(source, isRequire, [])) {
        if (specifier.startsWith("@earendil-works/")) {
          found.add(dir + "\t" + specifier);
        }
      }
    }
  }
};
walk(server);
for (const line of [...found].sort()) {
  console.log(line);
}
' "${upstream}" "${web_root}/dist/server" >"${work}/specifiers" ||
  fail "cannot scan the modules of ${web_root}/dist/server"
imported=()
while IFS=$'\t' read -r dir specifier; do
  name="$(cut -d/ -f1-2 <<<"${specifier}")"
  imported+=("${name}")
  root="$(resolve_root "${dir}" "${specifier}" "${name}")"
  if [[ "${name}" == @earendil-works/pi-coding-agent ]]; then
    [[ "${root}" == "${pi_root}" ]] ||
      fail "pi-web resolves ${specifier} from ${dir} to ${root}, not to ${pi_root}"
    continue
  fi
  version="$(version_of "${root}")"
  expected="$(bundled "${name}" version)"
  [[ -n "${expected}" ]] || fail "pi-web resolves ${specifier} from ${dir} to \
${name} ${version} of ${root}, ${pi_tgz} does not bundle ${name}"
  [[ "${version}" == "${expected}" ]] || fail "pi-web resolves ${specifier} from \
${dir} to ${name} ${version} of ${root}, ${pi_tgz} bundles ${expected}"
  echo "pi-web resolves ${specifier} from ${dir} to ${name} ${version} of ${root}"
done <"${work}/specifiers"
# Peers that npm installed but the pi-web server does not import are only reported.
for manifest in "${work}/prefix/node_modules/@earendil-works/"*/package.json; do
  [[ -f "${manifest}" ]] || continue
  name="@earendil-works/$(basename "$(dirname "${manifest}")")"
  [[ " ${imported[*]} " != *" ${name} "* ]] || continue
  echo "not imported by pi-web: ${name} $(version_of "$(dirname "${manifest}")")"
done
# node --test exits with 0 when tests skip, so the TAP summary proves that they ran.
run_tests() {
  local title="$1" tap="${work}/$2.tap" rc=0 summary count
  shift 2
  echo "== ${title} =="
  node --test-reporter=spec --test-reporter-destination=stdout --test-reporter=tap \
    "--test-reporter-destination=${tap}" "$@" || rc=$?
  summary="$(grep -E '^# (tests|pass|fail|cancelled|skipped|todo) [0-9]+$' "${tap}" |
    paste -sd ' ' || true)"
  [[ "${rc}" -eq 0 ]] || fail "${title}: node --test exited with ${rc}: ${summary}"
  for count in fail cancelled skipped todo; do
    grep -qx "# ${count} 0" "${tap}" ||
      fail "${title}: the TAP summary lacks '# ${count} 0': ${summary}"
  done
  grep -qE '^# pass [1-9][0-9]*$' "${tap}" || fail "${title}: no test passed: ${summary}"
}
cd "${upstream}"
e2e_tests=(test/integration/web-pi-web-e2e.test.ts)
native_tests=(
  test/integration/web-companion-native.test.ts
  test/integration/web-companion-compaction-native.test.ts
  test/integration/web-request-lifecycle-native.test.ts
  test/integration/nested-async-wait.test.ts
)
# node --test silently drops a missing file while another one of the list exists.
for file in "${e2e_tests[@]}" "${native_tests[@]}"; do
  [[ -f "${file}" ]] || fail "no ${file} in ${upstream}: the test list is stale"
done
# A test file that reads the variables of the runs below must be in the lists.
mapfile -t gated < <(grep -rlE --include='*.test.ts' \
  'PI_SUBAGENTS_(NATIVE_PI_ROOT|PI_WEB_ROOT)' test | sort)
for file in "${gated[@]}"; do
  [[ " ${e2e_tests[*]} ${native_tests[*]} " == *" ${file} "* ]] ||
    fail "${file} reads PI_SUBAGENTS_NATIVE_PI_ROOT or PI_SUBAGENTS_PI_WEB_ROOT" \
      "but is not in the test list"
done
PI_SUBAGENTS_PI_WEB_ROOT="${web_root}" run_tests 'pi-web e2e' e2e \
  --experimental-strip-types --import ./test/support/register-loader.mjs \
  --test "${e2e_tests[@]}"
NODE_DISABLE_COMPILE_CACHE=1 PI_SUBAGENTS_NATIVE_PI_ROOT="${pi_root}" \
  run_tests 'native Pi' native --experimental-strip-types \
  --import ./test/support/isolated-temp-root.mjs \
  --import ./test/support/native-peer-loader.mjs --test "${native_tests[@]}"
