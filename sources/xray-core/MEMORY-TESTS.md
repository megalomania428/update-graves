# mKCP memory verification

<!-- markdownlint-disable MD013 -->
<!-- cspell:ignore mKCP SRTP DTLS RSS GOMAXPROCS GOTMPDIR ldflags trimpath buildid geosite goarch goroutines gotoolchain pythondontwritebytecode unkeyed vless xtls -->

## Scope

The historical manual runs below use `v24.11.11` (`0df2446f824dd657717d29ef99b8b47cf50b2364`) with patches 001 and 002 as server. Their client uses the same tag with patch 001 only and remains unchanged. Tests run on `coder@coding`, Linux amd64, using Go 1.23.3.

The automated post-build gate uses the official unchanged `v24.11.11` Linux x64 client. Its transport has neither memory patch 002 nor any client-side workaround. The server comes from the newly built release archive.

The mKCP settings are TTI 20 ms, capacities 5/20, read/write buffers 2 MiB, and SRTP or DTLS headers. MTU 1350, congestion disabled and absent seed are the tagged defaults. Upload means client to server; download means server to client.

The original production OOM was not captured. Small deterministic regressions reproduce the identified defects, and bounded application transfers check the patched server. A finite run cannot prove that every possible deployment is leak-free.

## Regression coverage

- ACK deduplication, bounded delivered-ACK replay, lost cumulative and selective ACKs, retransmissions and reordered data.
- Read-buffer limits with mismatched valid MTUs, rejected oversized segments and a one-byte reader; receive-window cleanup after termination.
- Concurrent close transitions, silent peer-closed expiry, idempotent termination and rejected input after termination.
- Multiple blocked readers and writers, changed or cleared deadlines, local close and peer termination.
- Retry cancellation during failing flushes and state transitions; ordinary successful retries and exhausted retry limits.
- Sequence and millisecond rollover, legacy numeric ACK behavior, repeated pre-wrap ACKs and bounded sequence spans near rollover.
- Activity-timer replacement, stale callbacks, concurrent shutdown, nil callbacks and prevention of task resurrection.

The existing dial/listen test now covers none, SRTP and DTLS headers with ten concurrent connections. Before the fix, the race detector reports concurrent header serialization in the tagged implementation. The patched header is shared through a serializer lock.

Initial regressions fail on tag plus patch 001. Expert-review regressions also fail on intermediate versions of patch 002. The final implementation passes without deleting assertions, skipping failing regressions or changing upstream expectations.

## Compatibility and pacing

A strict receive-edge experiment reduced download throughput at 50 ms RTT from about 83 to 45.45 Mbps. It was rejected. The patch preserves legacy burst pacing and logical write-buffer capacity instead of silently turning the memory fix into a bandwidth limit.

Legacy readers can resume without advertising their new receive edge. Probes are limited to one eligible segment per TTI, including when an older segment is waiting for its retransmission timeout. Read progress beyond an old edge must not be mistaken for a closed window.

Valid tag clients use MTUs no larger than 1460. Segments exceeding 2 KiB are rejected; valid payloads use 2 KiB backing arrays. Half the read budget reserves partial-read storage. This preserves the default 310-segment receive window instead of reducing throughput on delayed links.

Sequence reuse requires selective-ACK replay protection. After wrapping, stale upper-half ACKs cannot confirm new data; cumulative ACKs confirm delivery instead. Receiving-side ACK ordering also protects an unchanged client's numeric sequence comparisons.

## Build and checks

The full patch set applies to a clean pinned checkout without fuzz, rejected hunks or backup files. Before building, the resulting tree is identical to the edited patch-source tree.

