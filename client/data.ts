import { useRpc, useSettings, useSubscription } from '@getpaseo/plugin/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import {
  ledgerOverview, ledgerOverviewFeed, ledgerSync, ledgerSyncFeed, type SyncResult,
} from '../shared/ledger.ts';
import { preferences } from '../shared/preferences.ts';

/**
 * The plugin pushes panel, pill, and overview changes over its own
 * subscriptions. Only a pricing preference change still needs a refetch,
 * because it re-enriches every stored row.
 */
function usePricingRefresh(pricingKey: string | null): void {
  const cache = useQueryClient();
  useEffect(() => {
    if (pricingKey !== null) void cache.invalidateQueries({ queryKey: ['token-ledger'] });
  }, [pricingKey, cache]);
}

/** Pushes carry no history while their revision matches the cached one. */
function mergeSync(previous: SyncResult | undefined, event: SyncResult): SyncResult {
  return previous && previous.recordsRevision === event.recordsRevision
    ? { ...event, records: previous.records } : event;
}

export function useLedger(agentId: string) {
  const settings = useSettings(preferences);
  const sync = useRpc(ledgerSync);
  const cache = useQueryClient();
  usePricingRefresh(settings.status === 'ready' ? `${settings.values.openRouterPricing}:${settings.values.builtinPricing}:${settings.values.customPricesOverride}` : null);
  const queryKey = ['token-ledger', 'agent', agentId] as const;
  const feed = useSubscription(ledgerSyncFeed, { agentId }, (event) => {
    cache.setQueryData<SyncResult>(queryKey, mergeSync(cache.getQueryData<SyncResult>(queryKey), event));
  });
  return useQuery({
    queryKey,
    queryFn: async () => {
      const previous = cache.getQueryData<SyncResult>(queryKey);
      const next = await sync({ agentId, knownRecordsRevision: previous?.recordsRevision });
      return mergeSync(previous, next);
    },
    staleTime: Infinity,
    // A closed or failed feed has no push source; fall back to a slow read until the view remounts.
    refetchInterval: () => feed.status === 'live' ? false : 30_000,
  });
}

/** `since` is an ISO bound for the range; null means all time. */
export function useOverview(since: string | null) {
  const settings = useSettings(preferences);
  const overview = useRpc(ledgerOverview);
  const cache = useQueryClient();
  usePricingRefresh(settings.status === 'ready' ? `${settings.values.openRouterPricing}:${settings.values.builtinPricing}:${settings.values.customPricesOverride}` : null);
  const queryKey = ['token-ledger', 'overview', since] as const;
  const input = since === null ? {} : { since };
  const feed = useSubscription(ledgerOverviewFeed, input, (event) => { cache.setQueryData(queryKey, event); });
  return useQuery({
    queryKey,
    queryFn: () => overview(input),
    staleTime: Infinity,
    refetchInterval: () => feed.status === 'live' ? false : 30_000,
  });
}
