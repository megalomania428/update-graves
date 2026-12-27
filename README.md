# Update graves

<!-- cspell:ignore LZMA pipefail GOTOOLCHAIN GOPATH GOPROXY duplicacy unpadded PKCS subagents xray userns creatordate -->
<!-- markdownlint-disable MD013 -->

A declarative application builder for upstream projects with local patches. Go handles source selection, cloning, patching, build steps, packaging, GitHub Releases and optional Telegram posts. Adding an application usually requires only a new `sources/<name>/build.yaml`, documentation, patches and scripts; Go changes are needed only for new builder features, such as commit SHA pins, explicit release versions and zero-padded patch numbers.

## Layout

- `sources/<name>/build.yaml` – upstream ref or release asset, patch number, optional release version and patch width, optional tests job, targets with downloads, secrets, variables and time limits, and release destinations.
- `sources/<name>/README.md` – application and patch descriptions used for release notes.
- `sources/<name>/patches/` and `scripts/` – application-specific implementation.
- `_shared/` – optional shared assets each consuming recipe declares:
  - `_shared/_all/prepare.sh` installs packages common to all builds;
  - `_shared/helpers/batches.sh` holds the batch functions of `xray-core`, `duplicacy` and `rclone`;
  - `_shared/helpers/apk-signing.sh` aligns and signs the APKs of `happ` and `neo-backup`;
  - `_shared/helpers/podman-host.sh` prepares rootless podman on the runner for `donut` and the stands;
  - `_shared/stand/` runs the stands of `pi-subagents` and `pi-web` in containers, see «Stands of recipes» in `AGENTS.md`;
  - `_shared/modzip/` is the Go program that writes the file-based GOPROXY of `duplicacy`, `rclone` and `mongo-tools`.
- `golang/cmd/graves/` – the `prepare`, `fetch`, `deps`, `build`, `upload` and `telegram` commands.
- `.graves/` – ignored upstream clone or release asset, target downloads, published assets, release notes and the `github-actions` checkout with the release notes extensions.
  - `deps` and `deps-work` hold the results and the work directories of the tests job dependencies.

The first recipes build opencode CLI and Electron desktop for Linux/Windows x64, the patched `@raven428/pi-web` npm tarball with the `@raven428/pi2lc` LibreChat export tarball in its release, the patched `@raven428/pi-subagents` npm tarball, the `@earendil-works/pi-coding-agent` npm tarball built from source with bundled dependencies, and `duplicacy` CLI binaries with a file-based GOPROXY of its Go module.

The `happ` Android APK with neutralized traps is rebuilt from a private release asset and published only to the private `megalomania428/update-bunker` repository. The `donut` Tauri desktop application is built as a Windows x64 installer, a Windows x64 portable archive and a Linux x64 AppImage, cross-built in local Podman images and published only to the same private repository.

Patched `xray-core` binaries for 34 platforms and patched `rclone` CLI binaries for 45 platforms with a file-based GOPROXY of its Go module are published to this repository, and so is a file-based GOPROXY of the `mongo-tools` Go module, built without binaries. Heavy application builds run only in the build workflow.

The `neo-backup` Android APK is built from the upstream sources, signed with the own key and published to this repository.

## Recipe schema

Paths in a target are relative to `sources/<name>`. A ref must be a tag or branch accepted by `git clone --branch`, or a full lowercase 40-character commit SHA, which also requires `upstream.version`. A ref of 7 to 39 hex characters is rejected as a short SHA and a 40-character hex ref with capitals as a non-lowercase SHA, so tags or branches such as `1234567` cannot be used. Unknown YAML fields are errors. Instead of `url` and `ref`, `upstream.release` pins one release asset and then requires `upstream.version`, while targets of such a recipe cannot have `patches`. A release asset in `upstream.release` and in target `downloads` has `repo` as `owner/name` of any owner, `tag`, `asset` – a file name without path separators – and `sha256` of 64 lowercase hex characters; both parts of `repo` consist of letters, digits, `.`, `_` and `-` and are not `.` or `..`, and `tag` consists of letters, digits, `.`, `_`, `+` and `-` and starts with a letter or digit, because both go unescaped into GitHub API paths.

