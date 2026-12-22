# Local history integration

## Read contract

Use `ledgerHistoryPage` and `ledgerHistorySummary` from [shared/ledger.ts](../../shared/ledger.ts) with the client SDK's `useRpc`. Keep the existing live subscriptions.

| RPC | Input | Output |
| --- | --- | --- |
| `ledger.history.page` | `agentId`, optional `since`, `until`, `limit`, `cursor` | `rows: [{ rowKey, row }]`, `snapshot`, `nextCursor`, `coverage`, `pricingRevision` |
| `ledger.history.summary` | optional `agentId`, `since`, `until`, `snapshot` | `summary`, `matchedRows`, `maxTurnTokens`, `snapshot`, `coverage`, `pricingRevision` |

1. Start with a page. Request 1–200 rows, default 50. Use UTC ISO strings for the inclusive lower and exclusive upper bounds. Compute local midnight on the client. Equal or inverted bounds raise `invalid_history_range`.
2. Send the same agent and time filters with the returned `snapshot` to obtain totals across **all** matching committed rows. Omit the agent for a separate global summary. Omit the snapshot to capture the current committed end.
3. Use `nextCursor` with the same filters until it is null. Page size may change. Display newest append first. Use `rowKey` as the list key. The row's `seq` is its one-based agent ordinal before filtering. On `stale_cursor`, discard the traversal and restart. Tokens bind query, file identity, generation, exclusive byte boundaries and interpretation. A token survives appends and an ordinary restart. Update the interpretation format in `server/pricing.ts` when built-in pricing or measurement rules change.
4. Treat `history` on sync and overview results as optional for compatibility. During initial indexing or repricing a slow read returns `status: loading` after about 150 ms. Ignore placeholder totals and retain the last complete view. Feeds wake on completion. `write_failed` indicates a failed persistence operation. Live results include closed pending turns. `pendingRows` counts distinct uncommitted turns for that agent or globally, before time filtering. Pending turns appear first in sync, subject to its limit. An unchanged `recordsRevision` with empty records reuses the previous records.
5. A change to live coverage or pricing can prompt a fresh first page. Keep a frozen traversal separate. Never add live totals or pending rows to the historical summary. A committed append can change live coverage even if the displayed total stays the same.

The candidate requests ten rows per page. `maxTurnTokens` is the largest known token sum for a committed turn in the snapshot and query range, including unloaded pages. Snapshots of session or unknown scope are excluded. Null means no known peak and zero is valid. Only an omitted field permits a loaded-row fallback. See the [illustrated guide](../preview-0.12/README.md).

Coverage describes the selected agent or global scope **before** date filtering and through the snapshot end. `validRows` counts every schema-valid physical row. `minEndedAt` and `maxEndedAt` are observed extrema or null. A row with an unparseable date contributes to `undatedRows` and unfiltered totals only. `usageGapRows` counts explicit gaps. `invalidLinesGlobal` counts malformed nonblank lines, including malformed UTF-8. `repeatedIdsGlobal` counts valid physical occurrences after the first occurrence of each ID. Both are global. `priorHistory` is `unknown` for an imported file and `new` for a start without one. No automatic trim runs. `trimmed` and `lastTrim` are reserved for future recorded pruning. None of these values proves uninterrupted coverage.

## Migration and rollback

One writer owns the plugin data directory. On first use, the store copies the original `ledger.jsonl` bytes or creates an empty file, scans the copy, verifies the source and publishes a staged directory by rename. The active pair is `history-v1/manifest.json` and `history-v1/turns.jsonl`. An interrupted `.history-stage-*` directory has no authority. The original stays at its old path. Missing referenced files, invalid metadata, a shorter file than the checkpoint or a divergent legacy file cause explicit errors. Restore the matching files before retrying.

