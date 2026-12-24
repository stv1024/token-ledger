import type { HistoryCoverage, TurnRecord, TurnRow } from '../shared/ledger.ts';
import { historyIndex, indexedRecords } from './store.ts';
import { emptyStats, lowerBound, matches, writeKey, type Range } from './history-index.ts';
import { enrichTurn } from './pricing.ts';
import { addRow, EMPTY_SUMMARY, rounded } from './summary.ts';

export { addSummary, summaryFromRows, EMPTY_SUMMARY } from './summary.ts';

export function coverage(end: number, agentId?: string): HistoryCoverage {
  const index = historyIndex();
  const result = emptyStats();
  const selected = agentId === undefined ? index.agents.values() : [index.agents.get(agentId)];
  for (const agent of selected) {
    if (!agent) continue;
    const stats = agent.coverage(end === index.end ? agent.positions.length : agent.count(end));
    result.validRows += stats.validRows;
    result.undatedRows += stats.undatedRows;
    result.usageGapRows += stats.usageGapRows;
    result.min = Math.min(result.min, stats.min);
    result.max = Math.max(result.max, stats.max);
  }
  const { min, max, ...counts } = result;
  return {
    ...counts,
    minEndedAt: Number.isFinite(min) ? new Date(min).toISOString() : null,
    maxEndedAt: Number.isFinite(max) ? new Date(max).toISOString() : null,
    invalidLinesGlobal: lowerBound(index.invalid, end, x => x),
    repeatedIdsGlobal: lowerBound(index.repeated, end, x => x),
    priorHistory: index.meta.legacy === null ? 'new' : 'unknown',
    lastTrim: null,
  };
}

/** Snapshot the pending overlay and totals in one synchronous step. */
export function readModel(pending: Iterable<TurnRecord> = [], agentId?: string, range: Range = {}, end = historyIndex().end) {
  const index = historyIndex();
  const staged = new Map<string, TurnRow[]>();
  const keys = new Set<string>();
  for (const record of pending) {
    if (agentId !== undefined && agentId !== record.agentId) continue;
    const key = writeKey(record);
    if (keys.has(key) || index.has(record, key)) continue;
    keys.add(key);
    const rows = staged.get(record.agentId) ?? [];
    rows.push(enrichTurn(record, (index.agents.get(record.agentId)?.positions.length ?? 0) + rows.length + 1));
    staged.set(record.agentId, rows);
  }
  const ids = agentId === undefined ? new Set([...index.agents.keys(), ...staged.keys()]) : [agentId];
  const groups = new Map<string, {
    summary: typeof EMPTY_SUMMARY; lastEndedAt: string | null; committedMaxTurnTokens: number | null;
  }>();
  for (const id of ids) {
    const agent = index.agents.get(id);
    const count = agent ? (end === index.end ? agent.positions.length : agent.count(end)) : 0;
    const rows = staged.get(id) ?? [];
    if (!count && !rows.length) continue;
    const committed = agent && index.totals.agents.get(id)!.sum(agent, count, range);
    const summary = { ...(committed?.summary ?? EMPTY_SUMMARY) };
    for (const row of rows) if (matches(Date.parse(row.endedAt), range)) addRow(summary, row);
    groups.set(id, { summary: rounded(summary), committedMaxTurnTokens: committed?.maxTurnTokens ?? null,
      lastEndedAt: rows.at(-1)?.endedAt ?? agent?.last.endedAt ?? null });
  }
  const committed = agentId === undefined ? end : index.agents.get(agentId)?.positions.length ?? 0;
  const revision = [index.meta.generation, index.viewRevision, committed, ...keys].join(':');
  return { revision, groups, pendingRows: keys.size, staged };
}

/** Only a cold live head needs positional reads. Feed ticks with equal revisions skip this entirely. */
export async function liveRows(agentId: string, limit: number, staged: TurnRow[] = []) {
  const rows = staged.slice(-limit).reverse();
  const positions = historyIndex().agents.get(agentId)?.positions ?? [];
  const length = positions.length;
  if (rows.length < limit) {
    const head = positions.slice(rows.length - limit).reverse();
    const records = await indexedRecords(head, true);
    rows.push(...records.map((record, i) => enrichTurn(historyIndex().view(record, head[i].offset), length - i)));
  }
  return rows;
}
