# TokenLedger 0.12 offline prototype

Open [index.html](index.html) directly in a current Chromium browser. Keep the HTML, CSS and both browser scripts together. The page needs no server, build, network, plugin or account. All records, timestamps and amounts are fictional. Today is June 18, 2026 in local time.

## Review paths

1. Open **Data coverage** in the [seven-day overview](evidence/overview.jpg). The ledger starts May 15. The first record in this view is June 12. The 29 turns contain 2,026,095 known tokens, 24 known costs totalling $11.22 including estimates, and 28 usable prompts. One [session snapshot](evidence/snapshot.jpg) stays outside the totals.
2. Search for **acme**, choose **Tokens**, then reverse the order. [Search and sort](evidence/coverage.jpg) affect the session list only. Unknown amounts sort last in both directions. **Today** shows a genuine $0.00 for **Polish release notes** and an unknown amount for **Compare search results**.
3. Open **Refactor checkout flow** for 7 days. Expand the first turn, then [load earlier turns](evidence/detail.jpg) twice. The list grows from 5 to 10 to 12. Totals and bar scale use the whole range throughout. Turn numbers refer to the full session. Press Escape to return to the list.
4. Compare the [320 px overview](evidence/narrow.jpg) and [375 px detail](evidence/bound.jpg). In **Review cache policy**, turn #6 has no price or write count. Turn #5 has a cache hit upper bound too high to display.
5. The collapsed **0.13 preview** shows daily usage on recorded days and rankings by workspace, model, provider or session. Missing days have no inferred value.

## Reading the figures

Billable tokens count known, non-overlapping uncached input, cache reads, cache writes and output attributed to turns. A missing component makes the displayed sum a lower bound (≥), rounded down. The bars show the known components. Expand a turn for exact counts. An estimated contribution marks known cost with ≈. Only a known amount gets a source. Prices here are illustrative.

Cache hit uses total reads divided by total prompt tokens for eligible turns. Missing writes reduce the known denominator, so a positive rate becomes an upper bound (≤), rounded up. A bound of 99.5% or more or a missing denominator displays as `?`.

## Repeat the checks

Use Node 24 with an existing `playwright-core` installation and matching Chromium Headless Shell. Set `PLAYWRIGHT_CORE` to the package directory if it is outside Node’s module search path. From this directory run `node verify.mjs`. Add `--capture` to refresh the six JPGs.

The check uses offline browser contexts, exercises keyboard navigation and focus return, and checks geometry in both themes at 320, 375, 680, 681, 768 and 1100 CSS pixels. It samples rendered text and chart colors against their backgrounds. It does not test native Paseo controls, assistive technology, real devices, pricing, storage or concurrent updates.
