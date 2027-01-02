# Duplicacy with patches

<!-- markdownlint-disable MD013 -->
<!-- cspell:ignore duplicacy gilbertchen goproxy GONOSUMDB GOPRIVATE GONOPROXY dpx Keychain xattr setfattr Setxattr pipefail GOARM riscv ppc goroutines errorf keyring HMACSHA Hubic gomod highwayhash qemu aarch multiarch GOARCH rclone configmap atexit CONTIMEOUT BWLIMIT TPSLIMIT MODTIME GZIP ALIVES chunker gphotos fichier internxt jottacloud yandex onedrive pikpak protondrive iclouddrive filefabric NFSv minio minios wasabi rustfs goamz GMT HMAC awserr fserrors fshttp azureblob storj swifttest devstoreaccount endpiont Samba samba configstruct sftpc sshd hashcheck modtime arcfour getent webdav -->

Patched build of the [Duplicacy](https://github.com/gilbertchen/duplicacy) CLI, distributed in [GitHub Releases](https://github.com/megalomania428/update-graves/releases) as binaries and as a file-based GOPROXY with the Go module `duplicacy.invalid/v3`.

Upstream has no tag for 3.3.0, so `build.yaml` pins commit `c8530c4d0fd4b607fd3e0fd98db359f6d7a15a19` with `version: 3.3.0`, `patch: 5` and `patch_width: 3`: the release version is `3.3.0-p005` and the Go module version is `v3.3.0-p005`. Pull requests and manual builds use `3.3.0-p005.dev.<run>.<attempt>` and the shared `v999` draft.

The tests jobs `tests` and `tests-p2` run all upstream Go tests and integration tests, and no target is built if any of them fails. Each job runs one pack of the top-level tests of `./src` from `SRC_PACKS` of `scripts/build.sh`, balanced by their measured time, and fails if a test of `go test -list ./src` is in no pack or in two.

`tests-p2` also runs a test of patch `002` 300 times in one process and checks `arm64` under QEMU user mode with `qemu-aarch64-static` of `multiarch/qemu-user-static`: the chunk tests and the internal package of patch `001` with `GOARCH=arm64`, and a storage with erasure coding written by the official `duplicacy_linux_arm64_3.0.1`, which a new `linux/arm64` build checks and rewrites.

`tests` also checks with the S3 server `rustfs` 1.0.7 and the official `duplicacy_linux_x64_3.3.1` that each CLI reads, restores and prunes the `s3`, `minio` and `minios` storages of the other, and the same without the prune for `wasabi`. `rustfs` doesn't accept the signature of `s3c`: for that scheme the test takes the program `minio` from the variable `DUPLICACY_TEST_MINIO`, which the job doesn't set.

The same is checked for `swift` with the server `swifttest` of `github.com/ncw/swift`. The requests of `gcs` and `azure` are checked only against stub servers. For `storj` the tests check only the translation of the URL and the keys, and for `smb` also that opening connects to the server and returns the error of the connection without the password.

`sftp` and `sftpc` are checked against an SSH server of the tests: the logins, `known_hosts`, lost connections, a server without `posix-rename@openssh.com`, and backup, prune and restore.

`gcd` is checked against a stub of the Google Drive API: both kinds of the token file, shared drives and folders, a move over an existing file, and backup, prune and restore. The tests don't reach Google.

The targets `bin-1` to `bin-4` build three platforms each, listed in `PLATFORMS_LIST` of their step, and `gomod` builds the GOPROXY archive, each in a separate job that renames the module in its own clone and restores the Go caches of the tests job, so a failed consumer check of `gomod` keeps the binaries published.

Every job downloads `rclone-1_76_0-p003-goproxy.txz` of the release `rclone-v1.76.0p003` of this repository, pinned by its SHA-256 in `downloads` of `build.yaml`, and `prepare` requires `github.com/rclone/rclone v1.76.0`, replaces it with `rclone.invalid v1.76.0-p003` from that archive and runs `go mod tidy`, so the patches leave `go.mod` and `go.sum` of the upstream intact. The tidy raises the requirements that rclone shares with the upstream for the binaries and the module alike, for example `google.golang.org/api` from v0.21.0 to v0.304.0.

A release has these assets, where `<version>` is the file-name form `3_3_0-p005`:

- `duplicacy-<version>-<os>-<arch>.txz` for `linux-amd64`, `linux-arm64`, `linux-386`, `linux-arm` (ARMv7, `GOARM=7`), `linux-riscv64`, `linux-ppc64le`, `darwin-amd64`, `darwin-arm64`, `freebsd-amd64` and `freebsd-arm64` – one binary named like the archive without the extension; the Linux and FreeBSD binaries are fully static, and the build fails if `file` does not report them as statically linked;
- `duplicacy-<version>-windows-amd64.7z` and `duplicacy-<version>-windows-386.7z` – the same binary for Windows with `.exe`;
- `duplicacy-<version>-goproxy.txz` – the `duplicacy-<version>-goproxy` directory of the file-based GOPROXY.

Installation on Linux x64:

```bash
curl -fsSL 'https://github.com/megalomania428/update-graves/releases/download/duplicacy-v3.3.0p005/duplicacy-3_3_0-p005-linux-amd64.txz' | tar -xJ -C /tmp
install -m 0755 /tmp/duplicacy-3_3_0-p005-linux-amd64 ~/.local/bin/duplicacy
```

`duplicacy -h` shows `VERSION: 3.3.0 (c8530c4 3.3.0-p005)`: the upstream version, the short upstream commit and the recipe version. All binaries are built with `CGO_ENABLED=0`, so the macOS binaries cannot use the Keychain: enter passwords interactively or pass them through `DUPLICACY_PASSWORD` and the other `DUPLICACY_*` environment variables.

## Go module

The module path is `duplicacy.invalid/v3`, and the package is imported as `duplicacy "duplicacy.invalid/v3/src"`. The `.invalid` domain is reserved by RFC 6761 and never resolves, so without the file proxy `go` fails at once instead of fetching an unrelated repository.

The module requires Go 1.26.0 or newer and no longer requires `github.com/gilbertchen/highwayhash`, whose `arm64` assembly Go 1.27 doesn't link.

It requires `github.com/rclone/rclone v1.76.0`, built with the patched rclone of the release `rclone-v1.76.0p003` of this repository. Go ignores the `replace` directives of dependencies, so a consumer adds the same `replace` and the GOPROXY archive of that release. Run these commands in the directory of the `go.mod` of the consumer:

```bash
rm -rf /tmp/dpx
gh release download duplicacy-v3.3.0p005 -R megalomania428/update-graves \
  -p 'duplicacy-*-goproxy.txz' -D /tmp/dpx
gh release download rclone-v1.76.0p003 -R megalomania428/update-graves \
  -p 'rclone-*-goproxy.txz' -D /tmp/dpx
for archive in /tmp/dpx/*-goproxy.txz; do tar -C /tmp/dpx -xf "${archive}"; done
export GOPROXY="file://$(echo /tmp/dpx/duplicacy-*-goproxy),file://$(echo /tmp/dpx/rclone-*-goproxy),https://proxy.golang.org,direct"
export GONOSUMDB='duplicacy.invalid,rclone.invalid'
go mod edit -require=github.com/rclone/rclone@v1.76.0 \
  -replace=github.com/rclone/rclone=rclone.invalid@v1.76.0-p003
go get duplicacy.invalid/v3@v3.3.0-p005
```

Then import the package and run `go mod tidy`: without it `go.sum` lacks entries that `go build` needs.

Never set `GOPRIVATE` or `GONOPROXY` for `duplicacy.invalid` or `rclone.invalid`: they disable every proxy for the module, `file://` included. `GONOSUMDB` only skips the public checksum database, which cannot know this module.

The archive also carries `github.com/segmentio/go-env v1.1.0`, which `go mod tidy` of a consumer needs while `proxy.golang.org` does not serve it. Its `.mod`, `.info` and `.zip` were taken from `goproxy.cn` and are kept in `extra-modules/` of this recipe. The build fails unless the `h1:` hashes of the `.zip` and the `.mod` match `extra-modules/go.sum`, copied from `sum.golang.org`, and `go` of a consumer checks the same hashes against `sum.golang.org` again. No hash covers the `.info`: the build only checks that it names the version.

## S3 storages

The schemes `s3`, `s3c`, `minio`, `minios` and `wasabi` keep their URLs, keys and the layout of the storage, but the requests go through the `s3` backend of rclone. Duplicacy 3.3.1 opens such a storage under the same URL, and the other way round. The options `rclone_*` don't apply to them, while the [`RCLONE_*` variables of the global flags](#list-of-patches) do.

These things differ from the native storages of the upstream:

- 3.3.1 fails with `MissingRegion` on a URL of `s3`, `minio`, `minios` or `wasabi` that has an endpoint and no region, so only the new version opens it.
- An empty bucket or key is an error when the storage is opened.
- A missing `config` is confirmed with `GET` and, if that finds nothing, a listing, so a server without `HEAD` doesn't look like a new storage. Another error of that `GET` or any listing error stops the command.
- Errors of requests show `***` instead of the endpoint, the region and the other values of the options, as those of `rclone://` storages.
- `s3c` now sends `Expect: 100-continue` with an upload of 2 MiB or more, as the other schemes did before.
- Without a region the storage uses `us-east-1`. On AWS without an endpoint it then switches to the region of the bucket.
- `s3c` signs the header `Date`, whose zone is `UTC`. A server that accepts only `GMT` there, such as `rustfs` 1.1.0, rejects it, and `rustfs` 1.0.7 rejects the whole signature: use `minios` or `s3` with it.
- `s3c` honors the proxy variables.
- `s3c` keeps the directory of the URL as it is, empty parts at the start and in the middle included; the other schemes clean the path, as before.
- For `s3c` a `.` or `..` part and more than one slash at the end are errors. Move the objects of such a storage under a plain directory with another S3 client first.
- New objects, such as chunks, `config` and revisions, get the `Content-Type` that rclone takes from the extension of the name, `application/octet-stream` without one, not `application/duplicacy`.
- An upload with a temporary failure or the error `XAmzContentSHA256Mismatch` is tried four times, with waits of 7 seconds in all.
- Other requests to a server that keeps answering 503 may take about 4 minutes to fail. `RCLONE_LOW_LEVEL_RETRIES`, 10 by default, changes the number of attempts.

As before, the status 403 to `HEAD` means that the file is missing, since AWS answers so to a key without the permission to list the bucket. 403 to `GET`, a listing or `DELETE` is an error. So a key that may write but not read `config` makes the storage look new, and `init` would replace `config`.

`wasabi` renames a file with the request `MOVE` of Wasabi, as before: a copy would be billed as a new object.

## GCS, Azure, Swift, Storj and SMB storages

The schemes `gcs`, `azure`, `swift`, `storj` and `smb` keep their URLs, keys and the layout of the storage, but work through the backends of rclone. Duplicacy 3.3.1 opens such a storage under the same URL, and the other way round. The options `rclone_*` don't apply to them, while the [`RCLONE_*` variables of the global flags](#list-of-patches) do.

### Options of rclone

`gcs://<bucket>/<directory>` uses `google cloud storage`, always with `encoding=Raw`, `bucket_policy_only=true` and `no_check_bucket=true`, so no ACL is sent and no bucket is created. The key `gcs_token` is the path of a file:

- the key of a service account goes to `service_account_credentials`;
- of another file `client_id`, `client_secret` and `token` go to the options of the same names, `end_point.AuthURL` to `auth_url` and `end_point.TokenURL` to `token_url`.

`end_point.AuthStyle` has no option in rclone, so the client authenticates in the header first and, if that fails, in the body of the request.

`azure://<account>/<container>` uses `azureblob`: the account goes to `account` and the key `azure_key` to `key`, always with `encoding=Raw`, `hns=false`, `no_check_container=true` and `chunk_size=256Mi`. The account `devstoreaccount1` sets `use_emulator=true` instead of the account and the key.

`swift://<user>@<address>/<version>/<container>/<directory>?<arguments>` uses `swift` with `encoding=Raw`. The backend has no options for some arguments, so the storage gives it a ready connection of `github.com/ncw/swift` and not options:

- the user goes to `UserName`, the key `swift_key` to `ApiKey`, and the argument `protocol` with the address and the version to `AuthUrl`;
- the arguments of the user and the project go to the fields of the same names: `domain`, `domain_id`, `user`, `user_id`, `tenant`, `tenant_id`, `tenant_domain`, `tenant_domain_id` and `trust_id`;
- so do `region`, `auth_version`, `user_agent`, `retries`, `timeout` and `connection_timeout`;
- `endpiont_type`, spelled so as before, goes to `EndpointType`;
- `storage_dir` is the container and the directory if the URL has none.

`storj://<satellite>/<bucket>/<directory>` uses `storj`: the satellite and the keys `storj_key` and `storj_passphrase` give an access grant, which goes to `access_grant`.

`smb://<user>@<server>:<port>/<share>/<directory>` uses `smb`: `host`, `port`, `user`, `pass` from the key `smb_password`, an empty `domain` and `encoding=Raw`.

### Differences from the native storages

- A directory that rclone would change is an error when the storage is opened:
  - for `gcs` more than one slash at the end;
  - for `swift` and `storj` also an empty part, `.` or `..`, and for `storj` characters that aren't in the Unicode form NFC;
  - for `azure` a slash after the container.
- Move the objects of such a storage under a plain directory with another client first. For `azure://<account>/<container>/` they have names with a slash at the start: remove it.
- `azure`, `swift`, `storj` and `smb` list the root when the storage is opened, and a missing container, bucket, share or directory is an error. `gcs` finds a missing bucket only at the first listing or upload.
- `storj` creates the bucket again if it is deleted while a command runs. An upload of `swift` to a deleted container fails, and the container isn't created.
- A download and a deletion ask for the metadata of the file first, one more request for each chunk.
- `gcs` reports an error of an upload, which the native storage lost.
- `gcs` rejects a file of `gcs_token` without `client_id`, `end_point.TokenURL` or a token. As before, a renewed token isn't written to the file.
- `swift` applies `timeout` and `connection_timeout` to a request. The native storage stopped working `timeout` seconds, 60 by default, after it was opened.
- `swift` sends the token, the key and the user name on a redirect only to the same host and its subdomains, on any port, while 3.3.1 sent them to any host:
  - a storage that needs them on another host is an error;
  - the storage address from the authentication is not a redirect and gets the token.
- `storj` reports a refused access to a file as an error, not as a missing file. Reading a storage of 3.3.1 and the other way round was checked by hand for this scheme.
- `smb` doesn't ask the server to write a file to the disk before the file gets its name:
  - after a failure of the server a chunk of the last seconds may be incomplete, and later backups take it for a good one;
  - so run `check -chunks` after such a failure.
- `smb` reports a failed renaming of an uploaded file as an error also if a file with this name exists.
- New objects of `swift` get the `Content-Type` that rclone takes from the extension of the name, not `application/duplicacy`.
- Requests to a server that keeps answering 429 or 503 may take minutes to fail, an upload to `azure` about 7. `RCLONE_LOW_LEVEL_RETRIES`, 10 by default, changes the number of attempts.

## SFTP storages

The schemes `sftp` and `sftpc` keep their URLs, keys and the layout of the storage, but work through the `sftp` backend of rclone. Duplicacy 3.3.1 opens such a storage under the same URL, and the other way round. The options `rclone_*` don't apply to them, while the [`RCLONE_*` variables of the global flags](#list-of-patches) do.

The backend has no options for the logins and the `known_hosts` file of Duplicacy, so the storage gives it a ready configuration of SSH:

- the user, the server, the port and the directory come from the URL: `sftp://<user>@<server>:<port>/<directory>`, with a second slash before an absolute directory;
- the logins are the same as before, in the same order:
  - the password and keyboard-interactive with `ssh_password`, then the keys of `SSH_AUTH_SOCK` and the file `ssh_key_file` with `ssh_passphrase` and the certificate `<file>-cert.pub`;
  - if the environment or the preferences set `ssh_key_file`, the keys come first, while a path from the keyring doesn't change the order;
  - once the storage is opened, the next connections start with the method that has logged in, so a server doesn't get the rejected ones again first;
- `sftpc` also offers old ciphers and key exchanges, such as `arcfour` and `diffie-hellman-group1-sha1`;
- the options are always `encoding=Raw`, `shell_type=none`, `disable_hashcheck=true` and `set_modtime=false`, so no command runs on the server.

The key of a server is written to `known_hosts` in the preference directory at the first connection and checked at every later one. A line has the IP address and the port, `192.0.2.1:22 ssh-ed25519 …`, and not the name from the URL. After a planned change of the key remove the line of the server.

These things differ from the native storage:

- rclone usually has one connection for each thread, not one for the storage, and some commands, such as `prune -exhaustive`, open one more. It closes the idle ones after a minute.
  - Use fewer `-threads` with a server that limits them, such as by `MaxStartups` of `sshd`.
- After a lost connection some operations are tried again:
  - an upload and a download of a chunk, up to four times each, and a check of a file, once more;
  - a listing, a renaming and a deletion aren't: the command fails, and it can be started again.
- A refused connection is an error after about 10 seconds, not at once. `RCLONE_LOW_LEVEL_RETRIES`, 10 by default, changes the number of attempts.
- The directory is listed when the storage is opened, so the user needs the permission to read it. A missing directory is an error, as before.
- A renaming replaces an existing file. A server without `posix-rename@openssh.com` deletes that file first; see `006-rclone-storage` below for an upload interrupted there.
- A missing subdirectory has no entries instead of being an error, and a link to a directory is listed as a directory.
- `sftp://<server>//` is the root of the file system of the server. The native storage crashed on it.

## Google Drive storages

The scheme `gcd` keeps its URLs, the key `gcd_token` and the layout of the storage, but works through the `drive` backend of rclone. Duplicacy 3.3.1 opens such a storage under the same URL, and the other way round. The options `rclone_*` don't apply to it, while the [`RCLONE_*` variables of the global flags](#list-of-patches) do.

`gcd://<directory>` is a directory of the own drive and `gcd://<drive>@<directory>` that of the shared drive with this name. The part of the URL before its first `/` tells which of the two it is:

- a name of a drive ends at the last `@` that has before it only ASCII letters, digits, `_-.!` and `@`, at least one of them, and after it at least one character;
- without such an `@`, a part that ends with `@` is the name of the drive up to that `@`;
- any other part belongs to a directory of the own drive.

For example:

- `gcd://team@dir` and `gcd://team@/dir` open `dir` on drive `team`. A first directory with `@` in its name, such as `a@b`, needs the slash: `gcd://team@/a@b`;
- `gcd://team@ops@dir` opens `dir` on drive `team@ops`, but `gcd://team@ops@` and `gcd://team@ops@/dir` open drive `team`, so the root of `team@ops` can't be opened;
- `gcd://Our drive@/dir` opens `dir` on drive `Our drive`, and `gcd://team@Ops West@/dir` opens drive `team`, so a drive `team@Ops West` can't be opened;
- `gcd://@` is the root of the own drive, while `gcd://` is an error, as before.

The key `gcd_token` is the path of a file, and a renewed token isn't written to it, as before:

- the key of a service account goes to `service_account_credentials`, and two fields that Duplicacy adds to it, `scope` and `subject`, to `scope` and `impersonate`;
  - with the scope `https://www.googleapis.com/auth/drive.appdata` the storage is in the folder of the application, `root_folder_id=appDataFolder`;
- of another file `client_id`, `client_secret` and `token` go to the options of the same names, `end_point.AuthURL` to `auth_url` and `end_point.TokenURL` to `token_url`. `end_point.AuthStyle` has no option in rclone.

The options are always `encoding=Raw`, `use_trash=false`, `acknowledge_abuse=true`, `upload_cutoff=32Mi` and `pacer_min_sleep=10ms`: a file is deleted for good and not moved to the trash, as before.

With a service account the directory of `gcd://<name>` is first looked for among the folders shared with the account, and then on its own drive. That of `gcd://<drive>@<name>` is first looked for among the shared folders inside this drive, at any depth, and then in the root of the drive. A path with a slash, such as `gcd://<drive>@/<name>`, skips the shared folders.

The fossils are in `fossils/` and `metadata-fossils/`. The directory of the storage, `chunks`, `snapshots` and `fossils` are created when the storage is opened.

A Google document with the name of a directory of the path doesn't count as a file in its place: the directory is created beside it, and Duplicacy 3.3.1 may fail to open such a storage.

A program that builds the library with `-race` and uses `gcd://` from several threads sees a data race in rclone, on a field that only the tests of rclone read. It doesn't affect the work.

These things differ from the native storage:

- A file moved to the name of an existing one replaces it, so `prune` leaves no second fossil of a chunk. If the old file can't be deleted, both stay, and the log has a warning.
- An upload to the name of an existing file replaces its content, while the native storage added a second file.
- Two shared drives with the same name are an error; the native storage took the first one.
- The ID of a shared drive works only if the account may not list the drives, as before. Any other failure of this listing is an error and no longer makes the name an ID.
- rclone compares the names of directories with the case, and the native storage didn't: write the directory in the URL exactly as on the drive, or `init` creates a new one.
- A directory that leads to `.` or `..`, such as `a/..` or `../a`, is an error. The native storage created directories with such names: move the storage out of them on the drive.
- A token file without `client_id`, `end_point.TokenURL` or a token is an error, and so is a `scope` that doesn't start with `https://www.googleapis.com/auth/`.
- A storage sends 100 requests a second on average, and the native one had no limit. A short burst can be larger: `pacer_burst` is 100 by default.
- This limit is fixed: the scheme `gcd` ignores the key `rclone_pacer_min_sleep`.
- To change the limit, open the same files as `rclone://drive/<directory>` with the keys `fossil_dir=true` and `rclone_pacer_min_sleep`. That storage differs from `gcd`:
  - the token and the other options come from the keys `rclone_*` and not from `gcd_token`;
  - deleted files go to the trash, unless `rclone_use_trash` is `false`;
  - a file moved to the name of an existing one doesn't replace it, and both stay.
- The chunks are listed one directory after another and not by several threads, so `check`, `prune` and the first `backup` start later on a large storage.
- The errors 401 and 408 and an exceeded daily or storage quota stop the command at once, not after minutes of retries. An exceeded rate and errors 5xx are still retried, but not a 429 without a reason, like an HTML page.

## rclone storages

`rclone://<backend>/<path>` opens a storage on any backend of rclone. `<backend>` is the name of the backend in rclone, such as `s3`, `onedrive` or `sftp`; `gcs` stands for `google cloud storage` and `gphotos` for `google photos`. `<path>` is the root of the storage on the backend and may be empty.

The path goes to the backend as it is, without decoding, and a control character in the URL is an error. An empty path on `local` is the directory in which the command runs.

On `local` and `sftp` an absolute path needs a second slash. With one slash it starts from the directory in which the command runs on `local` and from the home directory of the user on `sftp`. Only on `local` a Windows path with a drive letter takes one slash, `rclone://local/C:/backup`.

```bash
duplicacy init my-repository rclone://local//srv/backup
```

The storage keeps metadata in the local cache unless the backend is the local disk. Only the local disk counts as strongly consistent. On another backend `prune` deletes a fossil collection only when the new snapshots that it waits for have ended more than 12 hours after it, not just after it; `prune -exclusive` doesn't wait.

### Options

Every option of the backend is read under the name `rclone_<option>`, where `<option>` is the name in the rclone config file. The first value found is used:

- the environment variable `DUPLICACY_RCLONE_<OPTION>`, or `DUPLICACY_<STORAGE>_RCLONE_<OPTION>` for a storage other than `default`;
- the key `rclone_<option>` of the storage in the preferences, for a storage other than `default` also `<storage>_rclone_<option>`, which goes first;
- the key `rclone_<option>` of the keyring, for a storage other than `default` only `<storage>_rclone_<option>`.

Some backends read options that rclone doesn't describe, and they are read the same way, such as `token` of `internxt`, `configVersion`, `tokenURL`, `device` and `mountpoint` of `jottacloud` and `token` and `captcha_token` of `pikpak`.

`jottacloud` needs `token` and `configVersion`: `1` for the current authentication, `0` for the legacy one. With `0`, leave `client_id` and `client_secret` unset: only the credentials built into rclone work.

`init` and `add` take the options from the environment or the keyring, since the storage has no keys yet. Duplicacy adds no option to the keyring: an entry that you add there needs the service `duplicacy`, and on Windows use the environment. Later the options can be kept in the preferences:

```bash
export DUPLICACY_RCLONE_PROVIDER=Minio DUPLICACY_RCLONE_ENDPOINT=http://127.0.0.1:9000
export DUPLICACY_RCLONE_ACCESS_KEY_ID=user DUPLICACY_RCLONE_SECRET_ACCESS_KEY=password
duplicacy init my-repository rclone://s3/bucket/path
duplicacy set -key rclone_provider -value Minio
```

Duplicacy never asks for an option and saves none of the given ones, except a [renewed `token`](#renewed-oauth-tokens). An empty value counts as unset. rclone reports a missing option when it opens the storage or at a later request. `ask_password` has no effect: give the password of `ftp` or `sftp` as `pass`. A command that an option names, such as `ssh` of `sftp`, may still ask: give `ssh` `-o BatchMode=yes`.

The rclone config file and the variables `RCLONE_<BACKEND>_*` and `RCLONE_CONFIG_*` don't change the options of the storage itself.

Don't name a storage `rclone`: the variables of its passwords would be the same as those of the options of the storage `default`.

Give passwords as plain text: Duplicacy obscures them for rclone. This covers the options that rclone marks as passwords and `mnemonic` of `internxt`, but not `file_password` and `folder_password` of `fichier`, which rclone uses as they are.

The errors of the storage show `***` instead of the values of its own options. The records of rclone itself, `RCLONE_LOG`, are not changed and may show an address with a secret in it.

### Renewed OAuth tokens

A backend with OAuth, such as `onedrive`, renews its `token` while it works. The CLI saves the new token where it has read the old one: under the same key of the preferences or of the keyring, also with `-background` and `no_save_password`. Nothing else in the preferences file changes.

Only a token that the storage has had is replaced. Another one, such as one that a parallel command or `set` has written, stays, with one `INFO` record `RCLONE_TOKEN`.

A token that can't be saved gives one warning `RCLONE_TOKEN` for the storage, and the command goes on. A service with one-time tokens, such as `box` or `jottacloud`, may then reject the old token in a later command. This happens:

- with a token from an environment variable: keep it in the preferences or in the keyring instead;
- if the preferences file can't be replaced, for example when its directory is read-only or the user may not keep its owner and group.

`init` and `add` may renew a one-time token that the environment gives them. Then put a newly issued one into the preferences:

```bash
duplicacy set -storage my-storage -key rclone_token -value '{"access_token":"…"}'
```

The builds for macOS and FreeBSD have no keyring, so there the preferences are the only place where a token is saved.

Limitations:

- Every storage needs its own token, issued separately, even for the same account. `copy` between two storages with the same one-time token breaks its renewal.
- Two commands that use one one-time token at the same time can break the renewal for each other.
- Two commands that change the preferences file or the keyring file at the same time can lose each other's change. For example, `set` of another key during a backup can write the old token back.
- Only `token` is saved. `mega`, `protondrive`, `pikpak` and `iclouddrive` also change other options, which are lost, so they may sign in again in every command. So is the expiry time of the token of `filefabric` and `shade`.
- `sftp` with `rclone_pin_host_key` doesn't save `host_keys` and accepts the server key anew in every command.
  - Put the key into `rclone_host_keys` yourself as `<algorithm> <base64 key>`, the second and third fields of a `known_hosts` line. Separate several keys with commas.
  - Then remove `rclone_pin_host_key`: with it a key of another algorithm is accepted unchecked.
- With NFSv4 lists on Linux or ACLs on macOS and FreeBSD, a renewed token leaves `preferences` only its mode and the entries inherited from the directory. So restrict access on the directory, not on the file.
- On Windows a damaged keyring file isn't overwritten: delete it and enter the passwords again.
- A killed command may leave `preferences.<number>.tmp` with the token next to the preferences file, or on Windows `keyring.<number>.tmp` next to the keyring file. Delete it.

### Fossils in separate directories

A fossil is kept next to its chunk as `<chunk>.fsl`. With the key `fossil_dir` set to `true` it goes to `fossils/`, and that of a metadata chunk to `metadata-fossils/`, as in the storages of the scheme `gcd` and the native OneDrive storage. Set it to open such a storage:

```bash
duplicacy set -storage my-storage -key fossil_dir -value true
```

The environment variable is `DUPLICACY_FOSSIL_DIR`, or `DUPLICACY_<STORAGE>_FOSSIL_DIR` for a storage other than `default`. `false` is the same as no key, and any other value is an error. Every client of the storage needs the same value.

On `rclone://local` the directory `fossils/` must be on the same file system as `chunks/`, and `metadata-fossils/` on that of `metadata/`. Otherwise `prune` can't make a fossil and fails, and the chunk stays. A full copy of it, `<chunk>.fsl.<8 letters>.tmp`, is left next to it, and only `prune -exhaustive` removes that: with `-exclusive` at once, otherwise in a later prune after a new backup.

Set the key before the first `prune`. To change it later, run `duplicacy prune -storage my-storage -exclusive -exhaustive` with the old value while nothing else uses the storage: it deletes the unused fossils and turns the needed ones back into chunks.

After a change without such a prune the old fossils stay in the storage, although `prune` may report them as removed, and `check`, `restore` and `copy` don't find a chunk that is only an old fossil. The old value of the key makes them available again.

### Wrapping backends

`alias`, `archive`, `cache`, `chunker`, `combine`, `compress`, `crypt`, `hasher` and `union` open the storage inside them through rclone, from `remote` or `upstreams`. Give it as `:backend,option=value:path`, or as `name:path` with the variables `RCLONE_CONFIG_<NAME>_TYPE` and `RCLONE_CONFIG_<NAME>_<OPTION>`. `RCLONE_<BACKEND>_*` apply to it too.

Obscure with `rclone obscure` the same options that Duplicacy obscures for rclone, with the same exceptions as in the paragraph "Give passwords as plain text" under Options: `file_password` and `folder_password` of `fichier` stay plain text.

The values of the inner options aren't hidden in errors, and `ask_password` of an inner `ftp` or `sftp` still asks. A token that the inner storage renews is used until it expires, but it isn't saved: `RcloneOptionFunction` doesn't get it, so the next renewal, also in the same command, may start from the old one, which a service with one-time tokens rejects. The CLI reads no rclone config file.

`hasher` reports itself as the local disk whatever it wraps, so the metadata isn't cached and `prune` doesn't add the 12 hours.

### Differences between the backends

- `rclone://b2` is not compatible with `b2://`: the native storage hides a file to make a fossil, while this one renames it. Don't open a storage of one with the other.
- `dropbox`, `box`, `onedrive` and `yandex` don't replace an existing file when they move another one to its name: the move fails, and both files stay.
- `drive` and `mega` keep both files under the same name after such a move. Only the scheme `gcd` deletes the old one.
- `cache` with a non-empty `tmp_upload_path` is not supported; see `006-rclone-storage` below.
- `compress` and `chunker` over the `sftp` backend, and `union` with writes to several storages, should not be used:
  - `pkg/sftp`, the SFTP library of rclone `v1.76.0`, can lose the refusal of the server to write, for example on a full disk, and then a small file is silently truncated;
  - the `sftp` backend and the `sftp://` and `sftpc://` schemes are protected by a check of the size of the written file.

## List of patches

- `001-general-failure` – fixes of upstream defects, one paragraph each.

  `-exclude-by-attribute` works on Linux: the `user.duplicacy_exclude` attribute (`setfattr -n user.duplicacy_exclude <file>`) is matched with its namespace, as `github.com/pkg/xattr` returns it. `TestEntryExcludeByAttribute` sets the Linux attribute through `github.com/pkg/xattr`, the library of the production code, and fails on its errors: `github.com/gilbertchen/xattr` reports every successful `setxattr` on Linux as `errno 0`.

  Integration tests run under `set -euo pipefail` and accept `TEST_ZONE` from the environment; `resume_test.sh` no longer fails on the missing `file3`, requires its three deliberately failing backups to fail and uses files of up to 199 bytes, so a run with fewer than eleven chunks is practically impossible.

  `duplicacy_main.go` logs script output through a constant `%s` format, so the vet checks of `go test` pass with Go 1.26.

  `TestChunkOperator` sets the global logging level to `INFO` instead of `DEBUG`, which leaked TRACE and DEBUG output into every later test and flooded CI logs; a comment there explains switching back to `DEBUG` to investigate its failures and the alternative of a deferred reset to `INFO`.

  On `arm64` a shard of a chunk with erasure coding whose hash doesn't match is checked against the wrong hashes that the official `arm64` binaries of Duplicacy 3.0.1 and 3.0.0 and the macOS one of 2.7.2 wrote. Such a chunk is read with the warning `Hash for shard <n> was calculated with a wrong version of highwayhash`, once per chunk, and `check -chunks -rewrite` rewrites it with the right hashes, as upstream intends.

  A chunk read this way is not recorded as verified, and a snapshot file is not cached, so a later `check -chunks -rewrite` rewrites them. A snapshot file that is already in the cache of a remote storage, as after a backup by 3.0.1, is not read again: delete `.duplicacy/cache` before `-rewrite`.

  Upstream computes these hashes with the fork `github.com/gilbertchen/highwayhash`, whose assembly loads its table from the address of a Go function, so the bytes it gets depend on the Go toolchain and the build. The builds `p001` to `p003` matched no such chunk and couldn't read such a storage at all (`Not enough chunk data for recover`), and Go 1.27 doesn't link the fork on `arm64`.

  The patch replaces the fork with the internal package `src/internal/highwayhash`: pure Go code that repeats the `arm64` assembly of the fork with the 48 bytes that those official binaries load instead of its table, under the Apache License 2.0 of the fork. The module no longer requires `github.com/gilbertchen/highwayhash`; the release builds of every platform use Go 1.27.5.

  As in upstream, `check -chunks -rewrite` may leave the previous version of a replaced chunk file in the storage, so the storage may take more space after it.

- `002-worker-errors` – a panic of a worker task or of a background goroutine no longer exits the process from its goroutine: the operation raises it again in the goroutine that called it.

  This covers `Backup`, `Restore`, `CheckSnapshots`, `Diff`, `PruneSnapshots`, `ListSnapshots`, `ShowHistory`, `CopySnapshots` and `Benchmark`. The recorded panic is not raised if the operation has already returned or panicked by itself.

  The CLI exits with the same code and prints the panic of a worker no more than once, as upstream does, while a program embedding the library can recover it.

  Chunk uploads of `Backup` skip the queued uploads once an upload failure has been recorded. They keep the first recorded failure, and later ones are not raised.

  Chunk downloads of these operations, including the snapshot sequences downloaded through the operator of the snapshot manager, skip the queued downloads once a task has failed. Unless failures are allowed, they raise a failed download.

  A panic of the local and remote listing goroutines of `Backup` and `Restore`, of the local listing of `Diff` and of the verifying goroutines of `CheckSnapshots` is raised again in the same way.

  The delete, fossilize and resurrect tasks of `PruneSnapshots` raise their errors before the prune returns, so that no fossil collection is saved after such a failure. A chunk that can't be deleted remains a warning.

  The chunk downloads and uploads of `CopySnapshots` keep the first failed chunk of either, raise it and stop adding and running chunks once a chunk of either has failed. The uploading and downloading goroutines of `Benchmark` raise a failed chunk instead of reporting success.

  After such a failure no goroutine of the operation is left behind. These operations keep an operator that the snapshot manager had before them, but not its failures, nor the fossils collected by a prune.

  So `CheckSnapshots`, `Diff`, `PruneSnapshots`, `ListSnapshots` and `ShowHistory` no longer stop and remove that operator, and `PrintFile` stops and removes an operator that it has created, as the other operations do.

  `CheckSnapshots`, `Diff`, `PruneSnapshots`, `ListSnapshots`, `ShowHistory`, `Backup`, `Restore` and `PrintFile` replace an operator stopped by an earlier operation, or clear the failures that an earlier operation has left on it, when they start. Before, they blocked or reported a failure of another operation.

  `Restore` also no longer leaves a worker blocked by a chunk prefetched for a skipped file.

  `CopySnapshots` likewise keeps an operator that the source snapshot manager had before it, but not its failures. When it starts, it replaces a stopped one or clears the failures left on it, and it stops the operator that it has created to download the snapshot sequences.

  The count of copied chunks of `CopySnapshots`, which the uploading goroutines increase, is updated atomically.

  With allowed failures a failed download remains a warning: `Restore` counts the failed files, and `CheckSnapshots` reports the corrupted chunks as an error. The worker no longer returns the broken chunk to the chunk pool after passing it to the receiver, which returns it too, so two workers can't get the same chunk.

  The local listing closes its channel also when it can't read the top directory, so that `Backup`, `Restore` and `Diff` don't block on it. After a failure the local listing of `Backup` and `Restore` stops at the entry that it is sending instead of listing the rest of the repository.

  The exported `(*Snapshot).ListLocalFiles` and `ListEntries` have got a parameter `stop <-chan struct{}`, where `nil` means a listing without a stop.

  The listing of a revision no longer returns a chunk to the chunk pool twice when the download of its next chunk fails. `Backup` closes the file of its list of entries on any exit unless `RunAtError` is set to save the incomplete snapshot with it.

  A deferred cleanup of an operation that panics by itself, such as through `LogFunction`, no longer replaces the panic of the operation.

  An entry of the level `ERROR` or above is raised as an `Exception` also after a `LogFunction` that returns, as it is without one. So an operation of a program that sets `LogFunction` stops at the error instead of going on with a wrong state, such as a backup that overwrites the latest revision because it can't be read.

  `SuppressLog` and the `-suppress` option hide only the entries up to `WARN`. An entry of the level `ERROR` or above is not hidden by them and stops the operation as well, so the CLI no longer goes on after a suppressed error, such as a `check` that reports success although chunks are corrupted.

  The patch also fixes three `go vet` findings of upstream: the `json` tags of `DataShards` and `ParityShards` are written with double quotes and keep their keys, and the `fmt.Errorf` result in `CheckSnapshot` is no longer discarded. The entry check errors there are still not returned, as in upstream.

  The test of the deferred return of a chunk to the full pool fills the pool without blocking and checks with one thread, so that a second thread can't take a chunk from the full pool before the return logs, and it no longer hangs or fails on four CPUs, where the pool holds 64 chunks.

- `003-progress-callback` – the package variable `ProgressFunction func(ProgressEvent)`, unless nil, receives structured progress events of `Backup`, `CopySnapshots`, `Restore`, `CheckSnapshots` with `checkChunks` or `checkFiles` and `PruneSnapshots`, so that a consumer of the module doesn't parse log messages: a start with the known totals; a step for each file chunk of `Backup`, uploaded or skipped, each chunk that `CopySnapshots` copies, each file chunk that `Restore` or `CheckSnapshots` with `checkFiles` downloads and each chunk that `CheckSnapshots` with `checkChunks` verifies, with its length, the bytes written to the storage (always 0 for `Restore`, `CheckSnapshots` and `PruneSnapshots`, even if `CheckSnapshots` with `rewriteChunks` rewrites a corrupted chunk), whether it was skipped, whether it is a metadata chunk and its id, and a step for each delete, fossilize or resurrect task of `PruneSnapshots` that succeeds or finds its result already there, with its action, whether it found its result already there, whether its chunk is a metadata chunk and its id – a task that fails, such as a delete task that fails to remove its file or a fossilize or resurrect task that fails to move it, has no step, while a fossilize or resurrect task that finds its result already there reports it even if it fails to remove the chunk file left over; and an end with the number and length of the new file and metadata chunks of `Backup` or the copied chunks, the bytes written to the storage, the number of chunks that `Restore` has downloaded, a chunk prefetched for a file that it then skips as unchanged included, so that it may differ from the count of `RESTORE_STATS`, plus those that it couldn't download intact if it has failures, or that `CheckSnapshots` with `checkChunks` has to verify, and the failures: the skipped files and directories that `BACKUP_SKIPPED` of `Backup` reports, the files that `Restore` failed to restore, as many as it returns, the corrupted chunks that `SNAPSHOT_VERIFY` of `CheckSnapshots` with `checkChunks` reports, the files of all revisions that `CheckSnapshots` with `checkFiles` failed to verify and the delete tasks of `PruneSnapshots` that failed to remove the files of their chunks, each logged as a `CHUNK_DELETE` warning; a dry run of `Backup` reports the bytes that it would write. The operation, the kind of an event and the action of a step are string types with exported constants, and the numbers are `int64`. The hook is called regardless of `showStatistics`, `RunInBackground` and the logging level, possibly concurrently from the worker goroutines and the goroutine that runs the operation; a start without an end means that the operation failed or was canceled, but an end doesn't mean a success: `Restore` and `CheckSnapshots` with `checkChunks` report their failures in the end, after which a check with corrupted chunks fails, `CheckSnapshots` with `checkFiles` reports the files that failed to verify in the end and returns `true`, and `PruneSnapshots` with no revision to delete reports its end and returns `false`, while `CheckSnapshots` with `checkFiles` that finds chunks of size 0 fails with `SNAPSHOT_CHECK` before its end; a panic of the hook is raised by the operation like any other panic of it. The counters of the new metadata chunks in `UploadSnapshot`, which the worker goroutines updated without synchronization, are updated under a lock, so that the end and `BACKUP_STATS` count every metadata chunk. Log messages are unchanged.
- `004-cancel` – `RequestCancel()` asks the running `Backup`, `CopySnapshots`, `Restore`, `CheckSnapshots` or `PruneSnapshots` of a program that embeds the module to stop; it may be called from any goroutine, `ProgressFunction` included, and doesn't block. The operation stops adding new tasks at its next check, lets the tasks already queued finish and panics in the goroutine that called it with an `Exception` whose `LogID` is `CancelLogID` (`OPERATION_CANCELED`), logged through `LOG_ERROR`, so that `LogFunction` receives it; a failure that a worker has already recorded is raised instead. A cancellation requested before the operation starts is raised before anything is changed, while one requested after its last check doesn't stop it; `PruneSnapshots` may log `DELETE_PARAMETERS` and `DELETE_OPTIONS` before it raises a cancellation requested before it starts. The request stays set until `ResetCancel()`: an operation doesn't clear it, so the consumer calls `ResetCancel()` before the next operation, and `IsCancelRequested()` reports it. `Backup` checks the request while it compares the local and the remote files, before each file and each chunk that it packs and, after the queued chunks have been uploaded, before it uploads the snapshot; no revision is created. A hash backup – the first one or one with `-hash` – that is canceled after it has started packing tries to save its incomplete snapshot, unless it is a dry run, and the next hash backup of the repository resumes it; if the saving fails, it only logs an `INCOMPLETE_SAVE` warning and that backup packs the files again, skipping the chunks that are already in the storage. A cancellation raised by a check of the comparison saves nothing and stops the listing of the local files, so `Backup` returns without listing the rest of the tree; one requested after the last check of the comparison, from the start event of `ProgressFunction` for example, is raised by the first check of the packing, so a hash backup that isn't a dry run tries to save its incomplete snapshot then. `CopySnapshots` checks it before adding each chunk and before writing the revisions, so a canceled copy writes no revision and the next copy copies only the missing chunks. `Restore` checks it while it compares the local and the remote files, before each file and before it deletes the extra files and restores the metadata of the directories, so the files restored before stay, and so do the directories and the symbolic links that the comparison has already created, while the extra files aren't deleted and the metadata of the directories isn't restored; a cancellation raised by a check of the comparison also stops the listing of the local files, so `Restore` returns without listing the rest of the tree. A restore through a temporary file also checks it before it writes each chunk downloaded from the storage, while the chunks already prefetched are still downloaded, and leaves the target as it was, removing the temporary file; chunks copied from the existing file aren't checked. An in-place restore, whether explicit or forced by `Restore` even with `inPlace` false when `GetDuplicacyPreferencePath()` doesn't start with `top`, writes into the target and stops only between files, so a large file is completed first. `CheckSnapshots` checks it before it downloads each revision file, before it checks each revision and, with `checkChunks`, before it queues each chunk; the chunks already queued are verified, and only the intact ones are saved to the list of verified chunks, so the next check skips only them. With `checkFiles` a revision is verified as a whole, so the check stops only between revisions. `PruneSnapshots` checks it before it lists the revisions of each snapshot ID and before it downloads each revision file, between the old fossil collections, where it first waits for the tasks of the previous ones, before it chooses the revisions to delete and for each snapshot ID while choosing them, before it reads the chunks of each revision and, in the non-exhaustive mode, once more before it fossilizes or deletes the first chunk; in the exhaustive mode it checks it before it lists each chunk directory and after the listing until it adds the first fossilize, delete or resurrect task, which a dry run never adds. A prune canceled after it has created its log writes `Prune canceled` there, unless a failure of its tasks is raised instead. A canceled prune changes the storage at most through the old fossil collections it has already processed, none with `collectOnly`, and not at all in a dry run: the fossils and temporary files of such a collection that is eligible for deletion, which is a collection that has passed the deletion criteria or, in the exclusive mode, any collection, may be deleted or the fossils turned back into chunks, while a collection that isn't eligible is left as it is. In the local directory of the collections in the snapshot cache, not in the storage, a canceled prune has removed at most the file of a processed collection that is eligible, except in a dry run, and the file of a collection that lists a revision that still exists, in a dry run too and without touching the fossils of that collection; with `collectOnly` it touches no file of the collections. The tasks of an old collection are a step that ends before the check ahead of the next collection, so a request made while they run cancels the prune if another collection or a later check follows. The chunks, the new fossil collection and the deletion of the revision files are one step that isn't stopped, since stopping it would leave fossils without a collection or, in the exclusive mode, revisions whose chunks are deleted. It starts after the last check before the first fossilize or delete task of the revisions to delete in the non-exhaustive mode and with the first fossilize, delete or resurrect task of the chunk scan in the exhaustive mode: a request made then lets the prune complete and return `true`, and so does one made with `deleteOnly` after the check of the last old collection. A canceled operation reports no end through `ProgressFunction`, and one canceled before its start reports no events at all. Other operations and the CLI don't use the request.
- `005-library-embedding` – importing the package no longer connects to D-Bus or changes the output of the standard `log`, and an `Exception` keeps the error that caused it.

  Importing starts no process, with one exception since patch `006`: without a value of `HOME`, on every platform but Windows, the `init` of rclone looks for the home directory with commands, also when `RCLONE_CONFIG` is set. They are `getent`, and `sh` if the answer of `getent` has no home field; on macOS `sh`, which runs `dscl`.

  The `init()` of the library still reads the environment variables `DUPLICACY_SKIP_FILE_HASH` and `DUPLICACY_DECRYPT_WITH_HMACSHA256` and sets `SkipFileHash` and `DecryptWithHMACSHA256`, as before.

  On every platform but Windows the library no longer imports `github.com/gilbertchen/keyring`. Its `init()` on Linux connects to the D-Bus session bus and may start a D-Bus daemon. With a session bus but no Secret Service, it makes `go test -race` of a package that imports the library report a data race.

  The library reads and stores the passwords of the keyring only through the package variables `KeyringGet func(key string) (string, error)` and `KeyringSet func(key string, value string) error`. The CLI sets them in its `init()` to `keyring.Get` and `keyring.Set` with the service `duplicacy`, so it keeps its passwords in the keyring as before.

  A nil `KeyringGet` means that no value is stored, and a nil `KeyringSet` stores nothing. A nil `KeyringGet` or an error of either is logged at the `DEBUG` level like a failure of the keyring before. The value that `KeyringGet` returns with an error is used as is.

  Windows builds keep the keyring file of `SetKeyringFile` and have no such variables.

  The library no longer redirects the standard `log` in its `init()`. `RedirectStandardLog()` clears the flags of the standard `log` and sends its lines to the Duplicacy log: a line `[ID] text` as an `INFO` entry with the ID `ID`, and any other line as an `INFO` entry `LOG_DEFAULT`. The CLI calls it in its `init()`, so its output is unchanged.

  The field `Err` of an `Exception` holds the last argument of its entry that implements `error`, or nil if no argument does, and the method `Unwrap()` returns it. So a program that recovers the `Exception` can tell the cause by its type with `errors.As` and `errors.Is`, such as a `*net.OpError` of a refused SFTP connection or a `*os.PathError` of a file storage.

  The message, the log ID and the level are unchanged, and `Exception` doesn't implement `error`, so a panic with it is printed as before.

  `DownloadConfig` and the code with which `CreateStorage` creates the Dropbox, Hubic and OneDrive storages wrap errors with `%w` instead of `%v`, with the same text. So `errors.As` and `errors.Is` also find the errors of these backends, of decrypting and parsing the config and of its RSA public key.

  A branch of a shared function that only other operations run keeps `%v`. The storages on rclone wrap the errors of rclone, as described in `006-rclone-storage`.

  With `RunInBackground` an SFTP storage takes the SSH password and the private key file from the environment variables `DUPLICACY_*` and the `Keys` of the preference as well as from the keyring, as without `RunInBackground`:

  - it tries the password and keyboard-interactive logins if `ssh_password` is set in any of them;
  - it tries the public key login if `ssh_key_file` is set in any of them or `SSH_AUTH_SOCK` is set;
  - the order is the same as without `RunInBackground`: the public key login goes first only if `ssh_key_file` is set in the environment or the `Keys`.

  The names are those that `GetPassword` reads:

  - the environment variables `DUPLICACY_SSH_PASSWORD` and `DUPLICACY_SSH_KEY_FILE`, or `DUPLICACY_<STORAGE>_SSH_PASSWORD` and `DUPLICACY_<STORAGE>_SSH_KEY_FILE` for a storage other than `default`;
  - the keys `ssh_password` and `ssh_key_file` of the keyring, with the prefix `<storage>_` for a storage other than `default`;
  - the same keys of the `Keys`, for a storage other than `default` with or without this prefix.

  Before, only the keyring and `SSH_AUTH_SOCK` decided which logins were tried. A password set only in the environment or the `Keys` wasn't tried without one in the keyring, and a key file set only there wasn't tried without one in the keyring or `SSH_AUTH_SOCK`.

  This also changes the CLI: with `-background` it now logs in to an SFTP storage with a password or a key file from these environment variables or from the keys of the preferences in these cases too.

- `006-rclone-storage` – the exported `CreateRcloneStorage(storageName, backend, root, options, threads)` opens `root` on a file system of the rclone backend `backend`, which must be registered in the process, through `RegInfo.NewFs` with the `options` over the defaults of the backend, which neither the rclone config file nor the `RCLONE_*` environment variables change; [a wrapping backend](#wrapping-backends) reads them for the storage inside it. The global configuration of rclone that `fs.GetConfig` returns for the context still applies, such as `--links` or `--no-check-certificate`: rclone fills it from the `RCLONE_*` variables of its global flags, and a program may replace it with `fs.AddConfig` in the context that `RcloneContextFunction` returns. A root that is an existing file is an error wrapping `fs.ErrorIsFile`. The package variable `RcloneContextFunction`, unless nil, gives the base context and the name of the file system for the storage name; the backend gets the context without its cancellation, and by default `context.Background()` and the storage name. The storage reads: `ListFiles` lists one level, subdirectories end with `/` and have the size 0, `snapshots/` gives only subdirectories, `snapshots/<id>/` only files, and a missing directory has no entries; `GetFileInfo` reports a missing object as not existing without an error and a directory only on backends that keep directories, such as `local`, or report its marker as `fs.ErrorNotAFile`; `DownloadFile` reads an object into the chunk. Errors of rclone are wrapped with `%w`, so `Exception.Err` keeps them, and a chunk download is retried on `io.ErrUnexpectedEOF` also when a storage wraps it. The storage has the defaults of `rclone://`: nesting levels `[0], 0`, and the exported fields `CacheNeeded` (false on the local disk) and `StrongConsistent` (true on the local disk) give `IsCacheNeeded` and `IsStrongConsistent`; `IsFastListing` reports whether the backend has `ListR`. With this patch the library imports only `fs`, `fs/config/configmap`, `fs/config/obscure` and `fs/object` of rclone, and it never calls `fs.SetLogger`, `atexit` or `accounting`: the program configures rclone.

  `CreateStorage` opens `rclone://<backend>/<path>` with this storage and reads the options and `fossil_dir` as described in [rclone storages](#rclone-storages). It works with any backend that the program has registered, and another one is a `STORAGE_CREATE` error with its name.

  The options that the backend of the storage changes, such as a renewed OAuth token, take effect in the running storage at once. The package variable `RcloneOptionFunction`, unless nil, gets each change with the name of the storage, in the order of the changes and from any goroutine, so that a program can save it. The calls for storages of one name come one at a time.

  Of the other schemes only `gcs` and `gcd` call it, with the renewed `token` of a `gcs_token` or `gcd_token` file. A program must not save it as the option `rclone_token`: these storages read no `rclone_*` options.

  The CLI sets it to the exported `SaveRcloneToken`, which saves the option `token` where `CreateStorage` has read it, only during such a call and only over a token that the storage has had. In the preference file it replaces only the bytes of this value, and `SavePreferences` keeps a token saved this way.

  A loaded `Preference` remembers its directory and gets the token there, while one that the program has built belongs to the current preference path. On Windows the storage also remembers the keyring file that it has read the token from.

  `LoadPreferences` replaces `Preferences` with the file that it reads instead of merging the file into the previous ones, so no `keys` or other fields of one repository get into another. It and `SetDuplicacyPreferencePath` make a relative preference path absolute, so a later change of the working directory doesn't move the writes, and `Restore` makes a relative `top` absolute the same way before comparing it with the path.

  The preference file and the keyring file of Windows are replaced through a temporary file and a renaming. The mode and the owner stay, and on Linux also the POSIX ACL. NFSv4 lists on Linux and ACLs on macOS and FreeBSD are lost, and the new file gets the inheritable entries of its directory.

  On Windows the access list entries stay but are no longer inherited from the directory, and the user of the command becomes the owner.

  The exported field `FossilDirectory` of the storage, false by default, keeps the fossils in `fossils/` and `metadata-fossils/`. The callers of the storage see `<chunk>.fsl` in either case. A temporary file of a fossil is written next to the chunk, where `prune` finds it.

  The text of an error of the storage has `***` instead of the values of its options, their obscured forms and the fields of a token, except values of up to three characters of the options that aren't secret. `Unwrap` returns the error of rclone with the original text.

  `UploadFile` replaces an existing file, except as described below. On a backend that rclone marks as showing a file while it is being written (`PartialUploads`) and that can move files, such as `local` or `sftp`, it writes `<path>.<8 letters>.tmp` and moves it to the path, so an interrupted process or connection leaves no incomplete file under its name.

  Other backends write straight under the name. `hdfs` shows a file while it is being written but isn't marked so, and an interrupted write may leave an incomplete file there. When it overwrites a file, `hdfs` deletes the old one first, so an interrupted overwrite loses the old copy as well.

  Unlike the file storage, the adapter doesn't sync the data to disk: after a power failure or a system crash, the file may be incomplete. `prune -exhaustive` removes the `.tmp` files left in the directories of the chunks: with `-exclusive` at once, otherwise in a later prune together with the fossils. It never removes those in `snapshots/` and in the root of the storage.

  If the move fails and the file is not found or can't be checked, the `.tmp` file isn't deleted and the error names it. The existing file may be gone by then: an SFTP server without `posix-rename@openssh.com` removes it before the renaming. Look at the storage: if the file is missing and the `.tmp` file is there, rename the `.tmp` file to the name of the file.

  `MoveFile` moves the file on the server, or copies it on the server and removes the source, or, if the backend can do neither, downloads and uploads it. It fails if the source is missing, except when the source and target are equal after `path.Clean`: then it returns nil without touching the backend, even if the file is missing.

  `DeleteFile` accepts a missing file, and `CreateDirectory` does nothing on a backend that can't keep an empty directory.

  `MoveFile` replaces an existing target only if the backend does so: `dropbox`, `box`, `onedrive` and `yandex` return an error and keep both files, which `prune` and `check` cope with as with the native Dropbox storage. If the move of a backend with temporary files doesn't replace either, `UploadFile` over an existing file returns an error and deletes the `.tmp` file.

  `SetRateLimits` limits the storage like the others: the limit in KiB/s is divided by the number of threads without a remainder, so a limit below the number of threads is no limit.

  The CLI imports every backend of rclone, which makes the `linux-amd64` binary about 77 MB instead of the 40 MB of Duplicacy 3.3.1. It writes the records of rclone to its log with the ID `RCLONE_LOG`: warnings and errors as `WARN`, notices as `INFO`, information as `TRACE` and debug records as `DEBUG`.

  The options `-v` and `-d` don't change the level of rclone, which gives only notices and above by default: to see the rest, set `RCLONE_LOG_LEVEL=DEBUG` and use `-d`.

  The signal handler of rclone is off, so an interrupt works as without rclone.

  The CLI honors the `RCLONE_*` variables of the global flags of rclone, only for its rclone storages, the [S3 schemes](#s3-storages), [`gcs`, `azure`, `swift`, `storj` and `smb`](#gcs-azure-swift-storj-and-smb-storages), [`sftp` and `sftpc`](#sftp-storages) and [`gcd`](#google-drive-storages). These have an effect:

  - TLS and proxy: `RCLONE_CA_CERT`, `RCLONE_CLIENT_CERT`, `RCLONE_CLIENT_KEY`, `RCLONE_CLIENT_PASS`, `RCLONE_NO_CHECK_CERTIFICATE` and `RCLONE_HTTP_PROXY`;
  - connections: `RCLONE_CONTIMEOUT`, `RCLONE_TIMEOUT`, `RCLONE_EXPECT_CONTINUE_TIMEOUT`, `RCLONE_LOW_LEVEL_RETRIES`, `RCLONE_MAX_CONNECTIONS`, `RCLONE_TRANSFERS` and `RCLONE_CHECKERS`;
  - HTTP: `RCLONE_USER_AGENT`, `RCLONE_DISABLE_HTTP2`, `RCLONE_DISABLE_HTTP_KEEP_ALIVES`, `RCLONE_NO_GZIP_ENCODING` and `RCLONE_USE_COOKIES`;
  - other: `RCLONE_LINKS`, `RCLONE_METADATA`, `RCLONE_USE_SERVER_MODTIME`, `RCLONE_DUMP` and, only with the value `DEBUG`, `RCLONE_LOG_LEVEL`.

  The storage itself ignores these: `RCLONE_BWLIMIT` and `RCLONE_TPSLIMIT` (use `-limit-rate`), `RCLONE_IMMUTABLE`, `RCLONE_INPLACE`, `RCLONE_MAX_DELETE`, `RCLONE_MAX_TRANSFER` and `RCLONE_DISABLE`. A value that rclone can't parse is reported on the standard error, and all the flags of its group get their defaults.

  The CLI resets `RCLONE_DRY_RUN` and `RCLONE_INTERACTIVE`: with them some backends, such as `chunker`, skip a write and report success. `CreateRcloneStorage` returns an error if either is on in the configuration of the context. For a trial run, `backup` and `prune` have the `-dry-run` option.

  Some wrapping backends still honor other flags when they copy, move or check files through rclone:

  - `RCLONE_IGNORE_CHECKSUM=true` turns off the checksum check that `crypt` does after a write, and the one after a copy in `chunker`, `union` and `cache`;
  - `RCLONE_MAX_DELETE` can make `chunker` and `cache` fail when they delete a file as a part of a move;
  - `RCLONE_MAX_TRANSFER` can make a copy of `chunker`, `union` or `cache` fail;
  - `RCLONE_INPLACE=true` makes such a copy write straight under the final name.

  The `cache` backend with a non-empty `tmp_upload_path` is not supported, also inside wrapping backends. It reports success before the background upload ends, so a process exit can silently lose a backup. The upload honors `RCLONE_SIZE_ONLY`, `RCLONE_IGNORE_EXISTING`, `RCLONE_UPDATE` and `RCLONE_IMMUTABLE`, so the storage may keep an old file. rclone itself considers `cache` deprecated.

  `RCLONE_NO_CHECK_CERTIFICATE=true` turns off the TLS verification of every rclone storage and S3 scheme of the CLI and of `gcs`, `azure`, `swift` and `gcd`, also when it was set for rclone itself.

  `RCLONE_DUMP` together with `RCLONE_LOG_LEVEL=DEBUG` and `-d` writes HTTP requests and responses to the log: `auth` includes the authorization headers, `bodies` the content, and even without `auth` rclone hides only the headers `Authorization` and `X-Auth-Token`. Don't keep such a log.

- `007-rclone-backends` – `CreateStorage` opens the schemes of S3, GCS, Azure, Swift, Storj, SMB, SFTP and Google Drive with the storage of patch `006`, and their native storages are removed.

  The URLs, the keys and the layout of the storages stay. The schemes use these backends of rclone:

  - `s3`, `s3c`, `minio`, `minios` and `wasabi` use `s3`, as described in [S3 storages](#s3-storages);
  - `gcs` uses `google cloud storage`, `azure` uses `azureblob`, and `swift`, `storj` and `smb` use the backends of the same names, as described in [their section](#gcs-azure-swift-storj-and-smb-storages);
  - `sftp` and `sftpc` use `sftp`, as described in [SFTP storages](#sftp-storages);
  - `gcd` uses `drive`, as described in [Google Drive storages](#google-drive-storages).

  `samba://` is still a directory of the local system. The other schemes, such as `b2`, `one`, `dropbox` and `webdav`, keep their native storages.

  These exported names are removed with the native storages:

  - `S3Storage`, `S3CStorage`, `WasabiStorage`, `CreateS3Storage`, `CreateS3CStorage` and `CreateWasabiStorage`;
  - `GCSStorage`, `GCSConfig`, `CreateGCSStorage`, `AzureStorage` and `CreateAzureStorage`;
  - `SwiftStorage`, `CreateSwiftStorage`, `StorjStorage`, `CreateStorjStorage`, `SambaStorage` and `CreateSambaStorage`;
  - `SFTPStorage`, `CreateSFTPStorage`, `CreateSFTPStorageWithPassword` and `CloseSFTPStorage`;
  - `CreateGCDStorage`, `GCDStorage`, `GCDConfig`, `GCDFileMimeType`, `GCDDirectoryMimeType` and `GCDUserDrive`.

  `IsFastListing` of `sftp` and `sftpc` is true when all read nesting levels are at most 1, as for the native storage, although the backend has no `ListR`.

  The connections of an SFTP storage log in at the same time. Once the storage is opened, they take the passwords that opened it, don't ask again and try the method that has logged in first.

  The module no longer requires `aws-sdk-go`, `goamz`, `cloud.google.com/go/storage` and the old Azure SDK, so `Exception.Err` holds the errors of `aws-sdk-go-v2` instead of `awserr` and those of the libraries of rclone for the other schemes.

  Importing the library now registers the backends `s3`, `crypt`, `google cloud storage`, `azureblob`, `swift`, `storj`, `smb`, `sftp` and `drive` of rclone, so `rclone://s3` and the like work in every program that embeds it. It still registers no other backend. Besides the packages of patch `006` the library imports these backends, `fs/config/configstruct`, `fs/fserrors`, `fs/fshttp`, `fs/hash` and `lib/encoder`.

  The library doesn't configure the logger, the signal handlers or the accounting of rclone, which belong to the program. The `init` functions of the imported packages still set hooks such as `fs.ConfigFileGet` and `fs.StatsGroupFromContext`, and an upload of 200 MiB or more, which `s3` sends in parts, starts the signal handler of `lib/atexit`.

  Every S3 scheme gets the provider `Other` whatever the endpoint is, with `force_path_style` by the scheme and the `encoding` `Raw`, which keeps every character of the directory in the keys. The storage never creates a bucket or a directory marker.

  A download sends one `GET` and a deletion one `DELETE`, without a `HEAD` first, through a second file system of rclone with `no_head_object`, for which `CreateStorage` calls `RcloneContextFunction` once more. Its requests go one at a time until one has succeeded, since rclone switches the region of a bucket without synchronization.

  A listing that the server answers with 404, as for a missing bucket, is an error for these schemes and for `gcs`, `azure`, `swift` and `storj`: unlike on `rclone://`, it doesn't make the directory empty.

  The access grant of `storj` is requested without the context of `RcloneContextFunction`; everything else of the five schemes, of `sftp` and of `gcd` uses it, and `CreateStorage` calls the function once for each of them.

  `UploadFile` of every rclone storage, `rclone://` included, tries a temporary failure, a lost SSH connection or the S3 error `XAmzContentSHA256Mismatch` up to four times, with a new temporary file on a backend that needs one, and logs `UPLOAD_RETRY`. The waits are 1, 2 and 4 seconds. It doesn't retry after `RequestCancel` or a failed move.

  `DownloadFile` adds `io.ErrUnexpectedEOF` to the error of a lost SSH connection, also on `rclone://sftp`, so the download of a chunk is tried again, except after `RequestCancel`.

  `UploadFile` also gives the MD5 of the content to a backend that knows it, so that the server can check it, but not to one with partial uploads, such as `local` and `sftp`. S3 requires the MD5 for a bucket with object lock.

  If the renaming of a `.tmp` file fails on `rclone://local`, the error names the reason of the system, such as `file exists` for a directory with the name of the file. If a backend wraps `local` or the option `encoding` changes the name of the file, the error may still be only `can't move object - incompatible remotes`.

  The CLI starts without a home directory in silence. rclone looks for its config file, which the CLI doesn't read, while it is being initialized, and wrote three `ERROR` lines to the standard error if `HOME` wasn't set and `getent` wasn't in `PATH`. A program that embeds the library still gets them, unless `RCLONE_CONFIG` is set.

  A set `RCLONE_CONFIG` only removes these lines: rclone still searches for the home directory with the commands that patch `005` names.