```bash
R='/var/tmp/xray-mem-ad5e143722'
cd "${R}/c"
GOTOOLCHAIN=go1.23.3 CGO_ENABLED=0 GOMAXPROCS=6 go build -trimpath \
  -ldflags='-X github.com/xtls/xray-core/core.build=24.11.11-p002 -s -w -buildid=' \
  -o "${R}/bin/xray-server" ./main
GOTOOLCHAIN=go1.23.3 go vet \
  ./transport/internet/kcp ./common/signal ./common/buf
GOTOOLCHAIN=go1.23.3 CGO_ENABLED=1 GOMAXPROCS=6 \
  go test -race -count=3 -timeout=390s \
  ./transport/internet/kcp ./common/signal ./common/buf ./transport/pipe \
  ./transport/internet/headers/srtp ./transport/internet/headers/tls
GOTOOLCHAIN=go1.21.4 CGO_ENABLED=0 GOOS=windows GOARCH=amd64 \
  go build -trimpath -o "${R}/bin/xray-win7-smoke.exe" ./main
```

These historical checks passed targeted vet, repeated race tests and the Windows 7 compatibility cross-build. They did not build other platforms or run the Windows executable. The later automated-integration task successfully packaged all 34 platforms.

## Load stand

The stand uses loopback SOCKS, an unchanged VLESS/mKCP client, the patched server and a TCP source/sink. SHA-256 confirms every transferred byte. A watchdog stops owned processes on a 512 MiB RSS guard or a hard time limit; this polling guard is not a kernel memory ceiling.

Heap and goroutine profiles are collected through a loopback-only metrics route. Forced-GC heap samples are taken every 30 seconds in long runs. Profiles affect timing, and allocation totals are not treated as retained memory.

- Long runs send 3.3 GB per direction and header, with a nominal duration of 300 seconds and an 88 Mbps pacing target.
- Each header also has 120 sequential reconnects and a 30-second final drain.
- Three-flow runs use an aggregate 88 Mbps target; receiver-pause runs stop consumption for eight seconds and then verify recovery.
- Separate per-client UDP relays exercise 50 and 100 ms RTT. Delay tests use bounded packet queues and no malformed traffic.

The harness leaves raw JSON, heap profiles, goroutine profiles and intermediate failure logs under `/var/tmp/xray-mem-ad5e143722/results`. The executable is `/var/tmp/xray-mem-ad5e143722/bin/xray-server`; the harness is `check_mkcp.py` in that workspace.

```bash
R='/var/tmp/xray-mem-ad5e143722'
GOMAXPROCS=4 PYTHONDONTWRITEBYTECODE=1 python3 "${R}/check_mkcp.py" \
  --headers srtp --duration 300 --drain 30 --parallel 1 --reconnect 120 \
  --min-rate-ratio 0.92 --timeout 890 \
  --expect-client-sha256 \
  fb6d6000a39f1339c9a969a6f6cac8c98dc46846dfd9955d4adb55fb280bb70b
```

The transfer deadline includes pacing and profiling overhead. The minimum throughput assertion remains 80.96 Mbps; extending that deadline does not relax data-integrity or memory checks. Compilation and broad test runs are kept separate from the final sustained-traffic measurements.

Seven of eight isolated delay cases meet the throughput target. One 100 ms RTT SRTP download measures 56.583 Mbps, although a repeated 100 ms run reaches 83.421 Mbps. All transferred bytes verify in both runs. This throughput variation is recorded, not presented as a resolved memory defect.

## Measured results

The final server SHA-256 is `555cef5fc9332d8a803ff4a6ce7714753a32dbefa2f5d9daf0e558e60a89274f`. Every final run reports the same unchanged client SHA-256 shown in the command above.

- SRTP: 3.3 GB upload at 83.985 Mbps and 3.3 GB download at 84.009 Mbps.
- DTLS: 3.3 GB upload at 83.963 Mbps and 3.3 GB download at 83.953 Mbps.
- The four long transfers verify 13.2 GB. Post-GC live heap during steady traffic stays between 1.39 and 2.29 MiB; after draining it is about 1.40 MiB.
- After 120 reconnects per header, live heap is 1.53–1.57 MiB and the server has 14 goroutines. The main long-run RSS peak is 32.16 MiB.
- Three-flow runs reach 86.17–86.23 Mbps aggregate. All paused-reader transfers recover and verify their data; their lower average rates include the deliberate pause.

