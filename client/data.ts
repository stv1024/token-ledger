import type { PluginSubscriptionContract } from '@getpaseo/plugin';
import { useRpc, useSettings, useSubscription } from '@getpaseo/plugin/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useMemo, useSyncExternalStore } from 'react';
import type { ZodType } from 'zod';
import {
  ledgerHistoryPage, ledgerHistorySummary, ledgerOverview, ledgerOverviewFeed,
  ledgerSync, ledgerSyncFeed, type OverviewResult, type SyncResult,
} from '../shared/ledger.ts';
import { preferences } from '../shared/preferences.ts';
import { bindFeed, liveQuery } from './live.ts';
import { createHistory, hasUpdates } from './history.ts';

/** Pricing changes re-enrich every stored row. */
function usePricingRefresh(): void {
  const cache = useQueryClient();
  const settings = useSettings(preferences);
  const pricingKey = settings.status === 'ready'
    ? `${settings.values.openRouterPricing}:${settings.values.builtinPricing}:${settings.values.customPricesOverride}`
    : null;
  useEffect(() => {
    if (pricingKey !== null) void cache.invalidateQueries({ queryKey: ['token-ledger'] });
  }, [pricingKey, cache]);
}

function useLive<T extends SyncResult | OverviewResult, Input extends ZodType>(
  contract: PluginSubscriptionContract<Input, ZodType<T>>,
  input: Parameters<typeof useSubscription<Input, ZodType<T>>>[1],
  scope: string | null, read: (previous?: T) => Promise<T>,
) {
  usePricingRefresh();
  const cache = useQueryClient();
  const { push, ...options } = liveQuery(cache, ['token-ledger', contract.name, scope], read);
  const binding = useMemo(() => bindFeed(contract), [contract, scope, cache]);
  useLayoutEffect(binding.activate, [binding]);
  const feed = useSubscription(binding.feed, input, event => binding.accept(event, push));
  const query = useQuery({
    ...options,
    staleTime: Infinity,
    // A one-off read can see loading even when the feed never sees it.
    // Keep the existing slow fallback until a complete response arrives.
    refetchInterval: q => feed.status === 'live' && !q.state.data?.loading ? false : 30_000,
  });
  return {
    data: query.data?.value,
    error: query.error,
    refetch: query.refetch,
    loading: query.isPending || !!query.data?.loading,
    feed,
  };
}

export function useLedger(agentId: string) {
  const sync = useRpc(ledgerSync);
  return useLive(ledgerSyncFeed, { agentId }, agentId, previous =>
    sync({ agentId, knownRecordsRevision: previous?.recordsRevision }));
}

/** `since` is an ISO bound for the range. Null means all time. */
export function useOverview(since: string | null) {
  const overview = useRpc(ledgerOverview);
  const input = since === null ? {} : { since };
  return useLive(ledgerOverviewFeed, input, since, () => overview(input));
}

/**
 * Replace the panel's useLedger call with
 * `const history = useLedgerHistory(agentId, { since: useRangeStart(range) })`.
 * Bounds are UTC instants [since, until). The default page size is 50.
 * The pill stays on useLedger and never starts a traversal.
 *
 * - live.data is the last complete sync, including pending turns. Check
 *   live.loading separately and use live.refetch() for live.error. Optional
 *   live.data.history reports write_failed and the unfiltered pendingRows.
 * - data is undefined until both the page and its frozen totals arrive.
 *   Key data.rows by rowKey. data.summary covers all data.matchedRows.
 *   Keep live totals, in-flight estimates and pending rows separate.
 * - loadMore() follows data.nextCursor. hasUpdates signals new committed
 *   rows before date filtering. refresh() replaces all pages together.
 * - request is 'first', 'more' or null. retry() repeats the failed action
 *   for error. When invalidated, previous data is read-only until replaced.
 */
export function useLedgerHistory(agentId: string, options: {
  since?: string | null; until?: string | null; limit?: number;
} = {}) {
  const live = useLedger(agentId);
  const page = useRpc(ledgerHistoryPage);
  const summary = useRpc(ledgerHistorySummary);
  const { since, until, limit } = options;
  const history = useMemo(() => createHistory({
    agentId, since: since ?? undefined, until: until ?? undefined, limit,
  }, { page, summary }), [agentId, since, until, limit, page, summary]);
  const state = useSyncExternalStore(history.subscribe, history.getSnapshot);
  const ready = !!live.data && !live.loading;
  const revision = live.data?.history?.pricingRevision ?? null;
  useEffect(() => {
    if (ready) void history.ready(revision);
  }, [history, ready, revision]);

  return {
    live,
    ...state,
    hasUpdates: hasUpdates(state.data, live.data?.history),
    refresh: history.refresh,
    loadMore: history.loadMore,
    retry: history.retry,
  };
}
