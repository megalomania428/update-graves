# rclone with patches

<!-- markdownlint-disable MD013 -->
<!-- cspell:ignore goproxy GONOSUMDB GOPRIVATE GONOPROXY GOARM GOMIPS softfloat mips mipsle loong riscv ppc aix illumos dragonfly openbsd netbsd freebsd cmount WinFsp gomod rcx chunker trimpath buildmode azureblob azurefiles protondrive fshttp ctxlog linkbox iclouddrive Debugf Infof Errorf testdata goroutines -->

Patched build of [rclone](https://github.com/rclone/rclone), distributed in [GitHub Releases](https://github.com/megalomania428/update-graves/releases) as CLI binaries and as a file-based GOPROXY with the Go module `github.com/rclone/rclone` under the path `rclone.invalid`.

`build.yaml` pins commit `e982ff36668f5130d94b4f70409babb3d964df42` of the upstream tag `v1.76.0` with `version: 1.76.0`, `patch: 3` and `patch_width: 3`: the release version is `1.76.0-p003` and the Go module version is `v1.76.0-p003`. Pull requests and manual builds use `1.76.0-p003.dev.<run>.<attempt>` and the shared `v999` draft.

The tests job applies the patches and runs `go vet` and the tests of `scripts/ctxlog`. It builds all packages and runs `go vet` on `fs`, `lib` and the backends except `linkbox` and `iclouddrive`, whose upstream code has `go vet` findings; the backends that the patches change, `azureblob/auth`, `ftp`, `protondrive` and `swift`, are among them.

It runs the tests of `fs`, `lib` and the backends `local`, `s3`, `memory`, `crypt`, `union`, `chunker`, `hasher`, `compress`, `combine`, `alias`, `archive`, `http`, `cache`, `azureblob/auth`, `protondrive`, `ftp` and `swift` without the network or external servers. The `TestIntegration*` tests of `ftp` and `swift` start servers in docker and are skipped.

No target is built if any of the tests fails. Each target runs in a separate job that prepares its own clone and restores the Go caches of the tests job, so a failed consumer check of the GOPROXY archive of `gomod` keeps the binaries published.

The targets `bin-1` to `bin-9` build five platforms each, listed in `PLATFORMS_LIST` of their step:

- `bin-1` – `linux/386`, `linux/amd64`, `linux/arm`, `linux/arm-v6`, `linux/arm-v7`;
- `bin-2` – `linux/arm64`, `linux/loong64`, `linux/mips`, `linux/mips64`, `linux/mips64le`;
- `bin-3` – `linux/mipsle`, `linux/ppc64`, `linux/ppc64le`, `linux/riscv64`, `linux/s390x`;
- `bin-4` – `freebsd/386`, `freebsd/amd64`, `freebsd/arm`, `freebsd/arm-v6`, `windows/386`;
- `bin-5` – `freebsd/arm-v7`, `freebsd/arm64`, `netbsd/386`, `netbsd/amd64`, `windows/amd64`;
- `bin-6` – `netbsd/arm`, `netbsd/arm-v6`, `netbsd/arm-v7`, `netbsd/arm64`, `windows/arm64`;
- `bin-7` – `openbsd/386`, `openbsd/amd64`, `openbsd/arm`, `openbsd/arm64`, `plan9/386`;
- `bin-8` – `openbsd/riscv64`, `darwin/amd64`, `darwin/arm64`, `aix/ppc64`, `plan9/amd64`;
- `bin-9` – `plan9/arm`, `android/arm64`, `dragonfly/amd64`, `illumos/amd64`, `solaris/amd64`.

These are all platforms of `go tool dist list` that rclone builds with `CGO_ENABLED=0`, plus the ARMv6 and ARMv7 variants that the upstream release has for Linux, FreeBSD and NetBSD. The flags follow the table of the upstream release script by architecture name, also for the pairs that the upstream release does not build: every `arm` is built with `GOARM=5`, `arm-v6` with `GOARM=6`, `arm-v7` with `GOARM=7`, every `386` with `GO386=softfloat` and `mips` and `mipsle` with `GOMIPS=softfloat`.

A release has these assets, where `<version>` is the file-name form `1_76_0-p003`:

- `rclone-<version>-<os>-<arch>.txz` for every platform above except Windows, with `/` replaced by `-`, such as `rclone-<version>-linux-amd64.txz` and `rclone-<version>-linux-arm-v7.txz` – one binary named like the archive without the extension; the Linux and FreeBSD binaries are fully static, and the build fails if `file` does not report them as statically linked;
- `rclone-<version>-windows-386.7z`, `rclone-<version>-windows-amd64.7z` and `rclone-<version>-windows-arm64.7z` – the same binary for Windows with `.exe`;
- `rclone-<version>-goproxy.txz` – the `rclone-<version>-goproxy` directory of the file-based GOPROXY.

Installation on Linux x64:

```bash
(
  set -e
  name='rclone-1_76_0-p003-linux-amd64'
  url='https://github.com/megalomania428/update-graves/releases/download'
  url="${url}/rclone-v1.76.0p003/${name}.txz"
  dir="$(mktemp -d)"
  trap 'rm -rf "${dir}"' EXIT
  curl -fsSL -o "${dir}/${name}.txz" "${url}" &&
    tar -xJf "${dir}/${name}.txz" -C "${dir}" &&
    install -m 0755 "${dir}/${name}" ~/.local/bin/rclone
)
```

`rclone version` starts with `rclone v1.76.0-p003`, and the build fails unless the `linux/amd64` binary prints it. All binaries are built with `CGO_ENABLED=0`, `-trimpath` and without symbol tables. The Windows binaries are built like the upstream ones with the tag `cmount` and `-buildmode exe`, so `rclone mount` works there with WinFsp, and carry the version and the icon of rclone in their resources. The other binaries have no build tags; unlike the upstream macOS binaries, the macOS ones are built without cgo.

## Context of log calls

The `prepare` step of every job runs `scripts/ctxlog` on the upstream tree after the patches, so the tests, the binaries and the module archive share the same sources.

Upstream passes no context to most log calls, so a program that embeds rclone and runs several operations at once gets their records without the context of the operation. After the rewrite such a record reaches the `slog` handler with that context. Only `Debugf`, `Infof`, `Logf` and `Errorf` also check their level against the log level of the configuration in that context; `LogPrintf` has no level check, as upstream.

The program rewrites `fs.Debugf`, `fs.Infof`, `fs.Logf`, `fs.Errorf` and `fs.LogPrintf` in `backend`, `lib` and `fs`, and their unqualified forms in the package `fs`, into `fs.DebugfCtx(ctx, …)` and the other context variants where a context variable is in scope. `fs/log.go`, test files, `testdata` and the rest of the tree, such as `cmd` and `vfs`, stay as they are.

The program reads only the syntax, so it depends on rclone through the names of the log functions and the import path of the package `fs`, including its form with a major version, such as `…/rclone/v2/fs`. A context is held by a parameter or a `var` of type `context.Context`, by a variable named `ctx` in a short declaration whatever its value, and by the first variable of a short declaration whose only value is a context.

A context value is a call of `context.Background`, `context.TODO`, a `context.With…` function, `fs.AddConfig`, `filter.AddConfig` or `accounting.WithStatsGroup`, or another context variable. Struct fields, methods such as `Context()` of a request and package variables are never used.

`ctx` is used when it is in scope, otherwise the innermost context variable. Any other declaration of the same name, including a `range` variable, the variable of a type switch and a `var` without a type, holds no context and hides it.

The build catches a variable that is no context: the tests job builds all packages for linux, and the binaries build the packages that rclone imports for every platform of the targets without cgo. It does not check the choice among several contexts, such as `ctx` instead of a derived one, or files that no target compiles. A call of an unknown form, including one with a single multi-valued argument, stays as it is.

The step prints the counts of the calls found, rewritten, left and left with a `nil` object, and the files with the most calls left; a run on a tree rewritten before counts only the calls left. A missing `backend`, `lib` or `fs` is reported and skipped, and a tree without all three fails the step.

## Go module

The archive serves the module `github.com/rclone/rclone` under the path `rclone.invalid`, so a consumer keeps the upstream import paths and replaces the module. The `.invalid` domain is reserved by RFC 6761 and never resolves, so without the file proxy `go` fails at once instead of fetching an unrelated repository. The module requires Go 1.26.0 or newer, and its `go.mod` and `go.sum` are those of upstream: the build fails if the patches change them.

```bash
gh release download rclone-v1.76.0p003 -R megalomania428/update-graves \
  -p 'rclone-*-goproxy.txz' -D /tmp/rcx
tar -C /tmp/rcx -xf /tmp/rcx/rclone-*-goproxy.txz
export GOPROXY="file://$(echo /tmp/rcx/rclone-*-goproxy),https://proxy.golang.org,direct"
export GONOSUMDB='rclone.invalid'
go mod edit -require=github.com/rclone/rclone@v1.76.0 \
  -replace=github.com/rclone/rclone=rclone.invalid@v1.76.0-p003
go mod tidy
```

Never set `GOPRIVATE` or `GONOPROXY` for `rclone.invalid`: they disable every proxy for the module, `file://` included. `GONOSUMDB` only skips the public checksum database, which cannot know this module.

## List of patches

- `001-library-embedding` – rclone can run inside another program next to other rclone backends:
  - Log records:
    - A record about a backend or one of its files has the attribute `fs` (`fs.LogFsKey`) with the backend name passed into `NewFs`, so records of backends running in parallel can be told apart.
    - Records about anything else, such as a string or `nil`, get no such attribute, and the other attributes and the text of a record stay the same.
  - Transports:
    - `azureblob`, `azurefiles` (via `azureblob/auth`), `ftp`, `protondrive` and `swift` build their HTTP transport, or the TLS config for `ftp`, from the context they are made with, not from the first one made in the process.
    - The HTTP options of that context apply to all four: `--header` and `--ca-cert` to `azureblob`, `azurefiles`, `protondrive` and `swift`, `--user-agent` only to `protondrive` and `swift`.
    - `azureblob` and `azurefiles` always replace `--user-agent` with the fixed `APN/1.0` user agent; only an explicit `User-Agent` header from `--header` replaces that one.
    - `ftp` makes no HTTP requests, so only the TLS options `--ca-cert`, `--client-cert`, `--client-key`, `--client-pass` and `--no-check-certificate` apply to it.
  - Certificates:
    - Certificates that `--client-cert`, `--client-key` or `--ca-cert` can't load when the transport is created no longer exit the process: every request through that transport fails with the load error instead.
    - `(*fshttp.Transport).CertificateError` returns that error, and `ftp` fails every connection with it, so its `NewFs` fails. The error never contains the `--client-pass` password.
    - An expired client certificate is reloaded for new connections, as upstream; one that can't be reloaded fails the request with the error instead of exiting the process.
  - Start of the process:
    - Importing `fs/config` only works out the path of a new config file and no longer creates the `rclone` directory: saving the config creates it.
    - When that directory can't be created, rclone no longer falls back to `~/.rclone.conf`: saving the config fails with an error.
    - If the parent directory is inaccessible or is not a directory, loading the config ends the process with a fatal error, also in a program that embeds rclone and uses the config file.
    - A bad `RCLONE_<OPTION>` of a global options block read on start no longer exits the process: the error is logged and the block gets its defaults.
    - The log level of that block is still taken from `-v`, `-q`, `--log-level` and `RCLONE_LOG_LEVEL`, as upstream. The command line still exits on a bad value.
- `002-march-cancel` – a cancelled march leaves no goroutines behind:
  - When the context of a `March` is cancelled, `March.Run` returns only after the goroutines that list and look up the entries of a directory have stopped, also with `--no-traverse`.
  - Upstream can leave the listing goroutine of a source directory with more than 101 entries blocked forever when a sync, copy or check is cancelled.
  - Without a cancellation the order of entries, listing errors and their counting stay as upstream.