```yaml
---
upstream:
  url: https://github.com/owner/repo.git
  # A tag, a branch or a full 40-character lowercase commit SHA.
  ref: v1.2.3
  # Or, instead of url and ref, one release asset; then version is required.
  # release:
  #   repo: owner/private-sources
  #   tag: sources-app
  #   asset: app-1_2_3.apk
  #   sha256: <64 lowercase hex characters>
  # Optional X.Y.Z release version used instead of the ref; required for a SHA.
  version: 1.2.3
  # Required local patch number of this recipe.
  patch: 0
  # Optional zero-padding width of the patch number, from 1 to 9.
  patch_width: 3
# Optional paths or globs, only under _shared/ at the repository root.
shared: [_shared/_all/prepare.sh, _shared/helpers/*.sh]
release:
  # Optional; an empty or absent list defaults to self only.
  targets:
    - type: self
    - type: repo
      repo: private-releases
    - type: telegram
      chat: "@channel"
  # Unicode characters, header included; default 4096, must exceed 200.
  notes_limit: 4096
# Optional tests job run before the targets: target fields without name, secrets and vars, plus deps.
# A tag build does not run it.
tests:
  patches: [patches/common]
  cache:
    paths: ["~/go/pkg/mod", "~/.cache/go-build"]
    key_files: ["scripts/**"]
  # Optional targets of other recipes that the tests job needs, results in GRAVES_DEPS_DIR.
  # assets are file name globs, optional for a recipe with a single target.
  deps:
    - { source: pi, target: npm }
    - { source: pi-web, target: npm, assets: ["pi-web-*.tgz"] }
  steps:
    - bash scripts/build.sh test
  # Optional more tests jobs, run in parallel with the tests job as tests-<name>.
  # runner, timeout and image default to the section, the rest is shared from it;
  # host: true runs the steps on the runner without the image of the section.
  jobs:
    - name: stand-1
      host: true
      timeout: 12
      steps:
        - bash scripts/stand.sh --batch 1/2
targets:
  - name: linux
    # Optional; defaults to ubuntu-24.04.
    runner: ubuntu-24.04
    # Optional job limit in minutes, from 1 to 360; defaults to 22.
    timeout: 22
    # Optional; without an image, steps run directly on the runner.
    image: ""
    # Optional; directories applied in order, files sorted by name.
    patches: [patches/common, patches/linux]
    # Optional release assets downloaded into GRAVES_DOWNLOADS_DIR, unique names.
    downloads:
      - repo: owner/tools
        tag: v1.0.0
        asset: tool.jar
        sha256: <64 lowercase hex characters>
    # Optional names of non-empty repository secrets and variables for the steps.
    secrets: [APK_SIGNING_KEY]
    vars: [APK_SIGNING_CERT]
    # Optional; no partial restore keys and no automatic npm cache.
    cache:
      paths: ["~/.cache/electron", ".graves/upstream/packages/desktop"]
      key_files: ["scripts/**", "patches/common/**", "patches/linux/**"]
    steps:
      - bash ../../_shared/_all/prepare.sh
      - bash scripts/build.sh
```

Target names must match `[a-z0-9][a-z0-9_-]*` and be unique. At least one target and step are required, `upstream.patch` is a required non-negative integer, `upstream.patch_width` is from 1 to 9 and must fit the patch number, `upstream.version` is `X.Y.Z` without `v` and leading zeros, and patch paths cannot escape the source root. Secret and variable names match `[A-Z][A-Z0-9_]*`, cannot start with `GRAVES_` or `GITHUB_` and are unique within a target, as are download asset names. Recipes declare no artifacts: every regular file a target leaves in `GRAVES_OUT_DIR` is published as is. An empty output directory and any non-regular entry are errors, while a file name without the version only logs a warning. Steps own all renaming and archiving, so bare Linux binaries use `.txz` with `tar` and `xz -T0 -9e` and Windows binaries use `.7z` with LZMA2 at maximum compression, both carrying the version on the archive and on the entry inside it. No separate SHA256SUMS are generated.

