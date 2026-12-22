import type {
  HistoryPage, HistoryPageQuery, HistorySummary, HistorySummaryQuery, SyncResult,
} from '../shared/ledger.ts';

export type HistorySnapshot = HistoryPage & HistorySummary;
type Action = 'first' | 'more';
type HistoryState = {
  data?: HistorySnapshot;
  request: Action | null;
  error: Error | null;
  /** Old results can still be read while replacing an invalid traversal. */
  invalidated: boolean;
};

type HistoryRpc = {
  page(input: HistoryPageQuery): Promise<HistoryPage>;
  summary(input: HistorySummaryQuery): Promise<HistorySummary>;
};

function checkSnapshot(page: HistoryPage, totals: HistorySummary) {
  if (page.snapshot !== totals.snapshot || page.pricingRevision !== totals.pricingRevision) {
    throw new Error('stale_cursor');
  }
}

/** Only committed changes affect the traversal. Coverage precedes the
 * date filter, so an append need not change the selected range's totals. */
export function hasUpdates(data: HistorySnapshot | undefined, live: SyncResult['history']) {
  return !!(data && live?.coverage && live.coverage.validRows > data.coverage.validRows);
}

/** One immutable query per mounted history view. All navigation actions use
 * the current cursor, even if called twice before React renders again. */
export function createHistory(
  { agentId, since, until, limit }: Omit<HistoryPageQuery, 'cursor'>, rpc: HistoryRpc,
) {
  const filters = { agentId, since, until };
  let state: HistoryState = { request: null, error: null, invalidated: false };
  let revision: string | null | undefined;
  let generation = 0;
  let listener: (() => void) | undefined;
  let failed: Action | null = null;

  function publish(update: Partial<HistoryState>) {
    state = { ...state, ...update };
    listener?.();
  }

  async function run(action: Action, restarted = false): Promise<void> {
    const id = ++generation;
    const base = action === 'more' ? state.data : undefined;
    failed = null;
    publish({ request: action, error: null });
    try {
      const page = await rpc.page({ ...filters, limit, cursor: base?.nextCursor ?? undefined });
      if (id !== generation) return;
      const totals = base ?? await rpc.summary({ ...filters, snapshot: page.snapshot });
      if (id !== generation) return;
      checkSnapshot(page, totals);
      if (base && page.nextCursor === base.nextCursor) throw new Error('Repeated history cursor');
      const rows = base ? base.rows.concat(page.rows) : page.rows;
      const data = { ...totals, rows, nextCursor: page.nextCursor };
      publish({ data, request: null, invalidated: false });
    } catch (cause) {
      if (id !== generation) return;
      const error = cause instanceof Error ? cause : new Error(String(cause));
      if (/\bstale_cursor\b/.test(error.message)) {
        // Never retry an expired cursor. Bound automatic restarts even if
        // interpretation keeps changing between the page and its summary.
        publish({ invalidated: true });
        if (!restarted) return run('first', true);
      }
      failed = action;
      publish({ request: null, error });
    }
  }

  function refresh() {
    if (listener && state.request !== 'first') return run('first');
  }

  return {
    getSnapshot: () => state,
    subscribe(onChange: () => void) {
      listener = onChange;
      return () => {
        listener = undefined;
        generation++;
        state = { ...state, request: null };
      };
    },
    /** Call only for complete live reads. Appends leave the snapshot frozen.
     * A new interpretation invalidates every cursor, even during loadMore. */
    ready(pricingRevision: string | null) {
      if (!listener) return;
      const changed = revision !== undefined && revision !== pricingRevision;
      revision = pricingRevision;
      if (changed && (state.request || state.invalidated || state.data?.pricingRevision !== pricingRevision)) {
        publish({ invalidated: true });
        return run('first');
      }
      if (!state.data && !state.error) return refresh();
    },
    refresh,
    loadMore() {
      if (listener && !state.request && !state.invalidated && state.data?.nextCursor) return run('more');
    },
    retry() {
      if (listener && failed) return run(failed);
    },
  };
}
