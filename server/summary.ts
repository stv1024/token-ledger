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

// Dense numeric columns in append order. NaN represents missing data, never zero.
// Only the prompt denominator and its kind matter once pricing has run.
const INCOMPLETE = 1, WARNING = 2, SNAPSHOT = 4, ESTIMATE = 8, PARTIAL = 16, FLOOR = 32;
const WIDTH = 8;
export class Contributions {
  private values: number[] = [];
  get length() { return this.values.length / WIDTH; }

  push(row: TurnRow) {
    const flags = (row.incompleteUsage ? INCOMPLETE : 0) | (row.pricingWarning ? WARNING : 0) |
      (row.tokenScope !== 'turn' ? SNAPSHOT : 0) | (row.costSource !== 'reported' ? ESTIMATE : 0) |
      (row.partialCost ? PARTIAL : 0) | (row.promptTokens === null ? FLOOR : 0);
    this.values.push(flags, row.input ?? NaN, row.cached ?? NaN, row.cacheWrite ?? NaN,
      row.output ?? NaN, row.costUsd ?? NaN, row.effectiveCostUsd ?? NaN,
      row.promptTokens ?? row.minPromptTokens ?? NaN);
  }

  /** Return this turn's known token sum while the normalized columns are hot. */
  addTo(summary: Summary, ordinal: number): number | null {
    const i = ordinal * WIDTH;
    const v = this.values;
    const flags = v[i];
    summary.turns++;
    if (flags & INCOMPLETE) summary.incompleteTurns++;
    if (flags & WARNING) summary.pricingWarningTurns++;
    if (flags & SNAPSHOT) {
      summary.unmeasuredTurns++;
      summary.unpricedTurns++;
      summary.unknownPromptTurns!++;
      return null;
    }
    const input = v[i + 1], cached = v[i + 2], write = v[i + 3], output = v[i + 4];
    const cost = v[i + 5], effective = v[i + 6], denominator = v[i + 7];
    if (denominator > 0 && cached <= denominator) {
      if (flags & FLOOR) {
        summary.promptFloorTokens = (summary.promptFloorTokens ?? 0) + denominator;
        summary.promptFloorCached = (summary.promptFloorCached ?? 0) + cached;
      } else {
        summary.promptTokens = (summary.promptTokens ?? 0) + denominator;
        summary.promptCached = (summary.promptCached ?? 0) + cached;
      }
    } else summary.unknownPromptTurns!++;
    let tokens: number | null = null;
    if (!Number.isNaN(input)) {
      summary.input = (summary.input ?? 0) + input;
      tokens = input;
    }
    if (!Number.isNaN(cached)) {
      summary.cached = (summary.cached ?? 0) + cached;
      tokens = (tokens ?? 0) + cached;
    }
    if (!Number.isNaN(write)) {
      summary.cacheWrite = (summary.cacheWrite ?? 0) + write;
      tokens = (tokens ?? 0) + write;
    }
    if (!Number.isNaN(output)) {
      summary.output = (summary.output ?? 0) + output;
      tokens = (tokens ?? 0) + output;
    }
    if (!Number.isNaN(cost)) summary.costUsd = (summary.costUsd ?? 0) + cost;
    if (Number.isNaN(effective)) summary.unpricedTurns++;
    else {
      summary.effectiveCostUsd = (summary.effectiveCostUsd ?? 0) + effective;
      if (flags & ESTIMATE) summary.estimatedTurns++;
      if (flags & PARTIAL) summary.partialCostTurns++;
    }
    return tokens;
  }
}

export function addRow(summary: Summary, row: TurnRow) {
  const single = new Contributions();
  single.push(row);
  single.addTo(summary, 0);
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
