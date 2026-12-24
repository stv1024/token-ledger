# Usage audit and reversible corrections

The audit is an operator command for a trusted source checkout on the daemon host. It is separate from the plugin runtime. It never calls a model, contacts a pricing service or submits logs to Paseo. The plugin reads local correction batches on load. It does not search provider logs.

## Understanding the display

- **No usage** means the turn has no usable counts or reported amount.
- **Unpriced** means some usage is known but no usable amount is available.
- **Check price** signals a pricing configuration conflict or missing mapped reference. Expand the row for details.
- **Excluded** identifies a snapshot outside turn totals. Its reported session cost can still be visible. A verified OMP reconstruction shows the individual turn and its source in the details. The live cumulative snapshot stays separate.
- **Session log** in turn details identifies a correction. Historical Timeline summaries retain their original values. History, overview and the pill use the current interpretation. Estimates are not verified invoices.

## Read-only comparison

Use Node 24 and the checkout dependencies. Choose a UTC interval in the form `[since, until)`. The data argument points to the TokenLedger data directory. Each log argument points to a session directory, never a credential directory. Specify only the log sources you want to compare. The variables below are placeholders for local directories.

```powershell
npm ci --ignore-scripts --no-fund --no-audit
$scope = @(
  '--data', $data,
  '--since', '2026-01-01T00:00:00Z',
  '--until', '2026-01-08T00:00:00Z',
  '--codex', $codexSessions,
  '--omp', $ompSessions
)
node scripts/usage-audit.ts @scope
```

Repeat `--codex` or `--omp` for additional roots. Use `--agent` for a single agent. Use `--only cache`, `--only cancel` or `--only omp` to limit which findings enter the proposed batch. A cancellation includes the cache split for that turn. Counts in `reasons` describe the entire examined scope. Only `proposed` entries enter the batch. The default command returns counts and a preview ID, with no session IDs, titles, messages or file contents.

The command scans the ledger for the selected records and reads matching native JSONL files sequentially. It reads whole matching sessions to check baselines. Files may contain sensitive material. Use trusted local paths and keep the command output private. Unreadable, ambiguous, changing or unsupported logs are skipped. The audit is a point-in-time comparison. A missing log does not imply zero consumption. Legacy ledgers support preview only and have no activation ID.

## Reference prices

With `--show-references`, the preview also prints proposed provider and model names. Treat that output as private. The suggestions require an OpenAI Codex session, a matching model context and an exact public catalog candidate. Review identity and billing mode independently. A reference amount does not establish a subscription charge.

Merge approved entries into the top-level `referenceModels` array of the existing `pricing.json`. Preserve the existing `prices` and any unrelated fields. For example, this is a complete synthetic configuration.

```json
{
  "version": 1,
  "currency": "USD",
  "prices": [],
  "referenceModels": [
    { "provider": "codex", "model": "gpt-5", "openRouterId": "openai/gpt-5" }
  ]
}
```

Provider and source model are exact, case-sensitive strings. Scope does not extend to derivatives, suffixes or other providers. OpenRouter reference pricing must be enabled. Existing local overrides, safety warnings and direct public matches retain their priorities. An unavailable mapped price or duplicate mapping raises a warning. Reference prices never replace reported costs. A valid pricing edit is picked up after the usual 30-second recheck. Delete the specific mapping to reverse it. The audit never edits this file.

## Enabling or withdrawing a reviewed batch

Use this only on a migrated history-v1 store with a backup. Verify the target host and use a quiet window. Serialize operator actions. Preview again after a change to the source files or scope. Use the full preview ID for that scope. Changing `--only` changes the batch when it changes the proposed records.

```powershell
node scripts/usage-audit.ts @scope --apply $previewId
paseo plugin reload token-ledger
```

Reload only the intended plugin on the host where you enabled the batch. The original ledger and journals remain unchanged. A batch is written to a temporary file, synced and published with a non-overwriting hard link in `history-v1/corrections`. The filesystem must support hard links. The command stores only offsets, row fingerprints and correction counts or reported turn amounts. Back up this folder with the ledger. A leftover `.writer` indicates an interrupted or running operation. Check the writer before clearing a stale lock.

```powershell
node scripts/usage-audit.ts --data $data --rollback $previewId
paseo plugin reload token-ledger
```

Rollback disables the batch by renaming its file. A fresh preview can enable the same corrections again. Active batches cannot overlap. The loader checks the generation, batch fingerprint, row offset, original parsed record fingerprint and component consistency. A failed check disables the entire correction view for the current load and raises a warning. Original tracking remains available. A changed interpretation invalidates history cursors. The ledger position, original replay key, timing, status and raw session baseline stay intact.

## Limits of the comparison

- Codex requires matching native session identity, model, start and terminal IDs, outcome, unique timing candidate and exact ordered observations. Start and end tolerances are five and two seconds. Timing alone cannot authorize a change. Counter deltas must match each non-replayed request. A single verified tail is eligible only after a native abort. If its counts also appear on the next saved turn, even outside the audit interval, `possibleReplay` excludes it from the batch. Forked sessions, changed totals without a matching delta, ambiguous windows, missing stamps and delivery gaps are excluded. Splitting writes subtracts them from uncached input. It does not increase total tokens.
- OMP requires a linear branch, a single user boundary, complete response counts and costs, matching model identity and matching prior and current session totals. The 250 ms timing allowance selects a candidate. Multiple prompts, compactions, auxiliary usage within a turn, changed branches and unverified baselines remain snapshots. The correction uses the sum of the actual responses. It does not infer a turn from the difference between snapshots.
- The audit trusts local logs and reviewed files on the same host. It cannot prove billing, detect every upstream omission or recover missing native records. For a live solution see [the upstream proposal](upstream-usage.md).
