# Local history and pagination study

This study describes the original experiment against `d0504aa`. See the [production implementation](implementation.md) for the current RPCs, migration, rollback and measurements.

**Keep v1 JSONL as the source of truth and index byte positions in memory (B).** On 100,000 synthetic rows this used 12.81 MiB of additional JS heap versus 74.68 MiB for cached enriched rows (A). A was faster for paging. B still read a scattered 50-row page in 0.3832 ms at p95 with warm filesystem caches. Both rebuild the index on restart. Neither bounds disk use or makes startup constant-time.

Use a separate, append-only history file on upgrade to protect long history from older versions' trimming. Keep the live panel and overview on a small in-memory read path. [Proposed contract and migration](design.md) covers the changes required before shipping.

## Reproduce

Use Node 24 and run from the checkout root. Skip installation if the lockfile dependencies are already present.

```sh
npm ci --ignore-scripts --no-audit --no-fund
node --test docs/history-study/history.test.mjs
node docs/history-study/bench.mjs
```

The test and benchmark create fresh directories under this directory, set an isolated `PASEO_HOME` before importing server modules and remove the fixtures on exit. The benchmark prints JSON to stdout. No daemon, account, price refresh, existing ledger or external input is needed. [Recorded run](results.json) includes every trial. Timings vary.

- [Generator](fixture.mjs) creates 100,000 v1 rows (40,108,018 bytes), one 247-turn agent with one session among 101 other agents. Its rows occur every 400 records through row 98,800. Turn IDs repeat, timestamps tie and go backwards, and text includes multibyte UTF-8. The output count encodes the expected ordinal. Synthetic costs exercise rounding.
- [Index](history.mjs) streams the same JSONL in both modes. Each builds per-agent arrays, a record ID lookup for replay and current per-agent totals. A also retains every enriched row. B reads selected rows by position, validates and enriches again. Both call the repository's `TurnRecordSchema`, `enrichTurn`, `summaryFromRows` and `addSummary`. Neither runs the existing store's automatic trim.
- [Runner](bench.mjs) alternates A/B, B/A, A/B. Each trial uses one fresh process for loading and appending and another for [restart verification](worker.mjs). The two processes share only synthetic files. Index construction includes parsing, validation, enrichment and totals. It excludes seed generation, imports, process launch and explicit GC.
- [Fault tests](history.test.mjs) exercise small adversarial files separately. The retention control now checks the production store above the former trim threshold. The table below records the original baseline. The replay tests use the real journal reader and writer with synthetic pending records and a simulated drain into each candidate.

## Measurements

Node 24.16.0, Windows. Each value is the median of three trials. Page and summary cells give p50 / p95, each calculated from 100 consecutive observations per trial after five warm-ups. The last page uses the cursor after row 200. Times are milliseconds.

| Operation | A • cached rows | B • byte offsets |
| --- | ---: | ---: |
| Build, 100,000 rows | 440.563 | 415.212 |
| Restart, 100,032 rows | 449.497 | 402.849 |
| JS heap increase after GC, MiB | 74.68 | 12.81 |
| RSS increase after GC, MiB | 179.91 | 41.55 |
| First 50 rows | 0.0036 / 0.0083 | 0.3319 / 0.3832 |
| Last 47 rows | 0.0032 / 0.0040 | 0.3317 / 0.4426 |
| Copy cached agent total | 0.0005 / 0.0008 | 0.0005 / 0.0006 |
| Queue and append 32 rows | 1.563 | 1.832 |

Heap and resident memory are process deltas before and after the first build, measured after forced GC. RSS includes allocator and runtime effects. Neither is a peak. Sub-microsecond summary times mainly illustrate that this path copies one cached object. The append batch opens with an existing handle and overlaps a page request. It excludes checkpoint and sync-to-disk costs. A returns references. B issues up to one positional read per row concurrently. These are warm local operations without RPC validation, serialization, transport or rendering. The two candidates share incremental summaries. A does not measure the current plugin's full rebuild on each revision.

## Checks and observations

| Exercise | Result |
| --- | --- |
| Current store | At 2,200 valid rows the first agent still has a row. At 2,201 the file and memory contain rows 202–2,201. The first ID is still in the process set. |
| Snapshot during append | Read 50, start page two, queue 32 appends to that same agent, finish the old traversal. Exact order matched 50 + 50 + 50 + 50 + 47. A fresh walk returned 279 rows. |
| New process | The saved first-page cursor returned exactly the remaining 197 originals. Fresh pagination matched 279. In each restart every one of 100,032 enriched rows and all 102 agent summaries matched independently regenerated groups. |
| Actual observed range | Initial global minimum and maximum were `2025-12-31T20:06:00.000Z` and `2026-01-24T03:33:00.000Z`. The maximum moved to `2026-01-24T03:44:00.000Z` after append. A late event on row 800 supplied the minimum. |
| Legacy and collisions | v1 without session, scope or write count remained readable. Same ID, same turn and tied times still page separately. Existing identical physical rows survive. A matching replay adds zero rows. A different payload with the same ID survives once. Session and unknown scopes contribute no token totals. |
| Corruption | CRLF, blank lines, malformed JSON, invalid schema, invalid date, a usage gap, a multi-chunk UTF-8 line and a valid final row without LF were distinguished. Bad rows stayed on disk. A truncated indexed file caused a read error. |
| Interrupted write | Injected cuts before a pending row, inside a UTF-8 character, before its LF and after LF. Replayed twice across reopen, then appended a later row. Each case retained the prior, pending and later row exactly once. A torn tail without journal data was isolated and counted, with no invented row. |
| Invalid requests | Wrong agent or generation, high watermark beyond EOF and invalid page sizes were rejected. An absent agent produced an empty page with unknown input. |

### Limits

The tests establish ordering and preservation of complete, schema-valid physical lines under a single serialized writer. An incomplete line needs an intact pending record to recover its contents. The tests inject byte prefixes and restart processes normally. They do not simulate device power loss, a damaged journal, directory durability, ENOSPC, competing writers or an external same-size rewrite. A failed append poisons this prototype's queue until reopen.

Startup and ID storage grow linearly. The scanner buffers at least the longest line and concatenating many chunks of a pathological line can become expensive. The fixture uses short IDs, one model and no request arrays. Cold storage, very large requests, more than 100,032 rows, other platforms, daemon responsiveness and desktop performance remain unmeasured. The proposed migration, durable generation management, date-range summaries, pricing changes and live subscription integration are design work only. No production history was read or reconstructed.
