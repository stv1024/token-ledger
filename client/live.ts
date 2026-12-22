import type { PluginSubscriptionContract } from '@getpaseo/plugin';
import type { QueryClient, QueryKey } from '@tanstack/react-query';
import type { ZodType } from 'zod';
import type { OverviewResult, SyncResult } from '../shared/ledger.ts';

type Result = SyncResult | OverviewResult;

/** The SDK dispatches to the latest callback. Tag events locally at parse
 * time so even a late event without an agent ID or range retains its source. */
export function bindFeed<Input extends ZodType, T extends Result>(
  contract: PluginSubscriptionContract<Input, ZodType<T>>,
) {
  const source = {};
  let active = false;
  const event = contract.event.transform(value => ({ source, value }));
  return {
    feed: { ...contract, event },
    activate() {
      active = true;
      return () => { active = false; };
    },
    accept(parsed: { source: object; value: T }, push: (event: T) => void) {
      if (active && parsed.source === source) push(parsed.value);
    },
  };
}

/** Loading describes the read, never a new content revision. Keep the entire
 * last complete payload together, including write failures and pending counts. */
export type LiveState<T extends Result> = { loading: boolean; value?: T };

export function mergeLive<T extends Result>(previous: T | undefined, event: T): LiveState<T> {
  if (event.history?.status === 'loading') return { loading: true, value: previous };
  if (previous && 'records' in previous && 'records' in event &&
      !event.records.length && previous.recordsRevision === event.recordsRevision) {
    return { loading: false, value: { ...event, records: previous.records } };
  }
  return { loading: false, value: event };
}

/** One cache entry per live query. A push supersedes an outstanding read,
 * including its retries. Consuming the signal also cancels an unobserved read
 * in React Query even though the SDK cannot abort the underlying RPC. */
export function liveQuery<T extends Result>(
  cache: QueryClient, queryKey: QueryKey, read: (previous: T | undefined) => Promise<T>,
) {
  return {
    queryKey,
    async queryFn({ signal }: { signal: AbortSignal }) {
      const previous = cache.getQueryData<LiveState<T>>(queryKey)?.value;
      const result = await read(previous);
      if (signal.aborted) throw new Error('Cancelled ledger read');
      return mergeLive(previous, result);
    },
    push(event: T) {
      void cache.cancelQueries({ queryKey, exact: true });
      cache.setQueryData<LiveState<T>>(queryKey, old => mergeLive(old?.value, event));
    },
  };
}
