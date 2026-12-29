import type { PluginHandlerContext } from '@getpaseo/plugin/server';
import { listAgents } from '../shared/agents.ts';
import type { OverviewResult } from '../shared/ledger.ts';
import { historyIndex } from './store.ts';

/**
 * The ledger is daemon-wide. Keep the host's default RPC permission and
 * check workspace visibility on the caller connection before returning data.
 * A partial catalog cannot authorize a daemon-wide total. Never retry a
 * denied read on the tracker connection or share visibility across callers.
 */
export function callerAccess(context: PluginHandlerContext) {
  const { account } = context as PluginHandlerContext & { account?: { permissions: readonly string[] } };
  if (account && !account.permissions.includes('workspace.read')) throw new Error('Ledger requires workspace.read');

  const agent = async (id: string) => {
    if (!account) return; // Legacy hosts share the plugin connection.
    // An unrestricted caller can read retained history after deletion (null).
    // Paseo rejects an out-of-scope fetch, including an unresolvable scoped ID.
    if (!id.trim()) throw new Error('Missing agent ID');
    try { await context.paseo.agents.ref(id).refresh(); }
    catch { throw new Error('Cannot verify access to ledger data'); }
  };
  const all = async (ids: Iterable<string>) => {
    if (!account) return;
    // Scope can change on an open subscription. Check only changed payloads,
    // but never reuse the previous push's authorization.
    const visible = new Set((await listAgents(context.paseo, true)).map(entry => entry.id));
    for (const id of ids) {
      if (visible.has(id)) continue;
      await agent(id);
      visible.add(id);
    }
  };
  return {
    agent,
    history: () => all(historyIndex().agents.keys()),
    overview(result: OverviewResult) {
      // A loading feed may still carry the previous groups and totals.
      if (result.history?.status === 'loading' && !result.groups.length) return;
      // Coverage also counts retained rows outside the selected date range.
      const ids = new Set(historyIndex().agents.keys());
      for (const group of result.groups) for (const row of group.agents) ids.add(row.agentId);
      return all(ids);
    },
  };
}

/** The host releases the caller client when the handler settles. */
export function checkedFeed<T>(
  context: { paseo: PluginHandlerContext['paseo']; signal: AbortSignal; push(event: T): Promise<void> },
  check: (event: T) => Promise<void> | void,
) {
  return {
    paseo: context.paseo, signal: context.signal,
    async push(event: T) {
      try {
        await check(event);
        if (!context.signal.aborted) await context.push(event);
      } catch (error) {
        if (!context.signal.aborted) throw error;
      }
    },
  };
}
