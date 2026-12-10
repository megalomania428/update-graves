# Donut Browser with patches

<!-- cspell:ignore xwin msvc nsis winfsp unzip powershell donutbrowser userns -->
<!-- markdownlint-disable MD013 -->

[Donut Browser](https://github.com/donutbrowser/donutbrowser) is an anti-detect browser manager built with Tauri. This recipe builds patched Windows x64 and Linux x64 releases from the upstream ref in `build.yaml` and publishes them only to the private `megalomania428/update-bunker` repository.

Every target is a separate matrix job on `ubuntu-24.04`; the glibc baseline of the Linux AppImage comes from the image, not from the runner. `scripts/build.sh` frees disk space and sets up rootless Podman when the runner lacks them, pulls `ghcr.io/megalomania428/rust-builder:latest` – `mirror.gcr.io/ubuntu:22.04` with the packages of all targets, LLVM 19, NSIS, cargo-xwin and the Rust toolchain with the Windows target, built by the `container-images` repository, which alone defines the Rust version – and runs `scripts/container.sh` in it, which installs pinned Node and pnpm from `packageManager` of the upstream into cached mounts when they are missing. Windows targets are cross-built with cargo-xwin and clang-cl against the pinned MSVC CRT and Windows SDK, downloaded from Microsoft on the first build; by using them the build accepts the Microsoft license at <https://go.microsoft.com/fwlink/?LinkId=2086102>.

Before the builds, a tests job applies only `patches/common` and runs, in the same image and with the same host setup, the scripts of the upstream `pnpm test` chain listed in `scripts/container.sh`; a script that cannot pass there stays commented out with its cause. Windows patches are not tested. The tests job saves its own cache with the paths of `lnx-app`, and the tests job and every build are limited to 55 minutes.

The tests job runs the container as the runner user through `--userns=keep-id`: as root, upstream tests of refused writes write anyway and fail.

Each target publishes one asset, where `<version>` is `GRAVES_FILE_VERSION`:

- `lnx-app` – `donutbrowser-<version>-linux-x86_64.AppImage`;
- `win-set` – `donutbrowser-<version>-windows-x64-setup.exe`, the NSIS installer;
- `win-prt` – `donutbrowser-<version>-windows-x64-portable.7z` with the `donutbrowser-<version>-windows-x64-portable` directory of `Donut.exe`, `donut-proxy.exe`, `xray.exe`, `licenses/Xray-core-LICENSE.txt` and the `.portable` marker.

The portable directory also includes `donut-daemon.exe` and `WebView2Loader.dll` when the build produces them.

Node with pnpm, the cargo registry, the pnpm store, the Tauri tools, the MSVC CRT and SDK of Windows and the Rust `target` tree of dependencies are cached under `~/.cache/donut` and `.graves/upstream/src-tauri/target`; own crates are always rebuilt, so the cached tree never carries an old version. On a Linux host Tauri finds no `NSIS.exe` in its cached `NSIS` directory, so `win-set` recreates it and downloads `nsis_tauri_utils.dll` from GitHub on every build.

## Patches

### `patches/common`

- `001-version-no-updater` – set version `0.35.5-p000` and disable the self-update check and download of the application
- `002-remove-some-checks` – use offline Enterprise capabilities and remove local subscription gates in the frontend, MCP, REST API, profiles, fingerprints, launch settings and sync.
  - Subscription refreshes no longer query the cloud. Real sign-in, team roles, service credentials and server-side limits remain independent of this local override.
  - Tauri commands the frontend no longer calls are removed with the code only they used and their E2E entries: trial status, its acknowledgement check, remote control entitlement and the profile creation allowance module.
  - MCP tests that fill the shared agent console with sessions hold a lock that keeps tests reading a session from it apart: without the subscription check, `initialize` no longer slows the flood down.
- `003-network-privacy` – disable automatic browser checks/downloads and developer service transports; ordinary UI reads use local versions. Explicit metadata refresh and browser downloads remain available.
  - The missing binaries check and download commands the frontend no longer calls are removed with the registry methods behind them and their E2E entries.
- `004-wayfern-entitlement` – close the plan check of Wayfern 152 and later: the engine still gets the mock token, but the name resolution of the browser itself, which the plan check uses directly, cannot resolve `api.donutbrowser.com`.
  - The browser starts with a host resolver rule for the host of `CLOUD_API_URL`. Pages loaded through a profile proxy are not covered: the proxy resolves their names.
  - The browser starts without the plan; with the mock token, fingerprint generation through it fails with `WAYFERN_GENERATION_UNAVAILABLE`.
  - No spawned browser inherits `WAYFERN_TOKEN` from the environment of Donut. A `wayfernToken` stored in a profile is not passed to the engine in the legacy profile conversion, the launch document or `Wayfern.setFingerprint`, and Donut does not rewrite the profile to remove the key (the key stays on disk until other changes to the profile).
- `005-cloud-fixture-coverage` – route Cookie Bot and remote session HTTP requests through local cloud fixtures, and skip the remote control bridge for fixture sessions.

### `patches/windows`

- `000-windows-cross-build` – cross-build Windows on Linux: delay-load `winfsp-x64.dll` and pass the Common Controls v6 manifest dependency directly to the linker, and unzip Xray-core instead of calling PowerShell