1. Stop writes and verify that the live checkpoint has no pending records or open turns. Back up the **whole** plugin data directory, including the manifest, both ledgers, pricing files and live and retired journals. Keep this backup outside the folder managed by the older plugin.
2. A downgrade reads only the original file and the shared compatible journals. It cannot show later history. Keep the long file separate. Copying it onto the old path exposes it to the older count limit.
3. If the original bytes are unchanged, return to the new build with the same history directory. If the older plugin wrote or trimmed the original file, preserve both directories and stop writes. The new build refuses to guess which rows overlap. Reconcile the divergent records and session baselines offline before resuming. For a rollback with no new activity, restoring the complete pre-downgrade backup restores the original pair. Never overwrite new activity with a backup.
4. In an isolated check using the old store and journal from `c80da20`, a legacy append trimmed 2,200 original rows plus one to 2,000. The independent 2,201-row file remained byte-identical. Reopening detected divergence.

The append queue checks parsed v1 fields for replay using a SHA-256 digest. Existing duplicate physical lines count separately. A replay of the same payload adds nothing. A different payload with the same ID survives. Unknown fields are preserved in migration bytes and excluded from v1 replay identity. A failed append leaves its journal entry pending. The next drain inspects any uncertain suffix, seals a missing LF before another append and retries. Missing or torn bytes cannot be reconstructed without a complete pending record. A process crash before checkpoint, device power loss, storage corruption, competing writers and external in-place edits are outside the durability guarantee. Directory publication and journal rename do not guarantee physical disk flush.

## Performance and verification

Run from the checkout root with Node 24 and the lockfile dependencies.

```sh
node node_modules/typescript/lib/tsc.js --noEmit
node --test client/*.test.ts shared/*.test.ts server/*.test.ts docs/history-study/history.test.mjs
node docs/history-study/production.mjs
```

[Production benchmark](production.mjs) uses two fresh processes per run, an isolated home, a synthetic price cache, 102 agents, 100,000 rows and 32 concurrent queued appends. It walks the original 247 scattered rows, checks the same cursor after restart, checks all 279 rows by total, compares range and overview results and exercises both feeds. Medians of three runs on Windows, Node 24.16.0. Hot timings use 100 observations after five warm-ups and include output validation. All times are milliseconds.

| Measurement | Migration | Restart |
| --- | ---: | ---: |
| Initial live loading response | 151.4 | 151.5 |
| Tracker ready | 748.5 | 677.4 |
| First validated page from startup | 753.5 | 682.4 |
| Hot 50-row page p50 / p95 | 0.984 / 1.256 | 0.938 / 1.331 |
| Unchanged live sync p95 | 0.029 | 0.020 |
| First date-range overview | 8.13 | 8.00 |
| Cached date-range overview p95 | 0.328 | 0.390 |
| Append 32 with both feeds | 32.4 | — |
| Interpretation rebuild | 309.7 | 327.8 |
| JS heap increase after GC, MiB | 30.17 | 30.19 |
| RSS increase after GC, MiB | 165.91 | 165.07 |

The measurements exclude process launch, imports, seed creation, actual daemon transport, rendering, a busy catalog and tracker checkpoints for the append batch. The feeds use synthetic catalog responses and 1 ms coalescing. RSS includes runtime and allocator effects. Memory figures are post-GC deltas. The fixture uses short IDs and no request arrays. Cold disks, larger payloads and high agent counts can cost more.

Startup and index memory grow with record count. Each agent keeps byte positions, timestamp and coverage metadata, payload digests, eight numeric aggregation values per row, current totals and up to eight hot range totals. The store keeps the last raw baseline per agent, a 512-row tail and up to 1,024 cached positional live reads. It reads older detail on demand in batches of at most 16 positions per request. A new range or older snapshot can scan the selected numeric entries in memory. Selective filters can scan an entire agent. Current totals and cached ranges extend incrementally. A price or semantics change builds replacement totals from the file in 64 KiB chunks and catches up concurrent appends before publication.