No growing live-heap or goroutine trend appears in these bounded runs. The read/write settings are not a process RSS limit: metadata, the UDP hub, allocation padding, dispatcher pipes and Go's reusable heap remain additional memory.

Raw final results are `accepted-long-srtp.json.log`, `accepted-long-dtls.json.log`, `accepted-parallel.json.log`, `accepted-paused-reader.json.log`, `accepted-rtt-*.json` and `accepted-summary.json` under the results directory.

## Automated post-build gate

The recipe order is `prepare`, `test`, `bin`, then `integration`. The last step runs `scripts/integration.sh` against the extracted Linux amd64 archive, not a separately compiled test server. It fails the build before the builder can upload release assets.

The pinned official ZIP supplies the legacy client and both geodata files. The extracted data hashes match the old recipe exactly; the client SHA-256 is `0f17386f051ca3534a869de4e6cadd86a5db455505a10c284bb9d5863ba0b605`.

- Main transfers verify exactly 777,000,000 bytes per direction and header, followed by 120 sequential reconnects per header.
- Three-flow cases retain 30 seconds of aggregate 88 Mbps traffic and six reconnects per header.
- Reader-pause cases retain 12 seconds of paced payload and an eight-second consumption pause.
- Delay relays retain 12-second transfers at 50 and 100 ms RTT, for both headers and directions.
- All cases use the previous TTI, capacities, buffer settings, streaming hashes and bounded relay queues.

SRTP and DTLS run concurrently within each scenario. Ordinary cases retain an 80.96 Mbps minimum; paused-reader cases retain their 44 Mbps minimum because elapsed time includes the deliberate pause. Cleanup drains last 30 seconds so session assertions do not confuse normal delayed teardown with leaked updaters.

Artificial-RTT cases enforce payload integrity, memory, session cleanup and deadlines, but their measured rates are diagnostic only. The recipe passes `--rtt-throughput-report-only` for these cases; the CLI rejects that option without a nonzero artificial RTT. JSON retains the reference speed bounds and whether each measurement met them.

The delay relay adds propagation delay with fair, bounded socket draining and a 2,048-packet queue. It imposes no bandwidth cap. Reports include actual socket receive-buffer sizes, observed UDP drops and forwarding lateness. Drop counts are lower bounds because Linux reports them only on a later received datagram.

The server's post-GC live heap must remain within its initial baseline plus 32 MiB during traffic and plus 4 MiB after draining. Drained goroutines must not exceed the initial baseline plus four, and no `kcp.(*Updater).run` stack may remain. Each process also has the historical 512 MiB RSS polling guard and a hard run deadline.

Reports and profiles live below `${RUNNER_TEMP}/xray-integration`, or the temporary directory outside Actions. The build workflow retains them for seven days as `xray-integration-all`; they are not release assets. Harness unit tests run in the repository-test workflow without starting Xray or transferring traffic.

The 777 MB volume is a reduced post-fix integration check, not an established reproducer of the original leak. No matching long-run upstream negative control was collected. The historical 3.3 GB measurements therefore remain separate evidence rather than results attributed to this automated gate.

## Harness regression checks

The package-aware self-tests cover guardrails independently of real Xray traffic. Reviewer-found failures were captured before correction and passed afterward; ordinary and optimized Python runs retain the same assertions.

- Live profiles require complete HTTP bodies and symbol-confirmed terminal stack roots, including elided `runtime.goexit` frames; truncated stacks cannot hide connection updaters.
- Steady-heap sampling continues until delivery finishes, includes the final live sample and checks slow reconnect traffic as well as periodic reconnect samples.
- Transfer setup failures and cancellation release barrier waiters while preserving the original failure reason.
- Python and Bash track children before acting on signals; repeated signals cannot interrupt owned-process teardown, and partial cleanup can resume.
- Archive extraction rejects missing executable permissions instead of repairing the artifact under test.
- Relay reads and sends remain bounded and fair; finite payloads preserve order, destination and bytes, and queue overflow or truncation stays fatal.

