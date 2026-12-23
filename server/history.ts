import { createHmac } from 'node:crypto';
import { ledgerHistoryPage, ledgerHistorySummary, type HistoryPage, type HistoryPageQuery,
  type HistorySummary, type HistorySummaryQuery } from '../shared/ledger.ts';
import { matches, type Range, type Position } from './history-index.ts';
import { historyIndex, indexedRecords, prepareTotals } from './store.ts';
import { enrichTurn } from './pricing.ts';
import { coverage, readModel } from './read-model.ts';
import { addSummary, EMPTY_SUMMARY, rounded } from './summary.ts';

function stale(): never { throw new Error('stale_cursor'); }

/** Tokens carry only byte boundaries. Sign the query, generation and interpretation with them. */
function snapshot(query: HistorySummaryQuery, cursor?: string) {
  const index = historyIndex();
  const revision = index.viewRevision;
  const range: Range = {
    since: query.since ? Date.parse(query.since) : undefined,
    until: query.until ? Date.parse(query.until) : undefined,
  };
  if (range.since !== undefined && range.until !== undefined && range.since >= range.until)
    throw new Error('invalid_history_range');
  const { generation, secret } = index.meta;
  const encode = (end: number, before?: number) => {
    const body = JSON.stringify([1, end, before]);
    const signature = createHmac('sha256', secret)
      .update(JSON.stringify([generation, String(index.inode), revision, query.agentId, range.since, range.until, body]))
      .digest('base64url');
    return Buffer.from(body).toString('base64url') + '.' + signature;
  };
  let end = index.end, before: number | undefined;
  const token = cursor ?? query.snapshot;
  if (token !== undefined) {
    let value;
    try { value = JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString()); }
    catch { stale(); }
    if (!Array.isArray(value) || value[0] !== 1) stale();
    end = value[1];
    before = value[2] ?? undefined;
    if (!Number.isSafeInteger(end) || end < 0 || end > index.end ||
        (cursor === undefined ? before !== undefined :
          before === undefined || !Number.isSafeInteger(before) || before < 0 || before >= end) ||
        encode(end, before) !== token) stale();
  }
  const check = () => { if (revision !== index.viewRevision || !index.totals.isCurrent()) stale(); };
  check();
  return {
    end, before, range, check, generation, cursor: (pos: number) => encode(end, pos),
    result: { snapshot: encode(end), pricingRevision: revision, coverage: coverage(end, query.agentId) },
  };
}

/** File order is authoritative even when timestamps tie or go backwards. */
export async function historyPage(input: HistoryPageQuery): Promise<HistoryPage> {
  const query = ledgerHistoryPage.input.parse(input);
  await prepareTotals();
  const snap = snapshot(query, query.cursor);
  const agent = historyIndex().agents.get(query.agentId);
  const limit = query.limit ?? 50;
  const selected: Position[] = [];
  const seq: number[] = [];
  let nextCursor = null;
  if (agent) {
    let i = agent.count(snap.before ?? snap.end);
    if (snap.before !== undefined && agent.positions[i]?.offset !== snap.before) stale();
    while (i > 0) {
      const position = agent.positions[--i];
      if (!matches(position.time, snap.range)) continue;
      if (selected.length === limit) {
        nextCursor = snap.cursor(selected.at(-1)!.offset);
        break;
      }
      selected.push(position);
      seq.push(i + 1);
    }
  } else if (snap.before !== undefined) stale();
  const records = await indexedRecords(selected);
  snap.check();
  const rows = records.map((record, i) => ({
    rowKey: snap.generation + ':' + selected[i].offset,
    row: enrichTurn(historyIndex().view(record, selected[i].offset), seq[i]),
  }));
  return { ...snap.result, rows, nextCursor };
}

const summaries = new Map<string, HistorySummary>();
export async function historySummary(input: HistorySummaryQuery): Promise<HistorySummary> {
  const query = ledgerHistorySummary.input.parse(input);
  await prepareTotals();
  const snap = snapshot(query);
  const cached = summaries.get(snap.result.snapshot);
  if (cached) return cached;
  const { groups } = readModel([], query.agentId, snap.range, snap.end);
  const total = { ...EMPTY_SUMMARY };
  let maxTurnTokens: number | null = null;
  for (const group of groups.values()) {
    addSummary(total, group.summary);
    const peak = group.committedMaxTurnTokens;
    if (peak !== null && (maxTurnTokens === null || peak > maxTurnTokens)) maxTurnTokens = peak;
  }
  const result = { ...snap.result, matchedRows: total.turns, summary: rounded(total), maxTurnTokens };
  if (summaries.size >= 32) summaries.delete(summaries.keys().next().value!);
  summaries.set(result.snapshot, result);
  return result;
}
