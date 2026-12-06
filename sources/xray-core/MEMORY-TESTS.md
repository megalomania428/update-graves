# mKCP memory verification

<!-- markdownlint-disable MD013 -->
<!-- cspell:ignore mKCP SRTP DTLS RSS GOMAXPROCS GOTMPDIR ldflags trimpath buildid geosite goarch goroutines gotoolchain pythondontwritebytecode unkeyed vless xtls -->

## Scope

The server is `v24.11.11` (`0df2446f824dd657717d29ef99b8b47cf50b2364`) with patches 001 and 002. The client is built from the same tag with patch 001 only. Its binary stays unchanged throughout verification. Tests run on `coder@coding`, Linux amd64, using Go 1.23.3.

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

Targeted vet, repeated race tests and the Windows 7 compatibility cross-build pass. Other release platforms were not built. The Windows executable was not run.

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

## Broader upstream checks

The offline upstream run uses the recipe's existing network-test exclusions. Seventy packages pass, including VLESS scenarios and `infra/conf`. `app/router` cannot initialize without the pinned `geosite.dat`; its release download returns HTTP 404. The pinned GeoIP download is checksum-verified.

Full-module vet also reports existing lost-cancel, unsafe-pointer, unkeyed-literal, copied-lock and unreachable-code findings outside the modified implementation. Those files match tag plus patch 001. They were not changed to conceal unrelated failures.

The full upstream suite is therefore not reported as passing. No test expectations were weakened to bypass the missing asset, and no release was published.
