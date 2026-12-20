# mongo-tools Go module

<!-- markdownlint-disable MD013 -->
<!-- cspell:ignore goproxy GONOSUMDB GOPRIVATE GONOPROXY gomod failpoint failpoints gssapi mgx mongodump mongoexport mongorestore toollog bsonutil wcwrapper dumprestore Logv Logvf gofmt OCSP -->

Build of [mongo-tools](https://github.com/mongodb/mongo-tools), distributed in [GitHub Releases](https://github.com/megalomania428/update-graves/releases) only as a file-based GOPROXY with the Go module `github.com/mongodb/mongo-tools` under the path `mongo-tools.invalid`, so a Go program can use the packages of `mongodump`, `mongoexport` and `mongorestore` without running the tools. No binaries are built.

`build.yaml` pins commit `99fd6bc7140e31e0287a9b4ef7e03194d834c7f0` of the upstream tag `100.20.1` with `version: 100.20.1`, `patch: 2` and `patch_width: 3`: the release version is `100.20.1-p002` and the Go module version is `v0.100.20-1.p002`. Pull requests and manual builds use `100.20.1-p002.dev.<run>.<attempt>` and the shared `v999` draft.

The tests job builds all packages and runs the unit tests of `mongodump`, `mongoexport` and `mongorestore` and of the packages of the module they import twice: with the build tag `unit`, as a consumer builds the code, and with `unit,failpoints`, the tags of the upstream release without `gssapi`, which needs cgo and Kerberos. The second run also covers `common/failpoint`. Upstream selects its tests by build tags, so the tests that need a MongoDB server are not compiled.

A pull request and a manual build start the `gomod` target only after the tests job passes. A tag build, as for every recipe, skips the tests job and starts the target at once: the tag is set after the pull request whose tests job has passed. The target checks the archive with a temporary consumer that imports `mongodump`, and its log shows the `h1:` hashes of the module and of its `go.mod` that the consumer records in `go.sum`.

A release has one asset, where `<version>` is the file-name form `100_20_1-p002`:

- `mongo-tools-<version>-goproxy.txz` – the `mongo-tools-<version>-goproxy` directory of the file-based GOPROXY.

## Module version

Go rejects `v100.20.1-p002` because the module path has no `/v100` suffix. The recipe maps `<major>.<minor>.<patch>-p<NNN>` to `v0.<major>.<minor>-<patch>.p<NNN>`. For example, `100.20.1-p002` becomes `v0.100.20-1.p002` or `v0.100.20-1.p002.dev.<run>.<attempt>` for a draft. The upstream numbers sort numerically: `100.20.1` precedes `100.20.2` and `100.21.0`.

## Go module

The archive serves the module `github.com/mongodb/mongo-tools` under the path `mongo-tools.invalid`, so a consumer keeps the upstream import paths and replaces the module. The `.invalid` domain is reserved by RFC 6761 and never resolves, so without the file proxy `go` fails at once instead of fetching an unrelated repository. The module requires Go 1.26.8 or newer, and its `go.mod` and `go.sum` are those of upstream: the build fails if anything changes them. The upstream `vendor` directory is not part of the module.

Upstream tags have no `v`, so a consumer requires the pseudo-version of the pinned commit and replaces it:

```bash
gh release download mongo-tools-v100.20.1p002 -R megalomania428/update-graves \
  -p 'mongo-tools-*-goproxy.txz' -D /tmp/mgx
tar -C /tmp/mgx -xf /tmp/mgx/mongo-tools-*-goproxy.txz
export GOPROXY="file://$(echo /tmp/mgx/mongo-tools-*-goproxy),https://proxy.golang.org,direct"
export GONOSUMDB='mongo-tools.invalid'
go mod edit -require=github.com/mongodb/mongo-tools@v0.0.0-20261102162629-99fd6bc7140e \
  -replace=github.com/mongodb/mongo-tools=mongo-tools.invalid@v0.100.20-1.p002
go mod tidy
```

Never set `GOPRIVATE` or `GONOPROXY` for `mongo-tools.invalid`: they disable every proxy for the module, `file://` included. `GONOSUMDB` only skips the public checksum database, which cannot know this module.

## Logger of the instance

mongo-tools writes its log through one global logger, so the records of two dumps that run in parallel in one process cannot be told apart. On every build the `prepare` step runs the program `scripts/toollog`, which moves the calls `log.Logv` and `log.Logvf` to the logger of the instance where one is at hand. It walks the packages that `mongodump` and `mongoexport` import and the two tools, each directory without its subdirectories, `_test.go` files and `testdata`: `common`, `common/util`, `common/json`, `common/bsonutil`, `common/db`, `common/db/dsc`, `common/failpoint`, `common/password`, `common/wcwrapper`, `common/options`, `common/intents`, `common/archive`, `common/auth`, `common/dumprestore`, `common/text`, `common/progress`, `mongodump` and `mongoexport`.

- In a method with a named pointer receiver of a struct type of its package, a call uses the logger of the receiver, or the global logger when the receiver is nil. The rule applies to a type that can get the field: it has no type parameters, is not declared under a build constraint (`import "C"`, tags, file name suffixes) and has no composite literal without keys. The type gets the field `GravesLog *log.ToolLogger`, and the new file `graves_log.go` of the package gets its method `gravesLogger()`.
- In a function with one parameter of the type `options.ToolOptions` or `*options.ToolOptions`, or of a struct type of its package that embeds it, passed by value, a call uses the logger of the parameter through `(*ToolOptions).GravesLogger()`, which a nil `ToolOptions` also accepts. `ToolOptions` gets the field and the method when it can get the field by the same limits as the types of the first rule, and a function with such a parameter keeps the global logger otherwise. A method that the first rule does not take, such as one of a generic type, falls under this rule when it has such a parameter; a method that the first rule takes keeps the logger of its receiver.
- `common/log` gets the new file `graves_log.go` with the function `GravesLogger`: it returns the given logger, or, when it is nil, a logger that writes through the global functions `log.Logv` and `log.Logvf` under their mutex.

An unset `GravesLog` keeps the upstream behavior: the record goes to the global logger. The program reads only the syntax and changes only the inserted text and the moved calls; gofmt only spreads a struct type written on one line over several lines when it gets the field.

The program drops the import of `common/log` from a file that keeps no other mention of its name. When the name occurs only as a local one, which the syntax cannot tell from the import for sure, the import stays and the end of the file gets the declaration `var _ = log.Logv` that uses it.

Other forms of calls, functions without such a receiver or parameter and functions that declare the name of the receiver, of the parameter or of `common/log` again keep the global logger, so a changed upstream leaves such calls as they are instead of breaking the build. The receiver rule does not apply to types that cannot get the field: types with type parameters, types declared under a build constraint (a file with `import "C"`, a `//go:build` or `// +build` line, or a name that ends with an operating system or an architecture that go/build knows) and types that have a composite literal without keys. A new field would break such a literal, so the program reads every Go file under the root, tests included but not the directories `vendor`, `testdata` and the hidden ones, to find them; a file that does not parse is skipped with a message on stderr. A method of such a type keeps the global logger in its calls, except when the parameter rule finds a parameter with `ToolOptions` in it. A literal without keys counts for a type when it is written as `T{1}`, `&pkg.T{1, "x"}` or `[]T{{1}}`, and also through a named type or an alias, such as `type batches []T` with `batches{{1}}`, `type alias = T` with `alias{1}` or `pkg.Batches{{1}}`, through types defined by another type, such as `type b a` with `type a T` and `b{1}`, through generic types with type arguments, such as `type Box[E any] []E` with `Box[T]{{1}}` or `type Box[E any] []T` with `Box[int]{{1}}`, and through nested slices, arrays, maps and pointers, such as `map[string][]*T{"a": {{1}}}`. A chain that the program cannot follow, such as a type of a package outside the tree, counts for every type of the list whose name occurs in it. A file of another package in a directory of the list, such as a generator under `//go:build ignore`, is no part of the package: the program neither moves its calls nor takes the package name for `graves_log.go` from it.

The `test` step compiles the moved calls of the files that build on Linux/amd64, and the files under other build constraints, such as `*_windows.go`, are not checked. The unit tests of the recipe check the logger of one call of `MongoDump`, and the tests of patch `001` check the loggers that it passes on.

The step prints `toollog: calls=<n> rewritten=<n> left=<n> files_changed=<n>` and `toollog: left <file>:<line> <reason>` for each call that keeps the global logger; for `100.20.1` it moves 82 of 96 calls. A second run changes nothing and counts only the calls left, with their lines shifted by the inserted text. The tests job runs `go vet` and the tests of the program first and copies `scripts/toollog/testdata/graves_log_test.go` to `mongodump` of the tree: both runs of the unit tests check that a record of `MongoDump` goes to the global logger while `GravesLog` is unset and to the logger of the instance once it is set.

## List of patches

- `001-library-embedding` – hooks for a process that runs `mongodump` and `mongoexport` as a library. Graves applies it before `scripts/toollog` runs, so the patched tree builds only with the fields that the program adds.
  - Client factory: `db.GravesNewClient(opts)` returns a driver client with the settings of `db.NewSessionProvider` but does not call `Ping` or wait for a server. Background monitoring can start dialing immediately.
    - The caller owns the client, checks connectivity with `Ping` if needed and calls `Disconnect` when done.
  - Ping context: `ToolOptions.GravesPingContext` applies only to the initial `Ping` in `db.NewSessionProvider`. A nil value keeps `context.Background()`.
  - Dialer: `ToolOptions.GravesDialer` with `DialContext(ctx, network, address)` opens connections to MongoDB servers for both `db.GravesNewClient` and `db.NewSessionProvider`; nil keeps the driver dialer.
    - `NewSessionProvider` disconnects the client when it returns an error because its `Ping` failed; a failed `DialContext` alone does not disconnect it.
    - Among others, the SRV and TXT lookups of `mongodb+srv://`, made by the system resolver, the HTTP requests of OCSP and of authentication and, in a build with the `gssapi` tag, Kerberos bypass it.
  - Logger of the instance: `GravesLog` of `ToolOptions` goes to `MongoDump.Init` and `mongoexport.New`.
    - `MongoDump.Init` takes it only when `MongoDump.GravesLog` is nil, so a logger set before `Init` wins; `mongoexport.New` always takes it, as it creates the exporter itself.
  - `MongoDump` passes its logger to the intent manager, the multiplexer of the archive and its inputs, the collection information of `NewIntentFromOptions` and the prelude, through the new `archive.NewPreludeGraves`.
  - The progress bars of `mongoexport` write to the logger of the instance when it is set and to the global logger otherwise.
  - Sink: `(*log.ToolLogger).SetGravesSink(func(minVerb int, msg string))` takes the records that the verbosity lets through, those of `Writer` included, instead of the writer; nil restores the writer.
    - The function gets the verbosity of the record and its text without the time and runs under the mutex of the logger, so a function that writes to the same logger blocks forever.
