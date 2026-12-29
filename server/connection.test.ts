import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { PluginHandlerContext, PluginServerContext } from '@getpaseo/plugin/server';
import type { PaseoAgentTimelineEvent } from './paseo-types.ts';
import { harnessOf } from '../shared/semantics.ts';
import { ownedSnapshot } from '../shared/subscription-test-helpers.ts';

test('RPC disposal leaves config refresh, tracking, restoration and publication on the plugin connection', async t => {
  const prev = process.env.PASEO_HOME;
  const home = await mkdtemp(join(tmpdir(), 'ledger-owner-'));
  process.env.PASEO_HOME = home;
  t.after(async () => {
    if (prev === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = prev;
    await rm(home, { recursive: true, force: true });
  });
  const { default: contribute } = await import('../index.server.ts');
  const { callerAccess, checkedFeed } = await import('./access.ts');
  const { whenPersisted } = await import('./tracker.ts');
  const snapshot = { id: 'sample', title: 'Report', provider: 'acme-web', status: 'idle', workspaceId: 'w' };
  let released = 0, refreshed = 0, published = 0, reads = 0;
  const release = () => { released++; };
  const agents = ownedSnapshot({ entries: [{ agent: snapshot }], pageInfo: {} }, release);
  const workspaces = ownedSnapshot({ entries: [{ id: 'w', name: 'Example' }], pageInfo: {} }, release);
  let timeline!: (event: PaseoAgentTimelineEvent) => void;
  let finish!: () => void;
  const delayed = new Promise<void>(resolve => { finish = resolve; });
  const owner = {
    config: { get: async () => {
      if (++reads > 1) await delayed;
      return { config: { providers: { 'acme-web': { extends: 'acme' }, acme: { extends: reads === 1 ? 'codex' : 'claude' } } } };
    } },
    agents: { list: async () => agents.page, ref: () => ({
      refresh: async () => { refreshed++; }, current: () => snapshot,
      timeline: {
        subscribe(fn: typeof timeline) { timeline = fn; return { ready: Promise.resolve(), release: async () => release() }; },
        append: async () => { published++; },
      },
    }) },
    workspaces: { list: async () => workspaces.page },
  };
  type Handler = (input: object, context: object) => Promise<unknown>;
  const handlers = new Map<string, Handler>();
  const stop = contribute({
    paseo: owner,
    handle({ name }: { name: string }, handler: Handler) { handlers.set(name, handler); },
    registerSettings: () => ({
      subscribe: () => () => {},
      read: async () => ({ status: 'ready', values: { openRouterPricing: false } }),
    }),
    addHook: () => () => {},
  } as unknown as PluginServerContext);
  let callerReads = 0;
  const invoke = async (method: string, permissions = ['daemon.manage', 'workspace.read']) => {
    let closed = false;
    const paseo = { agents: { list: async (opts: { subscribe?: object }) => {
      assert.equal(closed, false);
      assert.equal(opts.subscribe, undefined);
      callerReads++;
      return { entries: [{ agent: snapshot }], pageInfo: {} };
    } } };
    try { return await handlers.get(method)!({}, { paseo, account: { permissions } }); }
    finally { closed = true; }
  };
  try {
    await assert.rejects(invoke('ledger.ensure', ['daemon.manage']), /workspace.read/);
    assert.equal(reads, 0);
    assert.deepEqual(await invoke('ledger.ensure'), { tracking: true });
    assert.equal(harnessOf('acme-web'), 'codex');
    const now = Date.now();
    t.mock.method(Date, 'now', () => now + 31_000);
    assert.deepEqual(await invoke('ledger.ensure'), { tracking: true });
    await invoke('ledger.overview');
    assert.equal(callerReads, 1);
    assert.equal(reads, 2);
    finish();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(harnessOf('acme-web'), 'claude');

    // The same connection can lose workspace visibility between pushes.
    let allowed = true, pushes = 0;
    const caller = {
      account: { permissions: ['workspace.read', 'daemon.manage'] },
      paseo: { agents: {
        list: async () => ({ entries: allowed ? [{ agent: snapshot }] : [], pageInfo: {} }),
        ref: () => ({ refresh: async () => { throw new Error('outside scope: sample'); } }),
      } },
    } as unknown as PluginHandlerContext;
    const access = callerAccess(caller);
    const feed = checkedFeed({
      paseo: caller.paseo, signal: new AbortController().signal, push: async () => { pushes++; },
    }, access.overview);
    const overview = await invoke('ledger.overview') as Parameters<typeof feed.push>[0];
    await feed.push(overview);
    allowed = false;
    await assert.rejects(feed.push(overview), /^Error: Cannot verify access to ledger data$/);
    await assert.rejects(feed.push({ ...overview, history: { ...overview.history!, status: 'loading' } }),
      /Cannot verify access/);
    assert.equal(pushes, 1);
    assert.equal(refreshed, 0, 'denied caller reads never fall back to the tracker');

    timeline({ agentId: snapshot.id, subscriptionId: 'next', event: { type: 'subscription_restored' } });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(refreshed, 1);
    timeline({ agentId: snapshot.id, timestamp: '2026-01-01T00:00:00Z',
      event: { type: 'turn_started', provider: snapshot.provider, turnId: 'turn' } });
    timeline({ agentId: snapshot.id, timestamp: '2026-01-01T00:00:01Z',
      event: { type: 'turn_completed', provider: snapshot.provider, turnId: 'turn', usage: { inputTokens: 12, outputTokens: 5 } } });
    await whenPersisted();
    assert.equal(released, 0);
  } finally { finish(); await stop(); }
  assert.equal(released, 3);
  assert.equal(published, 1);
});
