# Storage boundaries and proposed API

## Baseline behavior at d0504aa

- [Store](../../server/store.ts) loads the entire file once, splits on LF, parses v1 and keeps all valid lines in file order, including repeated IDs. Blank and invalid lines are skipped silently. Only ENOENT means empty. The array supports backwards scans and a separate set answers ID membership. A queued append skips an ID in that set. The queue survives a rejected write. A missing final LF can join the next append to the preceding line.
- After an append takes the **global** array above 2,200, the store replaces the file via a temporary file and rename, retaining its last 2,000 valid rows. Loading an oversized file alone does not trim it. At the first crossing, 201 rows disappear regardless of time or agent. A quiet agent can disappear completely. Trim does not shrink the ID set until restart. After restart only surviving IDs are known. The file records no trim watermark. Neither its length nor the first timestamp proves earlier coverage.
- [Read model](../../server/read-model.ts) combines durable rows with pending rows whose IDs are absent. A change to the process/store revision, pricing revision or pending IDs rebuilds all agent groups, enriched rows, summaries and reverse order. Per-agent `seq` is reassigned from 1 on rebuild and can shift after trim. The last appended timestamp can differ from the maximum. Simply increasing the cap keeps that rebuild cost.
- [RPC schemas](../../shared/ledger.ts) and [tracker](../../server/tracker.ts) give `ledger.sync` a default limit of 50 and a maximum of 200. A retained 247-turn history therefore lacks a way to request its oldest 47 rows even at the maximum. The summary covers the whole retained group. Equal `recordsRevision` plus empty records means unchanged. [Client cache](../../client/data.ts) preserves previous rows in that case. Overview filters on parsed `endedAt >= since`, with local midnight supplied by the client.
- [Journal](../../server/journal.ts) stores open states, baselines and pending records. The tracker loads store and journal before allowing checkpoints. Live copies win over retired copies. Retired log entries with the snapshot generation can update it, other generations fill missing agents only. Reopening moves the whole state back. Cost baselines cannot be reconstructed from the last few rows.
- Startup checks `open.key` and draining keys against already appended records, restores closure metadata, settles unresolved drains and replays pending records. A missing recovered open turn can close as an interruption. A drain saves pending first, appends serially, removes acknowledged entries and checkpoints again. Retrying the same stable key covers interruption between append and acknowledgement. This cannot protect an observation lost before its first checkpoint. Recovery must not republish Timeline entries. The existing maps keyed solely by ID cannot disambiguate conflicting historical payloads.
- [Compatibility](../compatibility.md) keeps Paseo >=0.16.0 with SDK development pin 0.16.1. Keep the separate client/server entry points, shared structural schemas, `server.handle`, hooks and subscriptions. Git installs may have no dependencies installed and npm omits dev dependencies. Use host-supported SDK imports and server-side Node file APIs. Avoid direct client/protocol package imports, native add-ons and assumptions about built-in SQLite availability across hosts. Node 24 here is the test runtime. No host version change is justified by this study.

## Proposed retention and recovery

1. **Migrate only available bytes.** With one writer and before normal appends, create a new history generation from a byte-for-byte copy of the existing v1 file. Preserve original lines, opaque fields, invalid data and duplicates. Inspect the last byte and insert a separator before the next append if LF is absent. Validate and index the copy, then publish a manifest referencing the finished generation via temporary file and rename. Keep the source intact. Use exclusive creation for a genuinely new ledger. Any other read error, missing referenced generation or failed validation of the manifest requires an explicit error and retry.
2. **Persist generation identity.** Append alone keeps the generation and all existing byte positions. Manifest publication must precede switching writers. A crash before publication leaves the previous source authoritative. After publication, open the referenced generation and replay its pending journal. An old plugin would trim a large file on its next successful append. Keep the original path separate, flag later legacy changes on rollback and require reconciliation before resuming migration. Do not reimport a whole legacy file on every boot. Journal compatibility across downgrade still needs testing.
3. **Keep replay distinct from import.** Preserve every valid physical source row, even exact duplicates. Count repeated IDs as a quality warning. Existing totals therefore may include duplicates. During replay, look up all candidates by ID and compare parsed v1 payloads before skipping an exact match. Retain differing payloads and flag the collision. Keep pending entries by stable write key with collision handling through every stage, including checkpoint serialization. A reused turn number is never enough to match a record. Ambiguous pre-existing identical rows cannot be attributed individually. The experiment compares known schema fields only.
4. **Handle failure before further writes.** After an uncertain append, pause writing, rescan the tail, seal an incomplete line with LF, and retry from pending. Leave invalid bytes intact. Do not advance the checkpoint or publish a successful row on I/O failure. Validate sync and rename guarantees on each supported platform before promising power-loss durability. Use a rebuildable index and keep retired journal storage independent.
5. **Make retention explicit.** No new automatic count trim is proposed for 0.12. Monitor bytes and surface write failures while preserving pending records. If a later policy prunes a prefix, serialize it with writes, protect unresolved replay keys, publish a fresh generation and keep the old file until active readers finish. Record the old generation, last removed byte boundary (exclusive), removed valid count, removed timestamp extrema and first retained position. Persist accumulated trim evidence with the new manifest. Invalidate old cursors. Late timestamps prevent a single time cutoff from describing this operation.