Cache keys include the application, target, upstream ref or release tag, the first 16 hex characters of SHA256 over sorted unique paths of `build.yaml` and matching `key_files`, NUL separators and contents, and the pin that fetch writes to its `sha` output: the upstream commit SHA, so a moved branch never restores stale sources, or the SHA256 of the release asset. `key_files` supports recursive `**` and flattens nested sequences in order, so an item `*alias` extends an anchored list of another target, while a list containing itself is an error; cache paths are passed as a multiline string to Actions. Fetch happens before restoring the exact cache key.

The key of a tests job with `deps` also hashes the files and symbolic links of `sources/<source>/` and of the `shared` paths of every dependency, but not the shift of its upstream branch and not a re-release of its tag without a recipe change. Relative `tests.cache.paths` of such a job are literal paths that stay inside the repository and do not overlap `.graves/deps`, because the cache is restored after the dependencies are built.

The optional `tests` section describes the tests job of the recipe with the target fields `runner`, `image`, `patches`, `downloads`, `cache`, `steps`, `timeout` and `deps`; `name`, `secrets` and `vars` are errors there. The job runs with `GRAVES_TARGET=tests`, so no target can be named `tests`, gets no `GRAVES_OUT_DIR` and publishes nothing.

The optional list `tests.jobs` adds more tests jobs to the recipe, for example batches of a long test suite. Every item runs as the job `tests-<name>` with `GRAVES_TARGET=tests-<name>` in parallel with the job `tests`, and the builds wait for all of them. An item:

- needs a `name` that matches `[a-z0-9][a-z0-9_-]*` and is unique in the list, and its own non-empty `steps`;
- may set `runner`, `timeout` and `image`, which default to the values of the section;
- may set `host: true` to run its steps on the runner without any image, since an omitted or empty `image` keeps the image of the section; `host: true` with a non-empty `image` is an error;
- shares `patches`, `deps`, `downloads` and `cache` of the section, so these keys are errors in an item, as are `secrets`, `vars`, `jobs` and unknown keys.

No target name starts with `tests-`, and no dependency names such a job. Every tests job runs on its own runner: it fetches the upstream with the shared patches, downloads or builds the dependencies by itself, gets no `GRAVES_OUT_DIR` and publishes nothing.

How the tests are split between the jobs and what runs in parallel inside a job is up to the recipe. A recipe script that compares `GRAVES_TARGET` with `tests` has to treat every `tests-<name>` the same way before the recipe gets `tests.jobs`, for example with `[[ ${GRAVES_TARGET} == tests || ${GRAVES_TARGET} == tests-* ]]`.

A pull request and a manual run start the tests jobs before the targets, a tag starts none of them: the tag is set after the pull request whose tests jobs have passed, so `prepare` gives the recipe of a tag `has_tests` false and `tests` null, as a recipe without the section has.

The cache of a pull request lives in its `refs/pull/N/merge` scope, which a tag cannot read, so a target of a tag restores the cache key of the tests job only if a cache with that key is available to the tag, for example one saved on the default branch.

The tests section can declare `deps`: targets of other recipes that the tests job needs, each with `source` (a recipe directory), `target` (not `tests`) and optional `assets` globs of file names. A dependency needs an existing recipe other than the recipe itself and an existing target, appears once, and needs `assets` when its recipe has several targets. Its `secrets` and `vars` are allowed and reach only the `build dependencies` step.

For each dependency graves chooses between downloading the assets of its target from the latest release of the recipe and building the target as a draft. The latest release belongs to the newest `<source>-v*` tag by `creatordate` that is owned by the recipe and has a published release with assets, searched in `self` first and then in the `repo` destinations in the declared order; any GitHub API error except a missing release fails `fetch`.

