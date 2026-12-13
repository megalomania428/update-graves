# `@earendil-works/pi-coding-agent`

<!-- cspell:ignore codex earendil EINTEGRITY esbuild shrinkwrap usepackage vitest zai -->
<!-- markdownlint-disable MD013 -->

Source build of the [pi](https://github.com/earendil-works/pi) coding agent `@earendil-works/pi-coding-agent`, distributed as an npm tarball in [GitHub Releases](https://github.com/megalomania428/update-graves/releases). The upstream ref and the patch number live in `build.yaml`: `ref: v0.85.1` with `patch: 2` and `patch_width: 3` gives the tag `pi-v0.85.1p002` and the asset `pi-0_85_1-p002.tgz`.

Pull requests and manual builds publish `pi-0_85_1-p002_dev_<run>_<attempt>.tgz` to the shared `v999` draft.

The tarball bundles every runtime dependency through `bundleDependencies`. `@earendil-works/pi-ai`, `pi-agent-core`, `pi-tui`, `chord` and `pi-telemetry` are built from the same source tree, external packages keep the versions pinned by the upstream `npm-shrinkwrap.json`.

npm ignores that shrinkwrap when it installs a tarball by URL, so the bundle is what keeps the versions. The `pi` binary is an esbuild bundle of the same `packages/ai/dist`.

Installation: `npm add <asset .tgz URL>` in a directory such as `~/.local/pi-dev`, next to `@earendil-works/pi-ai` and `@raven428/pi-web`. It replaces the registry package and serves both pi-web and the `pi` command. For example:

```bash
cd ~/.local/pi-dev && npm add 'https://github.com/megalomania428/update-graves/releases/download/pi-v0.85.1p002/pi-0_85_1-p002.tgz'
```

Updates use only `npm add <new asset URL>` over the installed package: npm replaces it in place. Do not run `npm remove @earendil-works/pi-coding-agent` while `@raven428/pi-web` is installed: npm either keeps this build as a peer without a `package.json` entry, or installs the registry `@earendil-works/pi-coding-agent@1.8.0` with a separate `pi-ai@1.8.0`. Only `npm add <asset URL>` makes this build a direct dependency again.

The package version stays the plain upstream `0.85.1`, the patch number lives only in the tag and the asset name. A prerelease such as `0.85.1-p000` falls outside the pi-web peer range `>=0.84.0 <0.85.0 || >=0.85.1`. Build metadata such as `0.85.1+p000` changes the exported `VERSION` and `pi --version`, which the patched `@raven428/pi-subagents` compares strictly with `0.85.1`.

Every change of the build needs a new patch number: an asset reuploaded under the same name fails with `EINTEGRITY` for installations with a lock file.

Limitations:

- Linux x86_64 only: the bundle carries the `esbuild` platform package and native modules of the build platform.
- The model data of `pi-ai` is a snapshot of the published `@earendil-works/pi-ai@0.85.1`: its generators need network sources, so the build copies `dist/providers/data` of that tarball after an integrity check.
- The tests job runs `npm run test:scripts` and the vitest suites of `packages/ai` and `packages/agent` without API keys. The `coding-agent` tests need `fd` and `rg`, missing in the builder image, and fail as root.

## List of patches

- `001-streaming-json-parser` – backport of upstream `f715a15c1`: provider streams and the agent proxy parse each tool-call argument delta once instead of re-parsing the whole text, so the cost is linear
  - the frame encoder `assistant-message-frame.ts` still re-parses while catching up
  - also upstream `4b994d5e5`: an invalid `\u` escape such as `\usepackage` stays literal text instead of dropping its field and every argument after it
- `002-prompt-cache-warming` – backport of upstream `c596d09d9`: prompt cache warming, which refreshes the cache entry of the last request shortly before it expires
  - A refresh repeats the request with a one-token output cap when the expected savings minus the refresh cost reach $0.05
  - An extension can override that decision through the `cache_warming_decision` event
  - also upstream `3390bd936`: a timer that fires late, for example after sleep, sends no refresh
  - also upstream `a013448fb`: consecutive `Cache warmed` notices merge into one line with the total cost
  - The global `settings.json` key `cacheWarming`, also in `/settings`, selects the mode
    - `off` disables warming
    - `streaming`, the default, refreshes only while an agent run lasts, for up to 60 minutes after the request
    - `idle` also refreshes a waiting session for up to 30 minutes
  - `/session` shows the status; each refresh is stored as a session entry of type `usage` and counted in the totals
  - `showCacheMissNotices: true` shows the `Cache warmed` notices
  - The cache lifetime comes from the `promptCache` of the model for the retention tier of the request: `short`, or `long` with `PI_CACHE_RETENTION=long`
    - Only the request `cacheRetention` and `PI_CACHE_RETENTION` are read
    - A lifetime changed by an extension in `before_provider_request`, for example `ttl: '1h'` markers, or by a provider env from `auth.json` is not seen
    - For such models set `promptCache` in `models.json`
  - The model data of `pi-ai@0.85.1` has no `promptCache`, so the patch adds fallbacks for built-in endpoints, used only when the model has no value for the tier
    - Provider `anthropic`, API `anthropic-messages`, `https://api.anthropic.com`: 300 s short and 3600 s long
    - Long becomes 300 s when the model has `compat.supportsLongCacheRetention: false`
    - Provider `zai`, API `openai-completions`, `https://api.z.ai/api/coding/paas/v4`: 300 s short, no long
    - The `zai` value is an estimate: Z.AI documents no lifetime and the value was not checked against the service
    - A refresh is sent 270 s after the request, so a real `zai` lifetime shorter than 270 s makes every refresh miss the cache
    - At the prices of `pi-ai@0.85.1` an idle `zai` session is not warmed, because the expected savings are negative
    - While an agent run lasts, `zai` is warmed only for long prompts
    - A trailing slash of `baseUrl` is ignored
  - Other providers, custom models on another `baseUrl` and proxies get no fallback
  - `openai-codex` gets none either: its requests drop the output cap, so a refresh runs a full answer with reasoning and replaces the websocket continuation state of the session
  - A custom model enables warming in `models.json` with `"promptCache": { "short": 300, "long": 3600 }` in seconds
    - It goes into `providers.<name>.models[]` or `providers.<name>.modelOverrides.<id>`, where it merges per tier
    - The model also needs `cost`: without prices the expected savings are zero, and only an extension decision `warm` refreshes it
  - A Claude model with reasoning is refreshed only with `"compat": { "forceAdaptiveThinking": true }`, because budget-based thinking would change the cached request
    - Set the flag only for Claude with adaptive thinking
  - A user `samplingParams.max_tokens` of the model or request removes the one-token output cap of a refresh
  - Adapted to `v0.85.1`
    - Extension handlers are walked as in the other events of the runner
    - The `cache_warming_decision` overload of `on()` returns `void` like its neighbors
    - Merged notices use `Text` with `setText` instead of `ThemedText`
    - The cache-warmer test builds its context without `normalizeContext`
    - The model registry test expects `{ long: 1800 }`, because the `0.85.1` data has no built-in `promptCache`
  - Differences from upstream
    - Warming stops when the system prompt or the tool definitions change, not only the model or the messages
    - A failed refresh is retried after 5 s, 10 s, 20 s and 40 s, then warming stops; retries never pass the deadline counted from the last cache write
    - A decision taken before an extension handler finishes is taken again when the agent settled meanwhile