## Proposed RPCs

These signatures describe new calls. The executable prototype implements agent paging and current all-time agent totals only.

```ts
type Query = {
  agentId?: string
  since?: string                // inclusive UTC instant
  until?: string                // exclusive UTC instant
}
type Coverage = {
  validRows: number
  minEndedAt: string | null
  maxEndedAt: string | null
  undatedRows: number
  usageGapRows: number
  invalidLinesGlobal: number
  repeatedIdsGlobal: number
  priorHistory: 'new' | 'unknown' | 'trimmed'
  lastTrim: null | {
    previousGeneration: string
    removedEndExclusive: number
    removedRows: number
    removedMinEndedAt: string | null
    removedMaxEndedAt: string | null
    firstRetainedOffset: number | null
  }
}
// ledger.history.page
type PageInput = Query & { agentId: string, limit?: number, cursor?: string }
type PageOutput = {
  rows: Array<{ rowKey: string, row: TurnRow }>
  snapshot: string
  nextCursor: string | null
  coverage: Coverage
}
// ledger.history.summary
type SummaryInput = Query & { snapshot?: string }
type SummaryOutput = {
  snapshot: string
  summary: Summary
  coverage: Coverage
  matchedRows: number
  pricingRevision: string
}
```

**Coverage.** Report observed extrema across retained rows in the selected agent or global scope **before** applying time filters, pinned to the snapshot. Display requested dates separately. Keep invalid-line and repeated-ID diagnostics global since attribution can be ambiguous. Include undated valid rows in unfiltered results only. Empty or entirely undated sets have null extrema. Use `unknown` for imported ledgers without trim evidence, even if exactly 2,000 remain. Use `new` only for a witnessed empty start. Gaps, invalid lines, unknown earlier history and known pruning preclude a claim of complete historical coverage. No extrapolation or recovery of discarded history.

**Paging.** Capture the exclusive byte end of the last published append synchronously at page one. Bind an opaque versioned snapshot to generation, high watermark, canonical query and pricing/semantics revision. Each cursor also includes the exclusive offset of the last returned row. Binary-search per-agent positions below both bounds and scan backwards in append order. Use 50 rows by default, 1–200 allowed. Filter before counting matches and look ahead for another match. Return null at the end. Use generation plus offset as the row key. Unfiltered lookup costs O(log n + page size) for n rows of that agent. Selective time filters can scan the whole agent.

On restart retain the watermark only when file identity, bounds, query and interpretation still match. Validate token structure and referenced positions, never accept a file path from a cursor. Return a distinct `stale_cursor` error on replacement, trim or incompatible revisions and restart from page one. Never silently jump to a different snapshot. The prototype uses an explicit fixture generation and an object cursor with basic scope and bound checks. It assumes a stable file prefix and fixed pricing.

**Summaries.** Reuse the snapshot across detail and summary calls. For current unfiltered results, maintain incremental per-agent totals while indexing. For older watermarks or time filters, recompute from matching indexed rows in bounded batches, cache by snapshot and query, and yield to live work. Aggregate the full match set independently of loaded pages. Follow `summaryFromRows` and overview grouping, preserve nulls, complete versus floor prompt pairs, gap flags, pricing warnings and unknown/unmeasured counts. Only turn scope contributes token and cost sums. Round at the existing aggregation boundaries. Rebuild affected caches after prices, settings or provider semantics change. Publish a coherent revision or request refresh.

**Live path.** Keep `ledger.sync` and `ledger.overview` subscriptions responsive during indexing and appends. Serve recent rows, totals and deduplicated pending overlays from memory without waiting for write queues. Report a loading state for incomplete indexes. A history snapshot covers committed rows only. Show pending separately and refresh the head on notification. Avoid adding live rows to a frozen summary or pushing old pages on each feed tick. Preserve revision-based empty responses, coalescing, cleanup and existing Timeline behavior. Test startup, bounded read concurrency and pricing invalidation in an isolated host before integration.