The release is downloaded when the tag commit resolves, `sources/<source>/` and its `shared` paths are unchanged from it to `HEAD`, and the release has assets that match `assets`, each with a SHA256 `digest` that the download must match. The decision and its reason are logged for every dependency.

The target is built as a draft in `.graves/deps-work/<source>/<target>` when there is no tag, no published release with assets or no readable tag list, the tag commit does not resolve, the recipe or its `shared` paths changed, or no glob of `assets` matched.

`fetch` fails on a GitHub API error, an asset without a `sha256` `digest` or with an unsafe name, a part of the `assets` globs that matched nothing, and a SHA256 that differs from the digest.

The `happ` and `neo-backup` recipes write their signing key into `RUNNER_TEMP` through `_shared/helpers/apk-signing.sh`, so the helper must move to the work directory before either recipe is declared as a dependency.

`fetch` only reads the network: it decides, downloads, or fetches the upstream and `downloads` of a draft build. The `deps` command in the step `build dependencies` builds the prepared dependencies one after another, moves the output files that match `assets` into `GRAVES_DEPS_DIR/<source>/<target>` and removes every work directory. A recipe with secrets must not write them outside its own work directory.

`timeout` limits the tests job and every build job in minutes, from 1 to 360, and defaults to 22. With `deps` the limit of every tests job is its `timeout` plus the `timeout` of every dependency target, at most 360.

The tests job restores and saves its cache under the `tests` key, and every job of `tests.jobs` restores and saves the cache of the section under its own `tests-<name>` key. A target without its own `cache` in a recipe whose tests job has one only restores the key of the tests job and never saves it, so a batch of the application starts from what the tests job compiled when a cache with that key is available to the run, which on a tag means one saved outside the pull request, for example on the default branch; a target with its own `cache` restores and saves it as before.

A recipe can split its build into batches: targets `bin-1`, `bin-2` and so on, each building a part of the platforms and uploading only its own assets, so the assets of the application are the union of its batches.

`xray-core`, `duplicacy` and `rclone` name the platforms of a batch in the last step of its `bin-N` target, written exactly as `PLATFORMS_LIST='<platforms>' bash scripts/build.sh bin`, where any run of spaces and line breaks counts as one space. Their scripts source `pick_platforms` and `check_batches` from `_shared/helpers/batches.sh`, which these recipes declare in `shared:`.

Their tests job fails unless every `bin-N` target ends with exactly one such step, no other step mentions `PLATFORMS_LIST`, comments included, and the lists together name every platform of `scripts/build.sh` exactly once.

## Build step environment

Each step runs as `bash -euo pipefail -c <command>` from the absolute source directory, inheriting the builder's environment. An `image` runs the same command in Podman with host networking, the repository mounted at the same absolute path, `GRAVES_*` values and configured proxy variables. Secrets and variables declared by the target must be non-empty before the first step; a container receives them as `-e <name>`, so their values never appear in Podman arguments.

- `GRAVES_NAME` – application directory name.
- `GRAVES_TARGET` – target name, `tests` in the tests job or `tests-<name>` in a job of `tests.jobs`.
- `GRAVES_SOURCE_DIR` – absolute `sources/<name>` directory.
- `GRAVES_UPSTREAM_DIR` – absolute `.graves/upstream`: the clone with patches or the directory of the release asset.
- `GRAVES_UPSTREAM_ASSET` – absolute path of the downloaded `upstream.release` asset, set only for such a recipe.
- `GRAVES_DOWNLOADS_DIR` – absolute `.graves/downloads` with the target `downloads`, recreated empty by every fetch.
- `GRAVES_DEPS_DIR` – absolute `.graves/deps` with a `<source>/<target>` directory per dependency, set only in tests jobs with `deps`; downloaded and built results lie alike.
- `GRAVES_OUT_DIR` – absolute `.graves/out`, where steps place outputs; not set in tests jobs.
- `GRAVES_UPSTREAM_REF` – the ref from `build.yaml`, or the tag of `upstream.release`.
- `GRAVES_MODE` – `release` or `draft`.
- `GRAVES_TAG` – release tag, empty in draft builds.
- `GRAVES_VERSION` – `<upstream.version or upstream ref without v>-p<patch zero-padded to patch_width>`, plus `.dev.<run>.<attempt>` in drafts.
- `GRAVES_FILE_VERSION` – `GRAVES_VERSION` with dots and slashes replaced by underscores, for file names.
- `GRAVES_RUN` – `<GITHUB_RUN_NUMBER>.<GITHUB_RUN_ATTEMPT>`, locally `0.0`.

