import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { ledgerOverviewFeed, ledgerSyncFeed } from '../shared/ledger.ts';
import type {
  HistoryCoverage, HistoryPage, HistoryPageQuery, HistorySummary, HistorySummaryQuery,
  OverviewResult, Summary, SyncResult, TurnRow,
} from '../shared/ledger.ts';
import { createHistory, hasUpdates } from './history.ts';
import { bindFeed, liveQuery, mergeLive, type LiveState } from './live.ts';
import { PAGE_SIZE, turnScale } from './metrics.ts';

const filters = { agentId: 'demo', since: '2026-01-01T00:00:00Z', until: '2026-02-01T00:00:00Z' };
const query = { ...filters, limit: 1 };
const coverage: HistoryCoverage = {
  validRows: 5, minEndedAt: filters.since, maxEndedAt: filters.until, undatedRows: 0, usageGapRows: 0,
  invalidLinesGlobal: 0, repeatedIdsGlobal: 1, priorHistory: 'unknown', lastTrim: null,
};
function summary(turns: number): Summary {
  return {
    turns, input: null, output: null, cached: null, costUsd: null, effectiveCostUsd: null,
    estimatedTurns: 0, unpricedTurns: turns, unmeasuredTurns: 0, incompleteTurns: turns,
    partialCostTurns: 0, pricingWarningTurns: 0,
  };
}
function row(seq: number): TurnRow {
  return {
    v: 1, seq, id: 'repeated', agentId: filters.agentId, turnId: 'turn-1', provider: null, model: null,
    startedAt: null, endedAt: filters.since, durationMs: null, status: 'completed', input: null,
    cached: null, output: null, costUsd: null, sessionCostUsd: null, modelCalls: null, quality: 'unavailable',
    source: 'none', tokenScope: 'unknown', promptTokens: null, incompleteUsage: true, partialCost: false,
    pricingWarning: null, effectiveCostUsd: null, costSource: null, costBreakdown: null,
  };
}
function page(snapshot = 'a', seq = 4, pricingRevision = 'price'): HistoryPage {
  return {
    snapshot, pricingRevision, coverage, rows: [{ rowKey: 'key-' + seq, row: row(seq) }],
    nextCursor: seq === 4 ? 'older' : null,
  };
}

test('only legacy responses use the maximum among loaded turn-scoped rows', () => {
  const rows = Array.from({ length: PAGE_SIZE }, (_, i) => ({
    rowKey: String(i), row: { ...row(i + 1), input: 5, tokenScope: 'turn' as const },
  }));
  const loaded: HistoryPage['rows'] = [...rows,
    { rowKey: 'large', row: { ...row(20), tokenScope: 'turn', input: 100 } },
    { rowKey: 'excluded', row: { ...row(2), tokenScope: 'session', input: 500 } },
    { rowKey: 'unknown', row: { ...row(3), tokenScope: 'unknown', input: 800 } },
  ];
  assert.deepEqual(turnScale({ rows }), { peak: 5, loadedOnly: true });
  assert.deepEqual(turnScale({ rows: loaded }), { peak: 100, loadedOnly: true });
  assert.deepEqual(turnScale({ rows: [] }), { peak: null, loadedOnly: true });
  for (const maxTurnTokens of [0, null, 300]) {
    assert.deepEqual(turnScale({ rows, maxTurnTokens }), { peak: maxTurnTokens, loadedOnly: false });
  }
});

