import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PaseoApi, PaseoAgentTimelineEvent, PaseoAgentUpdate } from '@getpaseo/client';
import { ledgerSync, ledgerOverview, type OverviewResult, type SyncResult } from '../shared/ledger.ts';
import { ownedSnapshot } from '../shared/subscription-test-helpers.ts';

async function waitFor(condition: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error('condition not reached');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('tracker starts without UI, serves validated RPCs, normalizes raw disk usage, and cleans up', async () => {
  const home = await mkdtemp(join(tmpdir(), 'token-ledger-tracker-test-'));
  const oldHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  const dir = join(home, 'plugins', 'token-ledger');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'pricing.json'), JSON.stringify({version: 1, currency: 'USD', prices: [{
    providers: ['codex'], model: 'gpt-5', tiers: [{input: 10, cacheRead: 1, cacheWrite: 15, output: 20}],
  }]}));
  await writeFile(join(dir, 'openrouter-pricing.json'), JSON.stringify({fetchedAt: new Date().toISOString(), prices: []}));
  let update: (event: PaseoAgentUpdate) => void = () => {};
  let timeline: (event: PaseoAgentTimelineEvent) => void = () => {};
  let removed = 0;
  const published: Array<{id: string; data: {quality: string}}> = [];
  let catalogSubscriptions = 0;
  let listCalls = 0;
  const snapshot = { id: 'a', provider: 'codex', model: 'gpt-5', workspaceId: 'w', title: 'Test',
    status: 'idle', updatedAt: '2026-09-14T00:00:00Z', lastUsage: undefined };
  const handle = { refresh: async () => snapshot, current: () => snapshot,
    timeline: { append: async (item: {id: string; data: {quality: string}}) => {
      const lines = await readFile(store.dataFilePath(), "utf8");
      assert.ok(lines.includes(item.id.replace("token-ledger:", "")), "summary must follow durable append");
      published.push(item);
      if (published.length === 1) throw new Error("simulate uncertain transport acknowledgement");
      return {seq: 1, epoch: "test"};
    }, subscribe: (fn: typeof timeline) => { timeline = fn; return Object.assign(() => {}, { ready: Promise.resolve(), release: async () => { removed++; } }); } } };
  const paseo = { agents: {
    subscribe: (fn: typeof update) => { update = fn; catalogSubscriptions++; return () => { removed++; }; },
    list: async (options: {page?: {cursor?: string}; subscribe?: object}) => {
      listCalls++;
      if (options.page?.cursor) return { entries: [{agent: {...snapshot, id: "page-two", workspaceId: "w2", updatedAt: "2026-09-15T00:00:00Z", status: "closed"}}], pageInfo: {nextCursor: null} };
      const page = { entries: [{agent: snapshot}], pageInfo: {nextCursor: "next"} };
      if (!options.subscribe) return page;
      catalogSubscriptions++;
      const owned = ownedSnapshot(page, () => { removed++; });
      update = (event) => owned.update({ type: 'agent_update', payload: event });
      return owned.page;
    }, ref: () => handle,
  }, workspaces: { list: async () => ownedSnapshot({ entries: [{id: 'w', title: 'Workspace', name: 'workspace'}, {id: 'w2', title: 'Older Workspace', name: 'older-workspace'}], pageInfo: {nextCursor: null} }, () => { removed++; }).page } } as unknown as PaseoApi;
  const tracker = await import('./tracker.ts');
  const store = await import('./store.ts');
  try {
    await Promise.all([tracker.prepareAgent(paseo, 'a'), tracker.ensureTracker(paseo)]);
    assert.equal(catalogSubscriptions, 1);
    timeline({ agentId: 'a', timestamp: '2026-09-14T00:00:00Z', event: {type: 'turn_started', provider: 'codex', turnId: 't1'} });
    update({kind: 'upsert', agent: {...snapshot, activeTurn: {turnId: 't1', startedAt: '2026-09-14T00:00:00Z'},
      // Synthetic reducer extension: the current public Paseo type lacks writes.
      lastUsage: {inputTokens: 100, cachedInputTokens: 80, cacheWriteInputTokens: 10, outputTokens: 5}}} as unknown as PaseoAgentUpdate);
    const live = await tracker.handleSync({agentId: 'a'}, {paseo});
    assert.equal(live.inFlight?.input, 10);
    assert.equal(live.inFlight?.cacheWrite, 10);
    assert.equal(live.inFlight?.effectiveCostUsd, 0.00043);
    assert.equal(live.inFlight?.costSource, 'override');
    timeline({ agentId: 'a', timestamp: '2026-09-14T00:00:01Z', event: {type: 'turn_completed', provider: 'codex', turnId: 't1'} });
    const result = ledgerSync.output.parse(await tracker.handleSync({agentId: 'a'}, {paseo}));
    assert.equal(result.summary.turns, 1); assert.equal(result.records[0].input, 10);
    assert.equal(result.summary.cacheWrite, 10);
    assert.equal(result.records[0].requests?.[0].cacheWrite, 10);
    assert.equal(result.records[0].quality, 'partial');
    await tracker.whenPersisted();
    assert.equal(store.historyIndex().recentRecords()[0].input, 100);
    // Moving from memory to disk changes the revision once; then it is stable.
    const stored = await tracker.handleSync({agentId: "a"}, {paseo});
    assert.deepEqual(stored.summary, result.summary);
    const unchanged = await tracker.handleSync({agentId: "a", knownRecordsRevision: stored.recordsRevision}, {paseo});
    assert.deepEqual(unchanged.records, []);
    assert.deepEqual(unchanged.summary, result.summary);
    const beforeOverview = listCalls;
    const overview = ledgerOverview.output.parse(await tracker.handleOverview({}, {paseo}));
    assert.equal(overview.totals.turns, 1);
    assert.equal(overview.totals.cacheWrite, 10);
    assert.equal(overview.groups[0].workspaceName, 'Older Workspace', 'workspaces follow their most recent session, not their names');
    assert.equal(overview.groups[0].agents[0].agentId, 'page-two');
    assert.equal(overview.groups[1].workspaceName, 'Workspace');
    await tracker.handleOverview({}, {paseo});
    assert.equal(listCalls, beforeOverview);
    const inRange = ledgerOverview.output.parse(await tracker.handleOverview({since: '2026-09-14T00:00:01.000Z'}, {paseo}));
    assert.equal(inRange.totals.turns, 1, 'a turn that ends on the bound is in the range');
    assert.equal(inRange.totals.cacheWrite, 10);
    assert.deepEqual(inRange.groups.flatMap((group) => group.agents.map((agent) => agent.agentId)), ['a'], 'idle agents without turns in the range are hidden');
    const afterRange = ledgerOverview.output.parse(await tracker.handleOverview({since: '2026-09-14T00:00:01.001Z'}, {paseo}));
    assert.equal(afterRange.totals.turns, 0);
    assert.deepEqual(afterRange.groups, []);
    // Plugin subscriptions push the same payloads; clients do not poll.
    const feed: SyncResult[] = [];
    const feedAbort = new AbortController();
    const served = tracker.serveSync({ agentId: 'a' }, {
      paseo, signal: feedAbort.signal, push: async (event) => { feed.push(event); },
    }, { debounceMs: 5, safetyMs: 200 });
    await waitFor(() => feed.length === 1);
    assert.equal(feed[0].summary.turns, 1);
    assert.equal(feed[0].records.length, 1);
    timeline({ agentId: 'a', timestamp: '2026-09-14T00:00:02Z', event: {type: 'turn_started', provider: 'codex', turnId: 't2'} });
    await waitFor(() => feed.length >= 2);
    assert.equal(feed.at(-1)!.inFlight?.turnId, 't2', 'a live turn reaches the pill without a request');
    assert.deepEqual(feed.at(-1)!.records, [], 'unchanged history is not resent');
    feedAbort.abort();
    await served;
    const overviews: OverviewResult[] = [];
    const overviewAbort = new AbortController();
    const servedOverview = tracker.serveOverview({ since: '2026-09-14T00:00:00.000Z' }, {
      paseo, signal: overviewAbort.signal, push: async (event) => { overviews.push(event); },
    }, { debounceMs: 5, safetyMs: 200 });
    await waitFor(() => overviews.length === 1);
    assert.equal(overviews[0].totals.turns, 1);
    overviewAbort.abort();
    await servedOverview;
    await tracker.stopTracker(); assert.equal(removed, 3);
    assert.equal(published.length, 2);
    assert.equal(published[0].id, published[1].id);
    assert.equal(published[1].data.quality, "partial");
    timeline({ agentId: 'a', timestamp: '2026-09-14T00:00:02Z', event: {type: 'turn_started', provider: 'codex', turnId: 't2'} });
    assert.equal(store.historyIndex().recentRecords().length, 1);
  } finally {
    await tracker.stopTracker();
    if (oldHome === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = oldHome;
    await rm(home, { recursive: true, force: true });
  }
});
