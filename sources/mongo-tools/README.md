# mongo-tools Go module

<!-- markdownlint-disable MD013 -->
<!-- cspell:ignore goproxy GONOSUMDB GOPRIVATE GONOPROXY gomod failpoint failpoints gssapi mgx mongodump mongoexport mongorestore -->

Build of [mongo-tools](https://github.com/mongodb/mongo-tools), distributed in [GitHub Releases](https://github.com/megalomania428/update-graves/releases) only as a file-based GOPROXY with the Go module `github.com/mongodb/mongo-tools` under the path `mongo-tools.invalid`, so a Go program can use the packages of `mongodump`, `mongoexport` and `mongorestore` without running the tools. No binaries are built.

`build.yaml` pins commit `99fd6bc7140e31e0287a9b4ef7e03194d834c7f0` of the upstream tag `100.20.1` with `version: 100.20.1`, `patch: 0` and `patch_width: 3`: the release version is `100.20.1-p000` and the Go module version is `v0.100.20-1.p000`. Pull requests and manual builds use `100.20.1-p000.dev.<run>.<attempt>` and the shared `v999` draft.

The tests job builds all packages and runs the unit tests of `mongodump`, `mongoexport` and `mongorestore` and of the packages of the module they import twice: with the build tag `unit`, as a consumer builds the code, and with `unit,failpoints`, the tags of the upstream release without `gssapi`, which needs cgo and Kerberos. The second run also covers `common/failpoint`. Upstream selects its tests by build tags, so the tests that need a MongoDB server are not compiled.

A pull request and a manual build start the `gomod` target only after the tests job passes. A tag build, as for every recipe, skips the tests job and starts the target at once: the tag is set after the pull request whose tests job has passed. The target checks the archive with a temporary consumer that imports `mongodump`, and its log shows the `h1:` hashes of the module and of its `go.mod` that the consumer records in `go.sum`.

A release has one asset, where `<version>` is the file-name form `100_20_1-p000`:

- `mongo-tools-<version>-goproxy.txz` – the `mongo-tools-<version>-goproxy` directory of the file-based GOPROXY.

## Module version

The upstream module path has no `/v100` suffix, so Go accepts only `v0` and `v1` versions of it and rejects `v100.20.1-p000`. The Go module version moves the upstream version one place to the right: `<major>.<minor>.<patch>-p<NNN>` becomes `v0.<major>.<minor>-<patch>.p<NNN>`, so `100.20.1-p000` becomes `v0.100.20-1.p000` and a draft `v0.100.20-1.p000.dev.<run>.<attempt>`. All upstream numbers stay readable and compare as numbers: `100.20.1` sorts before `100.20.2` and `100.21.0`.

## Go module

The archive serves the module `github.com/mongodb/mongo-tools` under the path `mongo-tools.invalid`, so a consumer keeps the upstream import paths and replaces the module. The `.invalid` domain is reserved by RFC 6761 and never resolves, so without the file proxy `go` fails at once instead of fetching an unrelated repository. The module requires Go 1.26.8 or newer, and its `go.mod` and `go.sum` are those of upstream: the build fails if anything changes them. The upstream `vendor` directory is not part of the module.

Upstream tags have no `v`, so a consumer requires the pseudo-version of the pinned commit and replaces it:

```bash
gh release download mongo-tools-v100.20.1p000 -R megalomania428/update-graves \
  -p 'mongo-tools-*-goproxy.txz' -D /tmp/mgx
tar -C /tmp/mgx -xf /tmp/mgx/mongo-tools-*-goproxy.txz
export GOPROXY="file://$(echo /tmp/mgx/mongo-tools-*-goproxy),https://proxy.golang.org,direct"
export GONOSUMDB='mongo-tools.invalid'
go mod edit -require=github.com/mongodb/mongo-tools@v0.0.0-20261102162629-99fd6bc7140e \
  -replace=github.com/mongodb/mongo-tools=mongo-tools.invalid@v0.100.20-1.p000
go mod tidy
```

Never set `GOPRIVATE` or `GONOPROXY` for `mongo-tools.invalid`: they disable every proxy for the module, `file://` included. `GONOSUMDB` only skips the public checksum database, which cannot know this module.

## List of patches

No patches yet: the module is upstream `100.20.1` as is.