Local RTT experiments recorded kernel receive-buffer caps and UDP drops, including on client and server sockets. Several rates missed the historical floor. An experimental 100 Mbps relay cap caused queue overflows and was removed; it is not part of the final gate.

The agreed RTT policy makes speed diagnostic rather than claiming that this variation was fixed. Data, memory, cleanup and timeout failures remain fatal. Wire-cap test expectations were replaced with propagation-only behavior; unrelated assertions were retained.

## Broader upstream checks

The earlier manual offline run used the recipe's network-test exclusions. Seventy packages passed, including VLESS scenarios and `infra/conf`. `app/router` could not initialize because the separate pinned `geosite.dat` download returned HTTP 404. The automated recipe now extracts exactly that data from the checksum-pinned official ZIP.

Full-module vet also reports existing lost-cancel, unsafe-pointer, unkeyed-literal, copied-lock and unreachable-code findings outside the modified implementation. Those files match tag plus patch 001. They were not changed to conceal unrelated failures.

The historical manual run did not pass the full suite. With the identical geodata restored from the official ZIP, the integration-test task reran the complete recipe test stage successfully, including all separately executed network tests. No upstream test expectations changed, and no release was published.

## Final local workflow results

All checks ran on `coder@coding`, without real Actions runs, release uploads or external review publication. Existing platform archives were reused for final traffic because the packaged Xray implementation did not change during harness remediation.

### Commands and outcomes

- Builder `go mod verify`, `go build ./...`, `go vet ./...` and `go test -race -count=1 -timeout=300s ./...` passed in `golang`.
- `python3 -m unittest discover -s sources/xray-core/tests -t sources/xray-core -v` passed 71 tests; optimized Python passed the same suite.
- Donut host tests, pi-dev container tests and the split planner tests with `--podman` passed.
- Generic linters, the exact Ansible formatter image and the complete MegaLinter job passed. Focused Python lint, type and security checks also passed.
- `bash scripts/build.sh test` passed with the pinned geodata; `bash scripts/build.sh bin` produced all 34 platform archives.
- Builder `prepare` and `upload` dry-runs passed with external writes disabled. No actual release assets were uploaded.

Initial lint findings were duplicate test setup, incompatible arithmetic formatting, indentation and missing dictionary terms. Shared helpers and formatting-compatible expressions fixed them without skipping checks. SchemaStore fetch failures were infrastructure errors; the final complete MegaLinter run passed.

### Final packaged-server run

`bash scripts/build.sh integration` passed all ten scenario/header reports in 765 seconds after heavy checks had finished. It used the final frozen harness, the packaged server and the official unchanged client. The four main transfers each verified exactly 777,000,000 bytes, and both headers completed 120 reconnects.

- Main SRTP upload/download: 83.364/83.325 Mbps. Main DTLS upload/download: 82.653/83.346 Mbps. All retained the 80.96 Mbps minimum.
- Parallel cases reached 85.667–86.233 Mbps aggregate. Reader-pause cases reached 53.029–53.868 Mbps, above their unchanged 44 Mbps minimum.
- RTT measurements ranged from 38.923 to 83.445 Mbps. DTLS download at 100 ms measured 38.923 Mbps; its reference speed check was false and explicitly nonfatal under the agreed policy.
- Sampled post-GC server heap ranged from 1.298 to 5.879 MiB across all phases. Peak server RSS was 38.56 MiB. Drained samples had 14–15 goroutines and no connection updater stacks.

The server SHA-256 was `d6bb33b26729c0ea656501c98de4ba4932ecdfddf40563f6eb872cf953f955c2`. Every report confirmed the pinned official client hash before and after the run. Patches 001 and 002 remain unchanged.

Evidence is retained on `coder@coding` under `/var/tmp/xray-integration-25422-9016`. `accepted-policy-summary.json` identifies the final raw report directory; `logs/policy-final-integration.log` records the successful run. Earlier failed experiments remain separate evidence.
