import { usageSemantics } from '../shared/semantics.ts';
import type { AgentUsageRow, CostSource, HistoryPage, HistorySummary, OverviewResult, Summary, TurnRow } from '../shared/ledger.ts';
import { usefulHitRate, type HitRate } from '../shared/pricing.ts';

export const parts = [
  ['input', 'Input', 'inUsd'], ['cached', 'Cache read', 'cacheUsd'],
  ['cacheWrite', 'Cache write', 'cacheWriteUsd'], ['output', 'Output', 'outUsd'],
] as const;
export type Counts = Pick<Summary, 'input' | 'cached' | 'cacheWrite' | 'output'>;

type Evidence = Counts & Pick<TurnRow, 'requests' | 'usageGap' | 'provider' | 'harness' | 'pricingWarning'>;

export function unknownReason(row: Evidence, [key, label]: typeof parts[number], cost = false) {
  if (cost && row[key] != null) {
    const detail = row.pricingWarning || (key === 'cacheWrite' || key === 'cached'
      ? `The count is known. Check the model's ${label.toLowerCase()} rate.`
      : 'The count is known, but no separate cost is available.');
    return { title: 'TokenLedger pricing', detail };
  }
  const requests = row.requests ?? [];
  const missing = requests.filter(r => r[key] == null).length;
  const codex = usageSemantics(row.harness ?? row.provider)?.inputIncludesCached;
  let title = 'Source unclear';
  let detail = missing
    ? `${missing} of ${requests.length} observations lack a ${label.toLowerCase()} count.`
    : `No verified ${label.toLowerCase()} count in this record.`;
  if (row.usageGap) {
    title = 'Paseo connection interrupted';
    detail += ' Some usage may have been missed.';
  } else if (codex && key === 'cacheWrite' && missing && missing === requests.length &&
      requests.every(r => r.input != null && r.cached != null && r.output != null)) {
    // The record does not identify the host version or prove what the native log contains.
    title = 'Likely Paseo limitation';
    detail += ' Paseo 0.22.4 omits this field when forwarding Codex usage.';
  } else if (codex && key === 'input' && row.cached == null && !missing && requests.some(r => r.cached == null)) {
    title = 'TokenLedger calculation';
    detail = 'Input cannot be separated without a cache read count.';
  } else if (missing || !requests.length) {
    detail += ' This record cannot distinguish the provider, harness or Paseo.';
  } else {
    title = 'Check TokenLedger aggregation';
    detail = `Every saved observation has a ${label.toLowerCase()} count. The combined count is unavailable.`;
  }
  if (codex && key === 'cacheWrite' && row.input != null)
    detail += ' Writes may already be included in Input.';
  if (cost) detail += ' A separate cost requires this count.';
  return { title, detail };
}

export function knownTokens(values: Counts): number | null {
  let total: number | null = null;
  for (const [key] of parts) {
    const count = values[key];
    if (count != null) total = (total ?? 0) + count;
  }
  return total;
}

export const PAGE_SIZE = 10;

/** A missing field identifies a legacy response. Its local scale may grow
 * as more records load. Explicit null and zero are both authoritative. */
export function turnScale({ maxTurnTokens, rows }: Pick<HistorySummary, 'maxTurnTokens'> & Pick<HistoryPage, 'rows'>) {
  if (maxTurnTokens !== undefined) return { peak: maxTurnTokens, loadedOnly: false };
  let peak: number | null = null;
  for (const { row } of rows) {
    const count = row.tokenScope === 'turn' ? knownTokens(row) : null;
    if (count !== null && (peak === null || count > peak)) peak = count;
  }
  return { peak, loadedOnly: true };
}

export function compact(count: number | null, lower = false): string {
  if (count == null) return 'Unknown';
  const [unit, suffix] = count >= 1e9 ? [1e9, 'B'] : count >= 1e6 ? [1e6, 'M'] : count >= 1e3 ? [1e3, 'k'] : [1, ''];
  const factor = unit >= 1e6 ? 100 : 10;
  const value = (lower ? Math.floor : Math.round)(count / (unit / factor)) / factor;
  return (lower ? '≥' : '') + value + suffix;
}

