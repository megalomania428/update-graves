# `@earendil-works/pi-coding-agent`

<!-- cspell:ignore earendil EINTEGRITY esbuild shrinkwrap vitest -->
<!-- markdownlint-disable MD013 -->

Source build of the [pi](https://github.com/earendil-works/pi) coding agent `@earendil-works/pi-coding-agent`, distributed as an npm tarball in [GitHub Releases](https://github.com/megalomania428/update-graves/releases). The upstream ref and the patch number live in `build.yaml`: `ref: v0.85.1` with `patch: 0` and `patch_width: 3` gives the tag `pi-v0.85.1p000` and the asset `pi-0_85_1-p000.tgz`.

Pull requests and manual builds publish `pi-0_85_1-p000_dev_<run>_<attempt>.tgz` to the shared `v999` draft.

The tarball bundles every runtime dependency through `bundleDependencies`. `@earendil-works/pi-ai`, `pi-agent-core`, `pi-tui`, `chord` and `pi-telemetry` are built from the same source tree, external packages keep the versions pinned by the upstream `npm-shrinkwrap.json`.

npm ignores that shrinkwrap when it installs a tarball by URL, so the bundle is what keeps the versions. The `pi` binary is an esbuild bundle of the same `packages/ai/dist`.

Installation: `npm add <asset .tgz URL>` in a directory such as `~/.local/pi-dev`, next to `@earendil-works/pi-ai` and `@raven428/pi-web`. It replaces the registry package and serves both pi-web and the `pi` command. For example:

```bash
cd ~/.local/pi-dev && npm add 'https://github.com/megalomania428/update-graves/releases/download/pi-v0.85.1p000/pi-0_85_1-p000.tgz'
```

Updates use only `npm add <new asset URL>` over the installed package: npm replaces it in place. Do not run `npm remove @earendil-works/pi-coding-agent` while `@raven428/pi-web` is installed: npm either keeps this build as a peer without a `package.json` entry, or installs the registry `@earendil-works/pi-coding-agent@1.8.0` with a separate `pi-ai@1.8.0`. Only `npm add <asset URL>` makes this build a direct dependency again.

The package version stays the plain upstream `0.85.1`, the patch number lives only in the tag and the asset name. A prerelease such as `0.85.1-p000` falls outside the pi-web peer range `>=0.84.0 <0.85.0 || >=0.85.1`. Build metadata such as `0.85.1+p000` changes the exported `VERSION` and `pi --version`, which the patched `@raven428/pi-subagents` compares strictly with `0.85.1`.

Every change of the build needs a new patch number: an asset reuploaded under the same name fails with `EINTEGRITY` for installations with a lock file.

Limitations:

- Linux x86_64 only: the bundle carries the `esbuild` platform package and native modules of the build platform.
- The model data of `pi-ai` is a snapshot of the published `@earendil-works/pi-ai@0.85.1`: its generators need network sources, so the build copies `dist/providers/data` of that tarball after an integrity check.
- The tests job runs `npm run test:scripts` and the vitest suites of `packages/ai` and `packages/agent` without API keys. The `coding-agent` tests need `fd` and `rg`, missing in the builder image, and fail as root.

## List of patches