Versions come only from the recipe: `upstream.version`, or else `upstream.ref` without its leading `v`, plus `-p<upstream.patch>` zero-padded to `upstream.patch_width` digits when it is set, so `v1.202609.0` with `patch: 1` releases `1.202609.0-p1`, `version: 3.3.0` with `patch: 1` and `patch_width: 3` releases `3.3.0-p001`, and drafts build `1.202609.0-p1.dev.<run>.<attempt>`. Without `patch_width` the number stays unpadded, so `p7` still sorts after `p6` in recipes released before the field existed. The tag is only a label: it does not choose or validate the upstream ref, it does not set the version, and it need not be on master. Steps embed `GRAVES_VERSION` inside the build and `GRAVES_FILE_VERSION` in file names.

## Releases and drafts

A pushed `<name>-<label>` tag releases only that application, with one matrix job per target, and the release title is the tag itself. The build workflow reacts to every `*-*` tag, existing source names are matched by the `<name>-` prefix and the longest match wins, so a tag whose prefix matches no recipe fails `prepare` instead of being ignored. Release versions still come from `build.yaml` and never from the tag, so bump `upstream.ref`, `upstream.version`, `upstream.patch` or `upstream.patch_width` in the same pull request as the tag. A recipe with `upstream.release` takes its version only from `upstream.version`, `upstream.patch` and `upstream.patch_width`, so a changed release asset also needs a combination of `upstream.version` and `upstream.patch` that no earlier release of the recipe used.

When a pull request changes an application's upstream ref or release asset, version, patch number or patch width in `build.yaml` or its patches, update that application's `TAG4REL` below in the same pull request.

- `donut`:

  ```bash
  git checkout master && git pull; TAG4REL='donut-v0.35.5p006'
  git tag -fm $(git branch --sho) ${TAG4REL} && git push --force origin ${TAG4REL}
  ```

- `duplicacy`:

  ```bash
  git checkout master && git pull; TAG4REL='duplicacy-v3.3.0p003'
  git tag -fm $(git branch --sho) ${TAG4REL} && git push --force origin ${TAG4REL}
  ```

- `happ`:

  ```bash
  git checkout master && git pull; TAG4REL='happ-v3.18.1p001'
  git tag -fm $(git branch --sho) ${TAG4REL} && git push --force origin ${TAG4REL}
  ```

- `mongo-tools`:

  ```bash
  git checkout master && git pull; TAG4REL='mongo-tools-v100.20.1p002'
  git tag -fm $(git branch --sho) ${TAG4REL} && git push --force origin ${TAG4REL}
  ```

- `neo-backup`:

  ```bash
  git checkout master && git pull; TAG4REL='neo-backup-v8.4.0-1p000'
  git tag -fm $(git branch --sho) ${TAG4REL} && git push --force origin ${TAG4REL}
  ```

- `opencode`:

  ```bash
  git checkout master && git pull; TAG4REL='opencode-v1.15.13p0'
  git tag -fm $(git branch --sho) ${TAG4REL} && git push --force origin ${TAG4REL}
  ```

