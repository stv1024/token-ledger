# Changelog

## v0.12.1

- Keep tracking turns, refreshing provider settings and updating renamed sessions after the original request ends on Paseo 0.23.
- Recheck access before sending live updates. Global views require access to all relevant Agents and workspaces. On Paseo 0.23, check both `daemon.manage` and `workspace.read` if access is denied.
- This patch preserves the 0.12.0 ledger format. If upgrading from an earlier series, [back up your data first](https://github.com/stv1024/token-ledger/blob/v0.12.1/docs/preview-0.12/README.md#upgrade-and-rollback).

## v0.12.0

- Search and sort sessions across workspaces, resolve archived Agent titles, copy IDs and inspect turn-level usage bars.
- Preserve longer local histories with stable pagination, coverage diagnostics and optional offline corrections. Back up the whole data directory before upgrading. See the [release notes](docs/releases/v0.12.0.md) and [rollback guide](docs/preview-0.12/README.md#upgrade-and-rollback).

## v0.11.2

- Explain missing Cursor ACP usage in the timeline and ledger. Unverified observations remain outside token totals and cost estimates.
- Handle an interrupted Antigravity prompt followed by a quick retry. When a single snapshot could belong to either prompt, keep it visible but exclude it from totals. This can undercount a retry.
- Add author links to Settings.

## v0.11.1

- Open the session ledger from the composer pill and Command Center using the workspace layout API when available. Paseo 0.16 remains supported. See the [release notes](docs/releases/v0.11.1.md).

## v0.11.0 — plugin subscriptions, Paseo 0.16 minimum

Requires Paseo **0.16.0 or newer**. Paseo 0.15 users should stay on v0.10.0. No ledger format changes; existing records, the tracker journal, stored preferences, and prices are kept. See the [release notes](docs/releases/v0.11.0.md).

- Replace client polling with plugin subscriptions. The panel, pill, sidebar, and overview now receive pushed changes over `defineSubscription` and `useSubscription`; the `refetchInterval` timers are gone, and unchanged history is not sent again. This needs Paseo 0.16.0 or newer, so the minimum is now **0.16.0**. The refresh preference now sets the push cadence: normal 1 second, relaxed 10 seconds (changes apply to newly opened views).
- Add a **Summaries without usage** setting under Display, on by default. Turns that report no usage or cost still get a Timeline summary; turn the switch off to stop new rows for them. Existing rows and the ledger are unchanged.

## v0.10.0 (2026-11-30) — late usage follows its turn, Antigravity support

Requires Paseo **0.15.0 or newer**, as in v0.9.0; compiled and loaded on 0.18.1. No ledger format changes. Existing records keep the scope stored with them. See the [release notes](docs/releases/v0.10.0.md).

- Fix usage of a canceled turn that went to the next turn (#17; thanks to @davisjiahao). Paseo gives no turn ID with a usage update; the plugin sees only the `activeTurn` of each agent snapshot. When a lifecycle hook had already opened the next turn, a snapshot that still named the canceled turn was ignored and did not become the replay baseline. A later snapshot that repeated it was then counted as new usage of the next turn. Now every snapshot becomes the baseline, and usage never goes to an open turn that the snapshot does not name. This applies to every provider.
- Support the built-in `antigravity` provider (Paseo's ACP connection) as per-turn usage. Its input does not include cache reads; it reports no cache writes and no cost. Before, its turns were `unknown snapshot` and were excluded from totals. Custom providers that declare `extends: "antigravity"` follow it.
- On ACP, the turn outcome has no usage. The usage of each prompt arrives later on the agent snapshot, also for a canceled prompt, and often after the next turn started. A turn that ends without usage now waits up to 5 s for it, also when the next turn is already open. Snapshots that repeat the previous prompt's usage during the next turn do not count for that turn.
- Price bare model IDs from `antigravity`, such as `gemini-4-hydrogen`, with the OpenRouter price of `google/<model>` when no exact ID matches. Prices in `pricing.json` still come first. Other providers get no namespace fallback.

## v0.9.0 (2026-11-18) — Paseo 0.15 minimum, off deprecated plugin APIs

Requires Paseo **0.15.0 or newer**; verified on 0.16.1. No ledger changes. Paseo 0.11–0.14 users should stay on v0.8.5. See the [release notes](docs/releases/v0.9.0.md).

- Use `addHook` for lifecycle hooks: `agent.open.before`, `agent.turn.before`, and `agent.turn.after` replace `server.before("agent.session_open")` and `server.on("agent.turn_started" | "agent.turn_ended")`, which Paseo removes after 2027-04-30. `addHook` is in Paseo 0.15 and later, so the minimum is now 0.15.0.
- Register the session ledger with `addAgentPanel` instead of `addWorkspacePanel` with `context: "agent"`, and read the agent from `params.agentId`.
- Import `Icon` and `ScrollView` from `@getpaseo/plugin/client/ui` instead of `@getpaseo/plugin/client/react-native`, which Paseo removes after 2027-04-20.
- Pin the SDK development dependencies to 0.15.0. CI checks 0.15.0, 0.16.1, and the latest SDK.

## v0.8.5 (2026-11-18) — cache hit rate in summaries, upper bound without cache writes

Requires Paseo **0.11.0 or newer**, as in v0.8.4. No ledger changes. See the [release notes](docs/releases/v0.8.5.md).

- Show the cache hit rate in the panel's session summary and in the overview totals. It is cache reads divided by the complete prompt (uncached input + cache read + cache write).
- When a turn has no cache-write count, show an upper bound of its hit rate instead of `?`: cache read / (uncached input + cache read), marked `≤` (for example `≤97%`) and rounded up (to one decimal above 99%). Paseo 0.16.1 does not report Claude or OMP cache writes, so their turns show a bound. Turns with a complete prompt still show the real rate.
- The summary adds reads and prompts over all turns that have a complete prompt or a lower bound of it. If any turn gives only a lower bound, the whole value is an upper bound and shows `≤`, because each missing write can only make the prompt larger. The real rate and the bound are kept in separate fields and are joined only for display. Turns with neither (snapshots, missing counts) are left out and counted as `N unknown`; with no usable turn, the value is `–`.
- Show a bound of 99.5% or more as `?`, in a turn and in the summary. A turn with little uncached input gives such a bound, which is correct but says nothing. Most Claude turns are like this; only a cache-write count from Paseo can make their rate exact. In the summary, `?` means the bound is too high to be useful, and `–` still means that no turn gives a rate or a bound.

## v0.8.4 (2026-11-18) — requests that do not wait for disk, verified on Paseo 0.16

Requires Paseo **0.11.0 or newer**; verified on 0.16.1. No ledger changes. See the [release notes](docs/releases/v0.8.4.md).

- Answer panel, pill, sidebar, and overview requests without waiting for disk writes. Turns that closed but are not in the ledger file yet are read from memory. Before, each request waited for all queued writes, including a full rewrite of `tracker-retired.json`. On a busy daemon, requests took several seconds or timed out.
- Append a retired agent to `tracker-retired.jsonl` instead of rewriting `tracker-retired.json`, which holds every agent that ever retired. The snapshot is rewritten only to compact the log. Cost baselines stay exact.
- Save the ledger and journal first when the plugin stops, then release daemon subscriptions, and wait at most 250 ms for timeline summaries. Before, slow daemon calls at shutdown could use up the host's stop timeout before the journal was saved.
- Stop refreshing the overview and sidebar on each live usage update. They show ledger totals, so they now refresh when a turn starts or ends, or when agent details change. The pill and panel follow live usage at most once a second.
- Refresh the provider configuration in the background after the first read, so a busy daemon does not delay requests.
- Cache price matches per provider and model until prices change, instead of scanning all prices for each turn.
- Fix the client agent type for the Paseo 0.16 SDK, where `agents.ref` also accepts an `AgentRef`. CI now also checks the 0.16.1 SDK.

## v0.8.3 (2026-11-02) — tracker journal fixes, verified on Paseo 0.14

Requires Paseo **0.11.0 or newer**; verified on 0.14.0. No ledger changes. See the [release notes](docs/releases/v0.8.3.md).

- Keep archived, closed, and removed agents out of the frequent tracker checkpoint. `tracker-state.json` was rewritten in full up to four times a second and kept every agent ever seen, so its writes grew without limit (one user measured 440 GB in 3 days; thanks to @tmikaeld). Retired agents now move with their full state to `tracker-retired.json`, which changes only when an agent retires or returns, so cost baselines stay exact. Existing journals are split on the first start.
- Do not overwrite the tracker journal when the plugin stops before tracking started, for example on a reload or daemon stop with no session, turn, or overview request since load. Before, this erased every agent's cost baseline and any recovered records that were not yet written to the ledger.
- Show token counts of one billion or more with a `B` suffix instead of thousands of millions (thanks to @tmikaeld).

## v0.8.2 (2026-10-28) — settings shortcut, published from CI

Requires Paseo **0.11.0 or newer**. No data changes. See the [release notes](docs/releases/v0.8.2.md).

- Add a gear to the overview and an **Open TokenLedger Settings** command. Both open the plugin settings page, which is otherwise several levels deep.
- Publish to npm from GitHub Actions with npm Trusted Publishing. The package now carries provenance.

## v0.8.1 (2026-10-23) — custom price overrides and provider `extends`

Requires Paseo **0.11.0 or newer**. Existing ledger records and custom prices remain compatible. See the [release notes](docs/releases/v0.8.1.md).

- Add a **Custom prices override reported costs** setting (off by default). A matching `pricing.json` price replaces the runtime-reported cost, which can be a list-price fallback for local or unbilled models. Reference prices never replace reported costs. The reported value stays in the ledger file (#1).
- Recognize custom providers that declare `extends: "claude"` or `extends: "codex"` in the daemon config. Their turns now use the base harness's usage and cost semantics instead of unknown-scope snapshots. New records store the resolved harness; earlier records of such providers stay unknown-scope snapshots (#1).

## v0.8.0 (2026-10-23) — Paseo 0.12 background workspaces and accounting accuracy

Requires Paseo **0.11.0 or newer**; verified on 0.11.1 and 0.12.0. Existing ledger records are reinterpreted on read, not rewritten; existing custom price files are kept. Reload or reopen the app after updating. See the [release notes](docs/releases/v0.8.0.md).

- Switch overview ranges inside the screen instead of pushing a navigation entry per click; the screen title is now fixed. Thanks to @ChtJT (#4, #5).
- Track agents in Paseo 0.12 background workspaces. Paseo 0.12 hides them from default agent and workspace lists, so their turns were closed as canceled with no usage and their workspace names were missing. Catalog lists now request background workspaces and fall back to unfiltered lists on hosts that predate them. A catalog removal is confirmed by agent ID before the agent's open turn is settled.
- Add an overview screenshot (demo data, with the sidebar footer row) to the README and as the first manifest media image.
- Fix harness input semantics: OMP exclusive input is no longer reduced again by a GPT-model fallback; unverified providers are never inferred from model names.
- Separate per-turn usage from OMP current-session/branch totals and unknown-scope snapshots, including historical v1 records. Snapshots remain visible but are excluded from turn/date-range sums and estimates. Late idle usage updates refresh a separate latest-snapshot card, not an invented turn delta.
- Preserve unknown counts and cache rates rather than displaying zero. Only show a cache hit rate with a complete prompt denominator; keep partial request fields incomplete.
- Disclose incomplete usage, partial reference estimates and unknown-cost turns in the panel, pill, sidebar and overview. Runtime-reported amounts are not verified bills. Keep cost cells within narrow panel widths.
- Remove private gateway seed prices and fixed currency conversion. Start new price files empty without rewriting existing custom files. Match full model identities and explicit aliases; provider scopes no longer match model text, and ambiguous overrides are unpriced.
- Do not guess cache-read/write rates from ordinary-input rates, select tiers with an unknown prompt size, or interpret a falling session-cost counter as proof of a new session.
- Follow up upstream with public synthetic evidence for cache writes, request/branch/descendant attribution and OMP final-drain ordering; see [usage API requirements](docs/paseo-usage-api.md). Missing upstream data is not restored by this change.
- Preserve standard Claude dotted/hyphenated numeric-version aliases for custom prices. Block reference-price fallback and surface a pricing.json migration warning for ambiguous entries or matches that previously depended on unsafe namespace/context/provider folding; valid explicit aliases clear it without rewriting the file.
- Distinguish session token snapshots, unknown-scope snapshots, waiting for usage and no reported usage in the composer pill. Live per-turn token observations remain visible even without a price.
- Label old Timeline cards as missing scope metadata rather than falsely claiming they were excluded from ledger totals. Refresh the support matrix and screenshots with isolated synthetic data.

## v0.7.0 (2026-10-09) — Paseo 0.11 screens and sidebar

Requires Paseo **0.11.0 or newer**. Paseo 0.9.1–0.10.x users should stay on `v0.6.3`. Existing ledger records and custom prices remain compatible.

- Make the overview a Paseo 0.11 screen. Pick Today, Last 7 days, Last 30 days, or All time; the range is a screen param, so links and the header title follow it. A range lists agents with turns that ended in it and agents with a turn in flight. Day ranges start at local midnight on the device that shows them.
- Replace the sidebar header link with a sidebar footer row that shows today's cost (or tokens when no price is known) and an activity icon while a turn runs. The row opens the overview on Today.
- Fix `github:` and `git:` installs on Paseo 0.11, which failed with `Could not resolve type dependency "@getpaseo/client"`. Shipped code now derives Paseo client types from the host SDK, so `@getpaseo/client` and `@getpaseo/protocol` are development dependencies only. npm installs need no dependencies either.
- Use `github:stv1024/token-ledger` for Git installs; since Paseo 0.11, a bare `owner/name` source means the plugin registry.
- Pin SDK development dependencies to 0.11.1 and check CI against 0.11.0, 0.11.1, and the latest SDK. See the [compatibility notes](docs/compatibility.md).
- Prepare the [Paseo plugin registry](https://paseo.sh/plugins/stv1024/token-ledger) listing: the manifest declares the display name, a PNG icon, and screenshots, and the package ships an author `OVERVIEW.md` for the listing page.

## v0.6.3 (2026-09-30) — Paseo 0.10.2 compatibility

- Allow Paseo `>=0.9.1` without an upper version limit. The previous `<0.10.0` ceiling prevented loading on Paseo 0.10.2 even though the APIs used by TokenLedger remain compatible. Keep SDK dependencies pinned to 0.9.1 and document tested hosts separately from the allowed range.
- Check types and the existing test suite against the minimum SDK, 0.10.2, and the latest published SDK in CI, including a weekly check for upstream changes. See the [compatibility policy](docs/compatibility.md).

## v0.6.2 (2026-09-29) — fix npm installation

- Fix `paseo plugin install npm:paseo-token-ledger` failing with `Could not resolve type dependency "@getpaseo/client"`. Paseo resolves type-only imports at install time and npm installations omit devDependencies, so `@getpaseo/client` and `@getpaseo/protocol` are now runtime `dependencies` (type-only; nothing is bundled). Plugin behavior is unchanged. Use 0.6.2 or later from npm; 0.6.1 is deprecated there.

## v0.6.1 (2026-09-29) — npm and paseo.cafe distribution

Plugin behavior is unchanged from v0.6.0; still requires Paseo **0.9.1–0.9.x**.

- Publish on npm as `paseo-token-ledger` (`paseo plugin install npm:paseo-token-ledger`) and list on [paseo.cafe](https://paseo.cafe/plugins/token-ledger). The package ships only the plugin sources (`paseo-plugin.json`, entries, `client/`, `server/`, `shared/`), without tests.
- Add package metadata (description, license, repository, keywords); move README screenshots to `images/`; add a Limitations section to the README.
- Add a 20-second promo video (linked from the README, attached to the v0.6.0 release) and its reproducible Remotion source in `promo/`.

## v0.6.0 (2026-09-23) — Paseo 0.9.1 compatibility and recovery

Requires Paseo **0.9.1–0.9.x** on both the daemon and the app. Paseo 0.8 users should stay on `v0.5.1`; existing ledger records and custom prices remain compatible. See the [release and upgrade notes](docs/releases/v0.6.0.md).

- Target Paseo 0.9.1–0.9.x and pin all Paseo SDK packages to 0.9.1. Replace fixed catalog subscription IDs with host-assigned handles, reconcile restored paginated snapshots, and await subscription release on cleanup.
- Recover from post-establishment timeline errors with bounded retries. Preserve delivery gaps through checkpoints, mark missing terminal outcomes as unknown, and avoid attributing cumulative costs across unobserved turns.
- Add host-scoped native settings for Timeline summaries, OpenRouter/built-in reference pricing, and active/idle polling frequency. Settings changes invalidate enriched pricing without rewriting ledger history.
- Show the current turn's estimated cost in the in-flight card and include it in the composer pill's running total, with an explicit approximation mark.
- Verify standard Claude model prices against Anthropic's 2026-09-23 price table, including Opus 5.5; match explicit model versions so unverified models or Fast/Batch suffixes do not inherit older prices. Custom prices and reported costs retain priority.
- Add plugin metadata and document Paseo 0.9 update commands. Cache-write and provider-internal descendant usage gaps remain in Paseo 0.9.1.
- Add optional cache-write counts throughout aggregation, checkpoints, ledger records, RPCs, and UI, with an independent `cacheWrite` price and OpenRouter cache-write price ingestion. Keep old records/prices compatible and reported costs authoritative.
- Separate known writes from inclusive input, include them in prompt-size tiers and cache ratios, and preserve richer observations when another channel omits write detail. Pass raw usage into live cost estimation to avoid normalizing input twice.
- Document the public API gaps for cache writes and provider-internal subagents, rechecked on Paseo 0.9.1, with upstream requirements for complete usage, lineage, request identity, and cost scope. These missing usage streams are not recovered by this release.

## v0.5.1 (2026-09-16) — iOS plugin loading fix

- Fix iOS plugin activation: replace the client-side `PanelPlacement` class with a closure factory so the dynamically loaded bundle avoids Hermes-incompatible class syntax.
- Use Paseo's plugin-hosted `ScrollView` in the panel and overview for compatible scrolling within mobile sheets.

## v0.5.0 (2026-09-14) — Paseo 0.8 optimizations

- Preserve open turns, provider sessions and billing baselines through plugin reloads with an atomic journal and idempotent append recovery. Reconcile lifecycle hooks with usage-carrying timeline events.
- Share panel/pill queries, invalidate from agent updates, reduce idle polling, and omit unchanged history from responses. Cache enriched ledger rows and complete paginated agent/workspace catalogs.
- Separate harness aggregation/cost contracts from model token conventions. Retain raw unknown-scope cost and price observed Codex requests independently across prompt-size tiers.
- Serve local prices before background OpenRouter refresh; refresh expired caches and validate tier ordering. Pick up valid local pricing edits without reload.
- Scope panel placement to mounted per-agent layouts and share measured-width compact rendering with the overview.
- Append one passive Timeline usage summary after durable settlement, with stable-ID bounded retries and no historical backfill.

## v0.4.0 (2026-09-14) — Paseo 0.8 migration

- Split runtime entries and client/server/shared directories; pin the SDK to 0.8.0 and declare 0.8.x compatibility.
- Migrate composer pills to native button descriptors and update/remove handles.
- Start tracking through daemon lifecycle hooks for CLI/headless turns; await timeline subscription readiness and handle history replacement events.
- Make turn starts idempotent across snapshot/stream ordering, reject stale terminal events, and avoid billing replayed usage on failed/canceled turns. Preserve provider session identity when available for cumulative billing.
- Traverse agent/workspace catalog pages, serialize ledger appends and retention, and drain pending writes on cleanup.
- Preserve existing v1 history and the local pricing/estimated-cost work; add regression tests for lifecycle ordering, pagination, persistence, and RPCs.

## v0.3.1 (2026-09-08)

- Fix: pressing the composer pill (or the command center entry) on compact layouts (phone) did nothing. The v0.3.0 explorer placement assumed the host throws when no explorer pane exists; it doesn't — it silently opens the panel into a side pane the compact UI never renders. Placement is now decided up front from the host's `layout.compact` hint: main pane on compact, explorer side pane otherwise.
- Panel layout now adapts to the measured pane width instead of the host's `layout.compact` hint (which doesn't reflect the sidebar's actual width). Below 410px the TURNS table and summary row switch to tight column widths/gaps so the default sidebar pane (~320px) fits without clipping the COST column or wrapping the time/duration text. The threshold is set to the width the roomy layout actually needs, so there is no in-between state that overflows.

## v0.3.0 (2026-09-07)

- Docs: README now opens with a screenshot of the per-agent panel (`docs/screenshot-panel.png`).
- Fix: ghost duplicate rows in the TURNS table. Paseo turnIds (`foreground-turn-N`) restart per session, so `agentId:turnId` record ids collided across restarts and duplicate React keys made rows render twice. New records include `endedAt` in the id; rows are keyed by `seq` so pre-existing records display correctly too.
- Fix: a stale agent snapshot arriving right after a turn's terminal event could reopen the just-closed turn and persist it twice (observed 3ms apart). The tracker now ignores snapshots whose `activeTurn` matches the last closed turnId.
- TURNS rows now show their per-agent turn number (`#N`, newest = the summary `turns` count), and the in-flight card reads `Turn #N in progress`. The list stays newest-first; the numbers make the direction self-evident and map rows to conversation turns.
- Opening the panel (composer pill or command center) now targets the explorer side pane (`location: "explorer"`), so the agent view stays visible and the ledger opens beside it. Compact layouts without an explorer pane fall back to the previous main-pane placement.

## v0.2.0 (2026-09-04)

- Composer pill: each agent session shows a compact usage pill (`$cost · ctx %`) next to its composer; pressing it opens the TokenLedger panel for that agent. Registered per live agent, removed when the agent closes.
- Global overview: sidebar item + surface listing per-agent usage grouped by workspace, with live-turn indicator and tap-to-open-agent navigation. New `ledger.overview` RPC aggregates the shared ledger by agent and enriches rows with agent/workspace metadata.
- Panel now shows which agent it is bound to (title · model) in the Session header, and a context-window bar when idle (last known usage, via new `ctx` field on `ledger.sync`).
- New "Open TokenLedger Overview" command in the command center.

## v0.1.0 (2026-09-04)

- Initial release: per-turn token usage tracking for Paseo agents.
- Agent panel with session summary, in-flight turn card (context-window bar), and turn history.
- Local JSONL persistence (last 2,000 turns) under `~/.paseo/plugins/token-ledger/`.
- Honest data-quality marks (`exact` / `partial` / `unavailable`); no estimation.
