# TokenLedger

Which Agent used the most tokens this week? Sort **Sessions** by tokens or cost, open the session and expand a turn to see input, cache reads and writes, output and the pricing source.

Search across workspaces by Agent name, full ID, workspace, provider or model. Archived names are resolved from Paseo when available. Click the arrow to open an Agent without restoring it. If its whole workspace is archived, Paseo may show the workspace archive page. Copy the full ID from the detail view.

**Data coverage** shows the dates retained on this host and which turns have known costs. Estimates can differ from your bill. A missing count stays unknown. TokenLedger excludes session snapshots from per-turn totals and marks cache hit upper bounds with ≤.

The sidebar shows today's usage. The composer shortcut opens the session ledger. Use **Load earlier records** to page through saved history and **Refresh** to include new rows. Optional timeline summaries and reference pricing are available in settings.

**Before upgrading**, stop writes and back up the whole plugin data directory. Version 0.12 copies existing records into a new local history. There is no automatic row limit. Older trimmed records cannot be recovered. If you switch back and the old file changes, the two histories require manual reconciliation.

Requires Paseo 0.16.0 or later. See the [usage and rollback guide](https://github.com/stv1024/token-ledger/blob/v0.12.0/docs/preview-0.12/README.md).

Built by Stephen Zhou · [Follow on X](https://x.com/stv1024) · [More Paseo plugins](https://paseo.sh/plugins/stv1024)
