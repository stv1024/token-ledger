# Paseo compatibility

TokenLedger's manifest allows **Paseo >=0.16.0**, on both the daemon and the app.
This policy applies from TokenLedger v0.11.0. v0.9.0 and v0.10.0 allow `>=0.15.0`
and remain the releases for Paseo 0.15 hosts. v0.8.5 allows `>=0.11.0` and
remains the release for Paseo 0.11-0.14 hosts. v0.6.3 allows `>=0.9.1` and remains
the release for Paseo 0.9.1-0.10.x hosts.

## Paseo 0.23.0 connection lifetime (2026-12-29)

Paseo releases the caller client after each RPC or subscription. The plugin
client owns the provider mapping, live and archived catalogs, timeline watches
and post-append summaries. Older hosts share one API across handlers and hooks.

The host's default `daemon.manage` requirement still applies. On 0.23,
TokenLedger also checks `workspace.read` and uses the caller API to verify
agent access. A scope that excludes a contributing agent cannot read a
daemon-wide total. Each changed overview push checks visibility again, which
can require multiple catalog pages on large hosts.

Type checking and 162 tests (including the history study) passed with the
0.16.1 and 0.23.0 SDKs. An isolated 0.23.0 daemon with synthetic sessions
exercised provider refresh after 30 seconds, live and archived renames,
workspace changes, scope revocation, plugin reconnection and reload. These
checks used no provider turns or billing data.

## TokenLedger 0.12 checks (2026-12-22 to 2026-12-24)

Version 0.12.0 includes the following changes. See the [usage and rollback guide](preview-0.12/README.md). Checks used Windows, Node 24.16.0 and synthetic data in isolated homes.

| Paseo SDK (plugin, client and protocol) | Typecheck | Tests including history study | Host exercise in this run |
| --- | --- | --- | --- |
| 0.16.0 | Passed | 159 passed | None |
| 0.16.1 (pin) | Passed | 159 passed | None |
| 0.22.1 (earlier build) | Passed | 153 passed | Isolated 0.22.1 daemon and bundled web client |
| 0.22.4 | Passed | 159 passed | Isolated daemon and bundled Web client, synthetic ledger and archived sessions |