- `pi`:

  ```bash
  git checkout master && git pull; TAG4REL='pi-v0.85.1p004'
  git tag -fm $(git branch --sho) ${TAG4REL} && git push --force origin ${TAG4REL}
  ```

- `pi-subagents`:

  ```bash
  git checkout master && git pull; TAG4REL='pi-subagents-v0.69.0p011'
  git tag -fm $(git branch --sho) ${TAG4REL} && git push --force origin ${TAG4REL}
  ```

- `pi-web`:

  ```bash
  git checkout master && git pull; TAG4REL='pi-web-v1.202609.0p025'
  git tag -fm $(git branch --sho) ${TAG4REL} && git push --force origin ${TAG4REL}
  ```

- `rclone`:

  ```bash
  git checkout master && git pull; TAG4REL='rclone-v1.76.0p003'
  git tag -fm $(git branch --sho) ${TAG4REL} && git push --force origin ${TAG4REL}
  ```

- `xray-core`:

  ```bash
  git checkout master && git pull; TAG4REL='xray-core-v24.11.11p001'
  git tag -fm $(git branch --sho) ${TAG4REL} && git push --force origin ${TAG4REL}
  ```

Internal pull requests build only applications changed under `sources/<name>/` or their declared shared assets, and applications whose `tests.deps` name a recipe changed under `sources/<source>/` or in its declared shared assets, using `git diff --name-only origin/<base>...HEAD`. Deleted recipes are skipped, but a deleted dependency still selects its dependents, and dependencies are not transitive.

A `**` in `shared` crosses `/`. A change only to common Go/workflow code builds nothing.

Manual workflow `build` accepts a `sources` input containing space- or comma-separated names and builds a draft. Branch pushes never build applications. Fork/dependabot pull requests run neither builds nor repository checks. The repository test schedule runs tests and linters, never application rebuilds.

Draft builds share the `v999` draft of the current repository, except a recipe without `self` and with at least one `repo` destination: its draft is created and filled in the first such repository.

`prepare` creates one draft per destination repository of the selected recipes and passes its ID and repository to every build entry of the matrix as `release_id` and `release_repo`, and upload checks that the repository of its entry is the draft destination of the recipe.

Identical asset names are replaced, while unrelated and older assets remain until manually removed. An upload that fails with a network error, a timeout, a rate limit or a 5xx is retried up to three times, and every retry replaces the partially uploaded asset. A pause requested by GitHub is not capped by the retry count, so an upload may wait until the job times out.

Drafts never publish to Telegram. Each successful matrix job uploads its own artifacts; a job that fails before the upload uploads nothing, other successful jobs remain published and the workflow stays red. A failed upload is not rolled back: files uploaded earlier remain, and the last one may be left partial. Release notes do not add a partial-build notice.

The build workflow runs `prepare`, then one call of `.github/workflows/pipeline.yaml` per selected application from a matrix, then `telegram`.

A call runs the tests jobs of its application as one matrix, when the recipe has a tests section and the build is not one of a tag: each job runs `fetch`, the step `build dependencies` (`graves deps`, which does nothing without `deps`) and its tests; only after all of them succeed the matrix of the application's build jobs; without tests the builds start at once.

A failed tests job skips only the builds of its own application, and secrets reach the call through `secrets: inherit`.

## Destinations and secrets

Tagged release destinations are any combination of `self`, `repo` (a repository name under the current owner) and `telegram`. A telegram-only release is supported. Prepare generates notes and creates/updates all GitHub destinations before the matrix; a final job posts the notes and successful assets to Telegram, even after partial matrix failure.