export function amount(usd: number | null, estimated = false): string {
  if (usd == null) return 'Unknown';
  const value = usd > 0 && usd < .01 ? String(Number(usd.toPrecision(3))) : usd.toFixed(2);
  return (estimated ? '≈$' : '$') + value;
}

export function costSource(row: Pick<TurnRow, 'effectiveCostUsd' | 'costSource'>): string | null {
  const labels: Record<CostSource, string> = {
    reported: 'Runtime report', override: 'Local pricing', openrouter: 'OpenRouter reference', builtin: 'Built-in prices',
  };
  return row.effectiveCostUsd != null && row.costSource ? labels[row.costSource] : null;
}

export function unavailableCost(hasCounts: boolean, warning: boolean) {
  if (!hasCounts) return 'No usage';
  return warning ? 'Check price' : 'Unpriced';
}

export function hitLabel(rate: HitRate | null): string {
  const useful = usefulHitRate(rate);
  if (!useful) return '?';
  const pct = useful.ratio * 100;
  if (!useful.upperBound) return pct > 0 && pct < 1 ? '<1%' : Math.round(pct) + '%';
  if (pct > 99) return '≤' + (Math.ceil(pct * 10 - 1e-9) / 10).toFixed(1) + '%';
  return '≤' + Math.ceil(pct - 1e-9) + '%';
}

export function measure(s: Summary) {
  // Snapshot rows increment all three counters in the live and history summaries.
  const turns = s.turns - s.unmeasuredTurns;
  const partial = s.incompleteTurns > s.unmeasuredTurns;
  const tokens = knownTokens(s);
  const priced = s.turns - s.unpricedTurns;
  return {
    turns, tokens, partial, priced,
    tokenLabel: compact(tokens, partial),
    costLabel: s.effectiveCostUsd == null && turns
      ? unavailableCost(tokens !== null, s.pricingWarningTurns > 0)
      : amount(s.effectiveCostUsd, s.estimatedTurns > 0),
    missingCost: turns - priced,
  };
}

export const sortLabels = { cost: 'Cost', tokens: 'Tokens', recent: 'Recent', turns: 'Turns' };
export type SortKey = keyof typeof sortLabels;

export function sessions(groups: OverviewResult['groups'], search: string, sort: SortKey, descending: boolean) {
  const needle = search.trim().toLowerCase();
  const value = (row: AgentUsageRow) => {
    switch (sort) {
      case 'cost': return row.summary.effectiveCostUsd;
      case 'tokens': return knownTokens(row.summary);
      case 'turns': return row.summary.turns === row.summary.unmeasuredTurns && row.summary.turns > 0
        ? null : row.summary.turns - row.summary.unmeasuredTurns;
      case 'recent': {
        const time = Date.parse(row.lastActivityAt ?? '');
        return Number.isFinite(time) ? time : null;
      }
    }
  };
  return groups.flatMap(group => {
    const workspace = group.workspaceName ?? group.workspaceId?.slice(0, 8);
    return group.agents.flatMap(row => {
      const name = row.title?.trim();
      const reason = row.status == null ? 'Unavailable' : 'Untitled';
      const title = name || row.agentId.slice(0, 8) + ' \u00b7 ' + reason;
      if (needle && ![title, row.agentId, workspace, row.model, row.provider].some(v => v?.toLowerCase().includes(needle))) return [];
      return [{ row, title, workspace, value: value(row) }];
    });
  }).sort((a, b) => {
    if (a.value == null || b.value == null) return Number(a.value == null) - Number(b.value == null);
    return (a.value - b.value) * (descending ? -1 : 1);
  });
}

export function dayLabel(iso: string | null) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return 'Undated';
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}
