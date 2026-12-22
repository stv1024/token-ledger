import type { Summary, TurnRow } from '../shared/ledger.ts';
export const EMPTY_SUMMARY: Summary = {
  turns: 0,
  input: null,
  cached: null,
  output: null,
  costUsd: null,
  effectiveCostUsd: null,
  estimatedTurns: 0,
  unpricedTurns: 0,
  unmeasuredTurns: 0,
  incompleteTurns: 0,
  partialCostTurns: 0,
  pricingWarningTurns: 0,
  promptTokens: null,
  promptCached: null,
  promptFloorTokens: null,
  promptFloorCached: null,
  unknownPromptTurns: 0,
};

/** Adds one summary into another; the hit-rate fields stay paired. */
export function addSummary(totals: Summary, summary: Summary): void {
  totals.turns += summary.turns;
  if (summary.input !== null) totals.input = (totals.input ?? 0) + summary.input;
  if (summary.cached !== null) totals.cached = (totals.cached ?? 0) + summary.cached;
  if (summary.cacheWrite != null) totals.cacheWrite = (totals.cacheWrite ?? 0) + summary.cacheWrite;
  if (summary.output !== null) totals.output = (totals.output ?? 0) + summary.output;
  if (summary.costUsd !== null) totals.costUsd = (totals.costUsd ?? 0) + summary.costUsd;
  if (summary.effectiveCostUsd !== null) totals.effectiveCostUsd = (totals.effectiveCostUsd ?? 0) + summary.effectiveCostUsd;
  if (summary.promptTokens != null && summary.promptCached != null) {
    totals.promptTokens = (totals.promptTokens ?? 0) + summary.promptTokens;
    totals.promptCached = (totals.promptCached ?? 0) + summary.promptCached;
  }
  if (summary.promptFloorTokens != null && summary.promptFloorCached != null) {
    totals.promptFloorTokens = (totals.promptFloorTokens ?? 0) + summary.promptFloorTokens;
    totals.promptFloorCached = (totals.promptFloorCached ?? 0) + summary.promptFloorCached;
  }
  totals.estimatedTurns += summary.estimatedTurns;
  totals.unpricedTurns += summary.unpricedTurns;
  totals.unmeasuredTurns += summary.unmeasuredTurns;
  totals.incompleteTurns += summary.incompleteTurns;
  totals.partialCostTurns += summary.partialCostTurns;
  totals.pricingWarningTurns += summary.pricingWarningTurns;
  totals.unknownPromptTurns = (totals.unknownPromptTurns ?? 0) + (summary.unknownPromptTurns ?? 0);
}

/** Only aggregation inputs survive indexing. Never retain request arrays or breakdowns. */
export type Contribution = Pick<TurnRow, 'input' | 'cached' | 'cacheWrite' | 'output' | 'costUsd' |
  'effectiveCostUsd' | 'costSource' | 'partialCost' | 'promptTokens' | 'minPromptTokens' |
  'incompleteUsage' | 'pricingWarning' | 'tokenScope'>;

export function contribution(row: TurnRow): Contribution {
  const { input, cached, cacheWrite, output, costUsd, effectiveCostUsd, costSource, partialCost,
    promptTokens, minPromptTokens, incompleteUsage, pricingWarning, tokenScope } = row;
  return { input, cached, cacheWrite, output, costUsd, effectiveCostUsd, costSource, partialCost,
    promptTokens, minPromptTokens, incompleteUsage, pricingWarning, tokenScope };
}

export function addRow(summary: Summary, row: Contribution) {
  summary.turns += 1;
  if (row.incompleteUsage) summary.incompleteTurns += 1;
  if (row.pricingWarning) summary.pricingWarningTurns += 1;
  if (row.tokenScope !== 'turn') {
    summary.unmeasuredTurns += 1;
    summary.unpricedTurns += 1;
    summary.unknownPromptTurns! += 1;
    return;
  }
  // A missing cache write is unknown, not zero: such turns only give a prompt floor, kept apart.
  const floor = row.minPromptTokens ?? null;
  if (row.promptTokens !== null && row.promptTokens > 0 && row.cached !== null && row.cached <= row.promptTokens) {
    summary.promptTokens = (summary.promptTokens ?? 0) + row.promptTokens;
    summary.promptCached = (summary.promptCached ?? 0) + row.cached;
  } else if (row.promptTokens === null && floor !== null && floor > 0 && row.cached !== null && row.cached <= floor) {
    summary.promptFloorTokens = (summary.promptFloorTokens ?? 0) + floor;
    summary.promptFloorCached = (summary.promptFloorCached ?? 0) + row.cached;
  } else {
    summary.unknownPromptTurns! += 1;
  }
  if (row.input !== null) summary.input = (summary.input ?? 0) + row.input;
  if (row.cached !== null) summary.cached = (summary.cached ?? 0) + row.cached;
  if (row.cacheWrite != null) summary.cacheWrite = (summary.cacheWrite ?? 0) + row.cacheWrite;
  if (row.output !== null) summary.output = (summary.output ?? 0) + row.output;
  if (row.costUsd !== null) summary.costUsd = (summary.costUsd ?? 0) + row.costUsd;
  if (row.effectiveCostUsd !== null) {
    summary.effectiveCostUsd = (summary.effectiveCostUsd ?? 0) + row.effectiveCostUsd;
    if (row.costSource !== "reported") summary.estimatedTurns += 1;
    if (row.partialCost) summary.partialCostTurns += 1;
  } else {
    summary.unpricedTurns += 1;
  }
}

/** Round only a copy of the finished group. Sub-cent appends accumulate at full precision. */
export function rounded(value: Summary) {
  const summary = { ...value };
  if (summary.costUsd !== null) summary.costUsd = Number(summary.costUsd.toFixed(6));
  if (summary.effectiveCostUsd !== null) summary.effectiveCostUsd = Number(summary.effectiveCostUsd.toFixed(6));
  return summary;
}

export function summaryFromRows(rows: readonly TurnRow[]): Summary {
  const summary = { ...EMPTY_SUMMARY };
  for (const row of rows) addRow(summary, row);
  return rounded(summary);
}