test('a frozen range peak survives pagination and refresh replaces it with the new snapshot', async () => {
  let version = 'a';
  const history = createHistory(query, {
    async page({ cursor }) { return page(version, cursor ? 2 : 4); },
    async summary(input) { return { ...totals(input), maxTurnTokens: input.snapshot === 'a' ? 10_000 : 50_000 }; },
  });
  history.subscribe(() => {});
  await history.ready('price');
  assert.equal(turnScale(history.getSnapshot().data!).peak, 10_000);
  await history.loadMore();
  assert.equal(turnScale(history.getSnapshot().data!).peak, 10_000);
  version = 'b';
  await history.refresh();
  assert.equal(turnScale(history.getSnapshot().data!).peak, 50_000);
});
function totals({ snapshot = 'a' }: HistorySummaryQuery, pricingRevision = 'price'): HistorySummary {
  return { snapshot, pricingRevision, coverage, matchedRows: 2, summary: summary(2) };
}
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (cause: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const loading = { status: 'loading' as const, coverage: null, pendingRows: 0, pricingRevision: null };
const ready = { status: 'ready' as const, coverage, pendingRows: 0, pricingRevision: 'price' };
const failed = { ...ready, status: 'write_failed' as const, pendingRows: 1 };
const synced: SyncResult = {
  history: failed, recordsRevision: 'v1', summary: summary(6), records: [row(6)],
  ctx: { used: 1, max: 3 }, usageSnapshot: null, inFlight: null,
};
const placeholder = { ...synced, recordsRevision: 'loading', history: loading, records: [], summary: summary(0), ctx: null };

test('old agent and overview range events cannot reach the latest callback, even for empty payloads', () => {
  const first = bindFeed(ledgerSyncFeed);
  const second = bindFeed(ledgerSyncFeed);
  const release = first.activate();
  second.activate();
  const late = first.feed.event.parse(placeholder);
  const seen: SyncResult[] = [];
  second.accept(late, event => seen.push(event));
  release();
  first.accept(late, event => seen.push(event));
  second.accept(second.feed.event.parse(synced), event => seen.push(event));
  assert.deepEqual(seen, [synced]);

  const today = bindFeed(ledgerOverviewFeed);
  const all = bindFeed(ledgerOverviewFeed);
  all.activate();
  const oldRange = today.feed.event.parse({ groups: [], totals: summary(0), history: loading });
  all.accept(oldRange, () => assert.fail('wrong overview range'));
});

test('sync hides cold placeholders, retains complete data and recovers with an unchanged revision', () => {
  const cold = mergeLive(undefined, placeholder);
  assert.ok(cold.loading);
  assert.equal(cold.value, undefined);
  const first = mergeLive(cold.value, synced);
  assert.equal(first.value?.history?.status, 'write_failed');
  for (const recordsRevision of ['loading', 'v1']) {
    const busy: LiveState<SyncResult> = mergeLive(first.value, { ...placeholder, recordsRevision });
    assert.ok(busy.loading);
    assert.equal(busy.value, synced);
    const next = mergeLive(busy.value, { ...synced, records: [], history: ready });
    assert.equal(next.loading, false);
    assert.equal(next.value?.history?.pendingRows, 0);
    assert.equal(next.value?.records, synced.records);
    assert.equal(next.value?.summary.turns, 6);
  }
  const replacement = [row(1)];
  assert.equal(mergeLive(synced, { ...synced, records: replacement }).value?.records, replacement);
  const legacy = { ...synced, recordsRevision: 'v2', records: [], history: undefined };
  assert.equal(mergeLive(synced, legacy).value, legacy);
});

test('overview preserves totals, groups and write status through loading, including identical recovery', () => {
  const result: OverviewResult = {
    groups: [{ workspaceId: null, workspaceName: null, agents: [] }], totals: summary(6), history: failed,
  };
  const empty: OverviewResult = { groups: [], totals: summary(0), history: loading };
  assert.equal(mergeLive(undefined, empty).value, undefined);
  const busy = mergeLive(result, empty);
  assert.equal(busy.value, result);
  assert.deepEqual(mergeLive(busy.value, result), { value: result, loading: false });
  assert.equal(mergeLive(result, { ...empty, history: undefined }).value?.totals.turns, 0);
});

test('a feed push wins over late RPC success or failure and is the baseline for the next read', async () => {
  for (const error of [true, false]) {
    const cache = new QueryClient();
    const pending = deferred<SyncResult>();
    const key = ['demo'];
    const options = liveQuery(cache, key, () => pending.promise);
    const fetch = cache.fetchQuery(options);
    options.push(synced);
    if (error) pending.reject(new Error('late'));
    else pending.resolve(placeholder);
    await fetch;
    assert.equal(cache.getQueryState(key)?.status, 'success');
    const busy = await cache.fetchQuery(liveQuery<SyncResult>(cache, key, async previous => {
      assert.equal(previous?.recordsRevision, 'v1');
      return placeholder;
    }));
    assert.equal(busy.loading, true);
    assert.deepEqual(busy.value, synced);
    options.push({ ...synced, records: [] });
    assert.deepEqual(cache.getQueryData(key), { loading: false, value: synced });
    cache.clear();
  }
});

test('last observer leaving cancels an old read even on a return to the same key', async () => {
  const cache = new QueryClient();
  const old = deferred<SyncResult>();
  const key = ['demo'];
  const observer = new QueryObserver(cache, liveQuery(cache, key, () => old.promise));
  const release = observer.subscribe(() => {});
  release();
  await cache.fetchQuery(liveQuery(cache, key, async () => synced));
  old.resolve(placeholder);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(cache.getQueryData<LiveState<SyncResult>>(key)?.value, synced);
  cache.clear();
});

test('one frozen summary across pages, physical row keys, no pending overlay or implicit append', async () => {
  const requests: HistoryPageQuery[] = [];
  const summaries: HistorySummaryQuery[] = [];
  const pending = deferred<HistoryPage>();
  const history = createHistory(query, {
    async page(input) {
      requests.push(input);
      return input.cursor ? pending.promise : page(requests.length === 1 ? 'a' : 'b');
    },
    async summary(input) { summaries.push(input); return totals(input); },
  });
  history.subscribe(() => {});
  await history.ready('price');
  const first = history.getSnapshot().data!;
  assert.equal(first.rows.length, 1);
  assert.equal(first.matchedRows, 2);
  assert.equal(hasUpdates(first, failed), false);
  assert.equal(hasUpdates(first, { ...ready, coverage: { ...coverage, validRows: 6 } }), true);
  const more = history.loadMore();
  assert.equal(history.getSnapshot().request, 'more');
  history.loadMore();
  history.ready('price');
  assert.deepEqual(requests, [{ ...query, cursor: undefined }, { ...query, cursor: 'older' }]);
  pending.resolve(page('a', 2));
  await more;
  history.loadMore();
  assert.equal(requests.length, 2);
  assert.deepEqual(summaries, [{ ...filters, snapshot: 'a' }]);
  const all = history.getSnapshot().data!;
  assert.deepEqual(all.rows.map(item => [item.rowKey, item.row.seq]), [['key-4', 4], ['key-2', 2]]);
  assert.equal(all.summary, first.summary);
  assert.equal(all.coverage, first.coverage);
  await history.refresh();
  assert.equal(history.getSnapshot().data?.snapshot, 'b');
  assert.equal(history.getSnapshot().data?.rows.length, 1);
});

test('stale cursor or inconsistent page restarts once and never splices snapshots', async () => {
  for (const stale of ['rpc', 'snapshot', 'price']) {
    let count = 0;
    const history = createHistory(query, {
      async page(input) {
        count++;
        if (!input.cursor) return page(count === 1 ? 'a' : 'fresh');
        if (stale === 'rpc') throw new Error('RPC failed: stale_cursor');
        return stale === 'snapshot' ? page('b', 2) : page('a', 2, 'new');
      },
      async summary(input) { return totals(input); },
    });
    history.subscribe(() => {});
    await history.ready('price');
    await history.loadMore();
    assert.equal(count, 3);
    assert.equal(history.getSnapshot().data?.snapshot, 'fresh');
    assert.equal(history.getSnapshot().data?.rows.length, 1);
    assert.equal(history.getSnapshot().invalidated, false);
  }
});

test('summary mismatch and stale restart failure are bounded and retryable', async () => {
  let calls = 0;
  const history = createHistory(query, {
    async page() { return page(); },
    async summary(input) {
      if (++calls === 1) return totals({ snapshot: 'wrong' });
      if (calls === 2) throw new Error('stale_cursor');
      return totals(input);
    },
  });
  history.subscribe(() => {});
  await history.ready('price');
  assert.equal(calls, 2);
  assert.equal(history.getSnapshot().data, undefined);
  assert.match(history.getSnapshot().error!.message, /stale_cursor/);
  await history.retry();
  assert.equal(history.getSnapshot().error, null);
  assert.equal(history.getSnapshot().data?.snapshot, 'a');
});

test('failed pages retry the same cursor, failed refresh keeps a coherent pair', async () => {
  const cursors: (string | undefined)[] = [];
  const history = createHistory(query, {
    async page(input) {
      cursors.push(input.cursor);
      if (cursors.length === 2) throw new Error('offline');
      return input.cursor ? page('a', 2) : page(cursors.length === 1 ? 'a' : 'b');
    },
    async summary(input) {
      if (cursors.length === 4) throw new Error('summary failed');
      return totals(input);
    },
  });
  history.subscribe(() => {});
  await history.ready('price');
  await history.loadMore();
  assert.equal(history.getSnapshot().error?.message, 'offline');
  await history.retry();
  const complete = history.getSnapshot().data;
  assert.equal(complete?.rows.length, 2);
  await history.refresh();
  assert.equal(history.getSnapshot().data, complete);
  assert.equal(history.getSnapshot().error?.message, 'summary failed');
  await history.retry();
  assert.equal(history.getSnapshot().data?.snapshot, 'b');
  assert.deepEqual(cursors, [undefined, 'older', 'older', undefined, undefined]);
});

test('refresh supersedes loadMore and a second refresh shares the outstanding first page', async () => {
  const older = deferred<HistoryPage>();
  const fresh = deferred<HistorySummary>();
  let calls = 0;
  const history = createHistory(query, {
    async page(input) {
      calls++;
      return input.cursor ? older.promise : page(calls === 1 ? 'a' : 'new');
    },
    async summary(input) { return input.snapshot === 'new' ? fresh.promise : totals(input); },
  });
  history.subscribe(() => {});
  await history.ready('price');
  const more = history.loadMore();
  const refresh = history.refresh();
  history.refresh();
  older.resolve(page('a', 2));
  await more;
  assert.equal(history.getSnapshot().data?.rows.length, 1);
  assert.equal(history.getSnapshot().data?.snapshot, 'a');
  assert.equal(history.getSnapshot().request, 'first');
  fresh.resolve(totals({ snapshot: 'new' }));
  await refresh;
  assert.equal(history.getSnapshot().data?.snapshot, 'new');
  assert.equal(calls, 3);
});

test('repricing supersedes pagination, keeps known data and blocks expired cursors after failure', async () => {
  const pending = deferred<HistoryPage>();
  let count = 0;
  const history = createHistory(query, {
    async page(input) {
      count++;
      if (input.cursor) return pending.promise;
      if (count === 3) throw new Error('offline');
      return count === 1 ? page() : page('fresh', 4, 'new');
    },
    async summary(input) { return totals(input, count === 1 ? 'price' : 'new'); },
  });
  history.subscribe(() => {});
  await history.ready('price');
  const old = history.loadMore();
  await history.ready('new');
  assert.equal(history.getSnapshot().invalidated, true);
  history.loadMore();
  assert.equal(count, 3);
  assert.equal(history.getSnapshot().data?.snapshot, 'a');
  await history.retry();
  pending.reject(new Error('stale_cursor'));
  await old;
  assert.equal(history.getSnapshot().data?.pricingRevision, 'new');
  assert.equal(history.getSnapshot().invalidated, false);
  assert.equal(count, 4);
});

test('disposal during page or summary ignores late results, errors and actions', async () => {
  for (const stage of ['page', 'summary']) {
    const pending = deferred<HistoryPage>();
    const wait = deferred<HistorySummary>();
    let calls = 0;
    const history = createHistory(query, {
      async page() { calls++; return stage === 'page' ? pending.promise : page(); },
      async summary() { calls++; return wait.promise; },
    });
    const release = history.subscribe(() => {});
    const started = history.ready('price');
    await Promise.resolve();
    release();
    history.refresh();
    if (stage === 'page') pending.resolve(page());
    else wait.reject(new Error('stale_cursor'));
    await started;
    assert.equal(calls, stage === 'page' ? 1 : 2);
    assert.equal(history.getSnapshot().data, undefined);
    assert.equal(history.getSnapshot().error, null);
  }
});

test('returning to the original pricing while a rebuild is in flight ignores the intermediate response', async () => {
  const intermediate = deferred<HistoryPage>();
  let calls = 0;
  const history = createHistory(query, {
    async page() { return ++calls === 2 ? intermediate.promise : page('current'); },
    async summary(input) { return totals(input); },
  });
  history.subscribe(() => {});
  await history.ready('price');
  const old = history.ready('other');
  await history.ready('price');
  intermediate.resolve(page('old', 4, 'other'));
  await old;
  assert.equal(history.getSnapshot().data?.snapshot, 'current');
  assert.equal(history.getSnapshot().invalidated, false);
  assert.equal(calls, 3);
});