- `GITHUB_TOKEN` – current-repository GitHub write token, exposed to graves as `GH_TOKEN`.
- `RELEASES_TOKEN` – fine-grained PAT with `Contents: Read and write` on each external repository, passed only to the `prepare`, `fetch` and `upload` steps: it creates and fills external releases and drafts, downloads release assets of private repositories and raises API limits for public ones. External releases keep the same tag and use the destination's default branch when creating that tag.
- `TELEGRAM_BOT_TOKEN` – bot token; the bot must be a channel administrator with permission to post.
- `LLM_API_URL`, `LLM_API_MDL2PI`, `LLM_API_KEY` – exposed as `LLM_URL`, `LLM_NAME`, `LLM_KEY` to the notes generator.
- `SEARCH_MCP_URL`, `SEARCH_MCP_KEY`, `FETCH_MCP_URL`, `FETCH_MCP_KEY` – optional search/fetch endpoints. A server with a missing URL or key is excluded.
- `APK_SIGNING_KEY` – secret with the one-line base64 of the PKCS#8 DER signing key of `happ` and `neo-backup`.
- `APK_SIGNING_CERT` – repository variable with the PEM certificate of that key.

Target `secrets` and `vars` reach only the `build and package` step and only for matrix entries that declare them: the workflow passes each supported name as `NAME: ${{ contains(matrix.secrets, 'NAME') && secrets.NAME || '' }}`, or with `matrix.vars` and `vars.NAME` for a variable. A new name is added to that step in the same way, without `toJSON(secrets)` or `secrets[...]`.

The secrets and vars of dependency targets reach only the `build dependencies` step of every tests job, through `matrix.secrets` and `matrix.vars` of its entry of the tests matrix, so a new name is added to both steps. A dependency build sees only the names its target declares, and its work directory is removed before the next build. What a recipe writes into its `out` lands in `GRAVES_DEPS_DIR` and is visible to the tests.

Dependencies read releases with `RELEASES_TOKEN`, which stays in the `prepare`, `fetch` and `upload` steps. Outside GitHub Actions an empty token switches to anonymous reading of public repositories with a log line; in Actions an empty token with `deps` fails `fetch`.

LLM notes run `pi -p` in `ghcr.io/megalomania428/review-pi_dev:latest` with the default pi tools and the MCP gateway without warm-up. The repository root is mounted at `/workspace/repo`, the context directory at `/workspace/notes` and an empty output directory at `/workspace/out`, all writable: `--userns=keep-id` maps the runner user to the image user, and `GIT_CONFIG_*` variables mark the repository as a safe directory for Git.

The context directory holds the application README/recipe, applied patch copies with their repository paths, `changes.diff` and `changes.log` since the previous application tag and, when available, upstream history between refs. Only `app.md`, `patches.md` and the logs are attached; the message names both tag commits, and the model studies the diff and patches with its tools. A first release names one commit and invents no comparison.

The model writes the notes with its `write` tool to `/workspace/out/notes.md`, and its final text answer is not used. The file is deleted before every call and read after it whatever the exit code; a missing, empty, non-regular or oversized file fails the call.

Values of the variables from the fixed `secretNames` list in `golang/internal/notes/notes.go` are replaced with `REDACTED` in the notes: `GH_TOKEN`, `RELEASES_TOKEN`, the `LLM_*` keys, URL and name, `SEARCH_MCP_*`, `FETCH_MCP_*` and `TELEGRAM_BOT_TOKEN`. A new secret must be added to that list.

The container stdout and stderr go to the stdout of `graves prepare` while the model works; outside Actions this live log precedes the selection outputs. The live log is not redacted: in CI, GitHub masks the values the workflow takes from `secrets.*`, and `::stop-commands::` with a random token keeps the model output from running workflow commands such as step outputs.

`NOTES_EXTENSIONS` names the `review-pi_dev` directory of `megalomania428/github-actions`; a relative path starts at the repository root. Its `log.ts` and `retry.ts` are mounted read-only at `/opt/notes/` and loaded by `-e /opt/notes/log.ts -e /opt/notes/retry.ts` in this order, because `log.ts` prints the notices of `retry.ts`. Only `log.ts` puts the prompt, reasoning, answers and tool calls into the live log.