- Run the [verification commands](history-study/implementation.md#performance-and-verification) in separate checkouts with each SDK triplet. The 100,000-row production fixture passed migration, restart, paging during appends and repricing with the pinned SDK.
- Load the source without installed dependencies. In a seven-day view, page through 247 equal 10,000-token turns in 25 requests. The bars stayed full width. In a second session, a 40,000-token turn outside the first two pages kept 10,000-token bars at one quarter. Today and All time changed the peak to 10,000 and 200,000. Also checked light and dark layouts, 320 and 334 CSS pixels, and the first 20 of 1,000 records.
- Store-only rollback probe with the v0.11.2 tag: import 2,200 rows, append one in the candidate, open the old store without writing and reopen the candidate successfully. Then append one in the old store. It retained 2,000 rows. The 2,201-row candidate file stayed byte-identical and the candidate rejected the changed legacy file.
- The loaded-only scale, new-record indication, stalled writes and stale cursors have automated test coverage. No live provider billing, full host downgrade, physical mobile device or cross-version desktop session was exercised.

## ACP accounting checks (2026-12-21)

- Cursor CLI `2026.12.15-99da7c2` returned only `stopReason` on two completed prompts in one native ACP session. Paseo 0.22.1's `handlePromptResponse` can retain a prior value when the next response omits usage. A repeated or changed token count alone cannot establish the cache convention or a per-prompt total. See `server/cursor.test.ts` for the #19 sample, cancellation and missing usage.
- Antigravity CLI 1.6.1 was tested via an adapter, without a native account. Compare two prompts with separate input and cache reads, then cancel a prompt before usage arrives and retry immediately. Paseo 0.22.1's plugin ACP connection forwards input, output and cache reads. Missing cache writes stay unknown.
- In `server/late-usage.test.ts`, replay distinct responses in order, a repeated context update and a single ambiguous snapshot. Only the first sequence establishes two separate totals. A single unresolved value remains visible as an unknown-scope snapshot. This may undercount a fast retry. Snapshot arrival order cannot prove ownership if the host reorders replies.

These checks cover ACP responses and local replay through the ledger. They do not verify a live desktop session with this branch or provider billing.

## Policy

- **Minimum version:** 0.16.0, because the panel, pill, sidebar, and overview
  use plugin subscriptions (`defineSubscription` on the server and
  `useSubscription` on the client), which Paseo 0.16 added. They replace the
  client `refetchInterval` polling. The lifecycle hooks still use `addHook` from
  0.15, whose deprecated `server.on` / `server.before` are removed after
  2027-04-30, and `/client/react-native` after 2027-04-20. `addAgentPanel` and
  the `Icon` / `ScrollView` exports of `/client/ui` need 0.13.0. Before, the
  minimum was 0.11.0 for `addScreen` and `addSidebarFooterItem`. Raise the
  minimum only when a required API cannot reasonably be supported on the
  previous baseline.
- **No speculative upper limit:** a new Paseo release should not automatically
  disable TokenLedger. Investigate actual API or accounting changes; restrict
  a range only when an incompatibility is confirmed and cannot be adapted.
- **Verified versions are separate:** accepting a version permits loading; it
  does not certify untested future behavior. Paseo is still pre-1.0, so a minor
  release can introduce breaking changes even without a major version bump.
- **Pinned build baseline:** keep `@getpaseo/plugin`, `@getpaseo/client`, and
  `@getpaseo/protocol` pinned together at 0.16.1 as development dependencies.
  Shipped code does not import `@getpaseo/client` or `@getpaseo/protocol`: it
  derives those types from the host SDK (`client/paseo-types.ts`,
  `server/paseo-types.ts`, and structural types in `shared/`). Paseo resolves
  type-only imports when it compiles a plugin, but supplies only its SDK
  specifiers, zod, React, React Native, TanStack Query, and Node types. Git
  installs do not run `npm install`, and npm installs omit devDependencies, so
  any other type import breaks installation. Updating the host does not require
  updating these pins in lockstep.
- **Ongoing checks:** CI runs the typecheck and existing tests against 0.16.0
  (the minimum), 0.16.1 (the pin), and npm `latest`, on pushes, PRs, manual
  runs, and weekly. These checks
  detect type and SDK regressions; real provider turns remain necessary to
  verify token/cost semantics and host behavior. CI failures do not silently
  rewrite the compatibility range or disable installed plugins.

Do not remove `requirements.paseo`: Paseo 0.10.2 treats an omitted declaration
as a legacy `<0.8.0` plugin. Use the explicit lower bound. The host also checks
prereleases against their stable version core, so the range alone does not
exclude beta builds.

## Verification record

| Paseo | Evidence | Result |
| --- | --- | --- |
| 0.9.1 | Original host validation on 2026-09-23; baseline typecheck and 65 tests rerun on 2026-09-30 | Minimum for v0.6.x; see [v0.6.0 verification](releases/v0.6.0.md) |
| 0.10.2 | Installed desktop/daemon, published SDK, typecheck, 65 tests, plugin reload, real Claude/Codex turns on 2026-09-30 | Compatible with v0.6.3 |
| 0.11.0 | Published SDK (plugin dist identical to 0.11.1), typecheck and 65 tests on 2026-10-09 | Minimum for v0.7.0; no installed host tested |
| 0.11.1 | Installed desktop/daemon, published SDK, typecheck, 65 tests, dependency-free compile probe, plugin reload, real Claude/Codex turns, manual sidebar and overview check on 2026-10-09 | Supported by v0.7.0 |
| 0.12.0 | Installed desktop/daemon, published SDK, typecheck and 75 tests against both the 0.11.1 pin and 0.12.0, plugin reload, real Claude turns in a background workspace (before/after control) on 2026-10-23 | Requires the background-workspace fix below; otherwise compatible |
| 0.11.2 | Unreleased accounting fixes: pinned-SDK typecheck, 66 tests, installed-plugin reload, replay of existing Claude/OMP records, real host Web UI overview/pill/panel and live OMP snapshots on 2026-10-14 | Harness scopes and incomplete coverage verified; missing upstream data remains unavailable |
| 0.14.0 | Installed desktop/daemon, published SDK, typecheck and 78 tests against both the 0.11.1 pin and 0.14.0, directory install, reload and stop on an isolated 0.14.0 daemon, review of real Claude turns recorded since the upgrade on 2026-11-02 | Supported by v0.8.3, which also fixes the tracker journal |
| 0.16.1 | Installed desktop/daemon, published SDK, typecheck against the 0.11.1 pin, 0.12.0, 0.14.0, and 0.16.1, 84 tests against the 0.11.1 pin and 0.16.1, plugin reload on the installed daemon, and old/new read-model and journal comparison on a copy of real data on 2026-11-18 | Supported by v0.8.4, which also fixes the client agent type for the 0.16 SDK |
| 0.15.0 | Published SDK, typecheck and 92 tests on 2026-11-18 | Minimum for v0.9.0; no installed host tested |
| 0.16.1 | `addHook` migration: typecheck and 92 tests against the 0.15.0 pin and 0.16.1, dependency-free compile probe on the installed daemon, real Claude (new and resumed agent) and Codex turns with all three hooks firing on 2026-11-18 | Supported by v0.9.0 |
| 0.16.0 | Plugin subscriptions: published SDK, typecheck and 106 tests against 0.16.0 and the 0.16.1 pin | Minimum since v0.11.0. No installed 0.16.0 host tested |
| 0.18.1 | Late-usage attribution and `antigravity` support (#17): typecheck and 103 tests in CI against the 0.15.0 pin, 0.16.1, and latest, dependency-free compile probe on the installed daemon, ACP usage path read from the daemon and plugin SDK source on 2026-11-30; no real `antigravity` turn | Loads with v0.10.0 |

The 0.11.1 investigation found:

- v0.6.3 still loads from a local directory, but a `github:` or `git:` install
  fails at compile time with `Could not resolve type dependency
  "@getpaseo/client"`. v0.7.0 derives those types from the host SDK. A copy of
  the plugin without `node_modules`, installed as a directory, then compiled
  both bundles and reached "Plugin ready".
- A bare `owner/name` source now selects the official plugin registry
  (`https://plugins.paseo.sh`), and registry installs reject `--ref`. Git
  installs need the `github:` prefix.
- `addSurface`, `addSidebarItem`, and `openSurface` still work but are
  deprecated in favor of `addScreen`, `addSidebarHeaderItem` /
  `addSidebarFooterItem`, and `openScreen`. The screen id `ledger-overview` is
  unchanged.
- `PaseoApi`, `AgentUsage`, the `lastUsage` / `activeTurn` snapshots, and the
  timeline subscription contract are unchanged for the APIs used here.
- One Claude turn and one Codex turn with a shell call each produced one
  completed record. The Codex record kept two request observations.
- The installed provider source still omits cache-write counts and Codex
  provider-internal child usage. This upgrade does not resolve the existing
  [usage API gaps](paseo-usage-api.md). TokenLedger does not register a
  `registerUsageSource` provider: that API reports subscription quota windows,
  not per-turn token usage.

This review checked client types, bundle compilation, and the desktop sidebar
row and overview ranges by hand; mobile UI was not checked. It does not certify
other providers or future Paseo releases. Test agents were archived after
verification.

The 0.11.2 accounting review found two plugin errors: model-based input
normalization subtracted OMP cache twice, and session/branch snapshots were
added as turn counts. Historical snapshots are now excluded from turn totals,
while retaining their raw facts and showing late updates separately. Cache
hit rates require a complete denominator; costs disclose unknown/partial
coverage. Existing local prices and JSONL files were not rewritten.

The UI check used the installed app-dist against the running daemon in an
isolated Chromium, including the narrow ledger panel. Local-network browser
policy was disabled only for that disposable verification process; document
assets were served locally at the daemon origin without changing its CORS or
auth configuration. No mobile device or new paid model probe was used.

A copy without `node_modules` also compiled and reached "Plugin ready" on
0.11.2 under a disposable plugin ID. Its contributions returned cleanup
functions without registering tracking/UI; the probe was then removed.

The local-trial follow-up retained 66 passing tests and added upgrade cases
for dotted/hyphenated Claude custom prices, unsafe legacy-match warnings,
reported-cost preservation and warning removal after a corrected alias.
The actual Timeline renderer was also exercised with legacy and scoped data:
legacy cards no longer assert exclusion. Native Text/View were represented
as leaf components for that render-branch smoke, not a full Timeline UI run.
An isolated 0.11.2 daemon with synthetic data verified the overview warning,
the `Session ≈4.12M tok` pill and its snapshot panel, and supplied the refreshed
screenshots. No model prompt was sent. The production plugin was reloaded
for local trial only; no package version was published.

The 0.12.0 review compared the v0.11.2 and v0.12.0 sources:

- Paseo 0.12 adds background workspaces. `agents.list`, `workspaces.list`
  and their `agent_update` / `workspace_update` streams exclude them unless the
  request sets `filter.includeBackground`, and an agent that is hidden by the
  filter arrives as `remove`. TokenLedger previously retired such agents: one
  real turn in a background workspace was recorded as a 3 ms `canceled` turn
  with no usage. TokenLedger now requests background workspaces, confirms each
  `remove` with `agents.ref(id).refresh()`, and keeps the open turn when the
  agent still exists. The same turn sequence then recorded `completed` turns.
- A 0.12+ client SDK rejects `includeBackground` with "Update the host to use
  background workspaces." when the host does not advertise the feature (a 0.12
  app on a 0.11 daemon). TokenLedger retries those lists without the filter, so
  the minimum remains 0.11.0. Older daemons drop the unknown filter field.
- The plugin SDK client API, lifecycle hooks, timeline subscription and
  `AgentUsage` are unchanged. Claude still omits cache creation and reports a
  session-cumulative `totalCostUsd`; Codex still reports per-request `last`
  usage with cached input included; OMP still emits `turn_completed` before
  the final usage drain. The proxy context-meter fixes change only
  `contextWindowUsedTokens`.
- The compiler now resolves type-only `@getpaseo/protocol/*` subpath imports.
  TokenLedger does not rely on this while it supports 0.11.0.
- Agent-to-agent messages now steer a running turn instead of interrupting it,
  so one record can cover several prompts. Plugin ACP providers without
  `prompt.steer` still replace the turn.
- 0.13.0-beta.1 deprecates `/client/react-native` in favor of `/client/ui`
  (alias kept until 2027-04-20), empties the deprecated `timeline` field of the
  `turn_ended` hook (TokenLedger does not read it), and applies the background
  filter to stored agents as well.

The 0.13.x and 0.14.0 review found:

- The plugin SDK APIs that TokenLedger uses are unchanged. Typecheck and tests
  pass against the 0.14.0 SDK, and the plugin loads and reloads on a 0.14.0
  daemon. 0.13 and 0.14 add file panels, translations, per-agent tools, and
  session MCP servers; TokenLedger needs none of them.
- `/client/react-native` is still deprecated and will be removed after
  2027-04-20. Its `Icon` and `ScrollView` are in `/client/ui` only from 0.13.0;
  0.11's `/client/ui` does not have them. Moving the overview, panel, and pill
  to `/client/ui` therefore raises the minimum to 0.13.0. Do this before that
  date, not earlier.
- 0.14.0 releases eligible agent runtimes after one idle hour and resumes the
  saved session on the next prompt. In Claude turns recorded after the upgrade,
  the session-cumulative `totalCostUsd` continued across idle gaps from one hour
  to two days, and no first turn after a gap lost its cost. A counter that falls
  (as after a daemon restart) still gives an unknown cost, not a guess.
- Unrelated to 0.14, the review found that the tracker journal kept every agent
  and was rewritten in full on each checkpoint, and that a stop before tracking
  started wrote an empty journal. Both are fixed; see the changelog.

The 0.15.x and 0.16.x review found:

- The 0.16 client SDK lets `agents.ref` take an `AgentRef` as well as an agent
  snapshot. The client agent type was derived from that parameter, so the
  typecheck failed on 0.16. v0.8.4 derives it from the agent update stream,
  which has the same type on 0.11 through 0.16.
- 0.16 adds plugin subscriptions (`defineSubscription` on the server,
  `useSubscription` and `client.subscribe` on the client). TokenLedger v0.11.0
  started pushing ledger changes over them and raised the minimum to 0.16. v0.8.4
  instead removed the cause of the slow requests (they waited for disk writes)
  and the most frequent refreshes.
- Deprecations with removal dates: `/client/react-native` after 2027-04-20 (its
  `Icon` and `ScrollView` are in `/client/ui` from 0.13.0), and the lifecycle
  `server.on` / `server.before` after 2027-04-30 (replaced by `addHook`, from
  0.15). `addWorkspacePanel` with `context: "agent"` is deprecated in favor of
  `addAgentPanel` (from 0.13), without a removal date yet. One release that raises the
  minimum to 0.16 can move all of them before 2027-04-20.

The v0.9.0 migration off deprecated APIs found:

- The minimum is 0.15.0, not 0.16: `addHook` is the newest API that the
  migration needs. Subscriptions stay out of this change; the overview, pill,
  and panel still poll. Using subscriptions would raise the minimum to 0.16.
- `addHook` names: `agent.session_open` (before) is `agent.open.before`,
  `agent.turn_started` is `agent.turn.before`, and `agent.turn_ended` is
  `agent.turn.after`. The payloads keep the fields TokenLedger reads
  (`request.reason`, `request.purpose`, `request.agentId`, `agent`, `turnId`,
  `outcome`). `addHook` handlers must return a Promise. In 0.15
  `agent.turn.after` still has the empty `timeline` field; 0.16 removes it.
- On the installed 0.16.1 daemon, `agent.open.before` fired for `create` and
  `refresh`, and both turn hooks fired for a new Claude agent, a resumed Claude
  agent, and a Codex agent. Each turn gave one `completed` record.