`retry.ts` repeats failed LLM requests inside the session, so `settings.json` gets `retry.enabled: false`, `retry.provider.maxRetries: 0` and `llmRetries` from `LLM_RETRIES`, the budget of retry delays in seconds: 111 by default, 0 disables these retries. A missing extension file or an invalid `LLM_RETRIES` uses the fallback notes.

The `prepare` job checks out `github-actions` at `master` into `.graves/github-actions` and passes that path. Without `NOTES_EXTENSIONS`, for example locally, pi runs without the extensions and with its own retry settings.

The notes are in English, and only after that replacement their length is checked against `notes_limit` minus the Telegram header, counted in Unicode characters. Missing, empty or oversized notes are retried, up to four calls in total, separated by 3/9/15-second delays.

The whole generation, including context preparation, calls and delays, is limited to `NOTES_TIMEOUT` minutes, 25 by default or for an invalid value. Missing credentials, exhausted retries or the deadline use deterministic fallback notes. Credentials are separate temporary configuration files that the model can read, not context files or container arguments.

At the deadline or on cancellation during a call, the container is removed with `podman rm -ft0`, and the removal is repeated after the podman client exits, for a container created later.

Optional notes environment overrides: `LLM_API=openai-responses`, `LLM_EFF=true`, `LLM_RSN=true`, `LLM_CTX=1000000`, `LLM_MAX=131072`, `LLM_LVL=max`, `NOTES_IMAGE=ghcr.io/megalomania428/review-pi_dev:latest`, `NOTES_TIMEOUT=25`, `NOTES_EXTENSIONS` (unset) and `LLM_RETRIES=111`, used only with the extensions.

Telegram uses one Rich Message with Markdown and embedded documents, not links to release assets. Each file up to 50 MiB is attached; larger files and files beyond the 50-document limit are logged for manual upload. If no target produced assets, no post is sent and the job fails.

Permanent API rejection gets one retry with fallback text and the same documents. The client itself retries only a 429 or a connection that was never established: after a lost response or a 5xx the post may already be delivered. Any final failure keeps the job red. Telegram and real GitHub publication require live credentials; local checks use dry-run or mock servers.

## Local development

Go 1.25.13 or newer is required. Application builds are intentionally not part of the following lightweight checks.

```bash
export PATH="/home/coder/.local/go/bin:${PATH}"
export GOTOOLCHAIN=auto
export PATH="$(go env GOPATH)/bin:${PATH}"
go -C golang mod verify
go -C golang build ./...
go -C golang vet ./...
go -C golang test -race -count=1 ./...
GRAVES_DRY_RUN=1 GITHUB_EVENT_NAME=workflow_dispatch \
  GRAVES_SOURCES='opencode pi-web' GITHUB_REF_NAME=updates-001 \
  GITHUB_REPOSITORY=megalomania428/update-graves \
  GITHUB_OUTPUT=/tmp/graves-out go -C golang run ./cmd/graves prepare
```

`GRAVES_DRY_RUN=1` prints external GitHub/Telegram writes instead of performing them and uses fallback instead of calling the LLM. It does not disable cloning, downloads or build steps. Selection outputs are appended to `GITHUB_OUTPUT`, or printed to stdout outside Actions.

Fetch/deps/build/upload read `GRAVES_SOURCE`, `GRAVES_TARGET`, `GRAVES_MODE` and `GRAVES_TAG`; `graves deps` runs between `fetch` and `build`, and dependencies also need `GITHUB_REPOSITORY` as `owner/name`; draft upload also requires `GRAVES_RELEASE_ID` and `GRAVES_RELEASE_REPO`.

Fetch writes `sha` to `GITHUB_OUTPUT`, reads `RELEASES_TOKEN` for downloads and an optional API endpoint from `GITHUB_API_URL`, for example of a mock server. Telegram reads `GRAVES_TAG` and files in `.graves/notes` and `.graves/out`.

The repository root is resolved from the current directory with Git, including when invoked through `go -C golang run`. Missing/unknown subcommands return 2; runtime errors return 1.
