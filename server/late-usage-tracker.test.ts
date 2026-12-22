import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PaseoApi, PaseoAgentTimelineEvent, PaseoAgentUpdate } from '@getpaseo/client';
import { ownedSnapshot } from '../shared/subscription-test-helpers.ts';

test('tracker persists the drained turn and prices bare antigravity model IDs in the google namespace', async () => {
  const home = await mkdtemp(join(tmpdir(), 'token-ledger-late-usage-'));
  const oldHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  const dir = join(home, 'plugins', 'token-ledger');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'pricing.json'), JSON.stringify({ version: 1, currency: 'USD', prices: [] }));
  // Synthetic USD per million tokens; only the namespace matters.
  await writeFile(join(dir, 'openrouter-pricing.json'), JSON.stringify({ fetchedAt: new Date().toISOString(), prices: [
    { id: 'google/gemini-test', prompt: 1, completion: 4, cacheRead: 0.1 },
  ] }));
  let update: (event: PaseoAgentUpdate) => void = () => {};
  let timeline: (event: PaseoAgentTimelineEvent) => void = () => {};
  const snapshot = { id: 'a', provider: 'antigravity', model: 'gemini-test', workspaceId: 'w', title: 'Test',
    status: 'running', updatedAt: '2026-11-27T00:00:00Z', lastUsage: undefined };
  const handle = { refresh: async () => snapshot, current: () => snapshot,
    timeline: { append: async () => ({ seq: 1, epoch: 'test' }),
      subscribe: (fn: typeof timeline) => { timeline = fn; return Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} }); } } };
  const paseo = { agents: {
    subscribe: () => () => {},
    list: async (options: { subscribe?: object }) => {
      const page = { entries: [{ agent: snapshot }], pageInfo: { nextCursor: null } };
      if (!options.subscribe) return page;
      const owned = ownedSnapshot(page);
      update = (event) => owned.update({ type: 'agent_update', payload: event });
      return owned.page;
    }, ref: () => handle,
  }, workspaces: { list: async () => ownedSnapshot({ entries: [], pageInfo: { nextCursor: null } }).page } } as unknown as PaseoApi;
  const tracker = await import('./tracker.ts');
  const store = await import('./store.ts');
  const turn = (type: string, turnId: string, second: number) =>
    timeline({ agentId: 'a', timestamp: `2026-11-27T00:00:${second}0.000Z`, event: { type, provider: 'antigravity', turnId, reason: 'Interrupted' } as never });
  const usage = (turnId: string, lastUsage: object) =>
    update({ kind: 'upsert', agent: { ...snapshot, activeTurn: { turnId, startedAt: null }, lastUsage } } as unknown as PaseoAgentUpdate);
  try {
    await tracker.prepareAgent(paseo, 'a');
    turn('turn_started', 'A', 0);
    turn('turn_canceled', 'A', 1);
    turn('turn_started', 'B', 1);
    usage('B', { inputTokens: 1_000_000, cachedInputTokens: 2_000_000, outputTokens: 100_000 });
    const pending = await tracker.handleSync({ agentId: 'a' }, { paseo });
    assert.equal(pending.records.length, 0);
    assert.equal(pending.inFlight?.input, null);
    usage('B', { inputTokens: 200, cachedInputTokens: 300, outputTokens: 10 });
    const synced = await tracker.handleSync({ agentId: 'a' }, { paseo });
    assert.equal(synced.records.length, 1);
    const [a] = synced.records;
    assert.equal(a.turnId, 'A');
    assert.equal(a.tokenScope, 'turn');
    assert.equal(a.input, 1_000_000);
    assert.equal(a.costSource, 'openrouter');
    assert.ok(Math.abs(a.effectiveCostUsd! - 1.6) < 1e-9, `${a.effectiveCostUsd}`);
    const { estimateUsageCost } = await import('./pricing.ts');
    const bare = { model: 'gemini-test', input: 1_000_000, cached: 0, cacheWrite: 0, output: 0 };
    assert.equal(estimateUsageCost({ ...bare, provider: 'claude' }).effectiveCostUsd, null, 'other harnesses get no namespace');
    assert.equal(estimateUsageCost({ ...bare, provider: 'antigravity' }).effectiveCostUsd, 1);
    assert.equal(synced.inFlight?.turnId, 'B');
    assert.equal(synced.inFlight?.input, 200);
    turn('turn_canceled', 'B', 2);
    await tracker.stopTracker();
    const records = store.historyIndex().recentRecords();
    assert.deepEqual(records.map((record) => [record.turnId, record.status, record.input]), [['A', 'canceled', 1_000_000], ['B', 'canceled', 200]]);
  } finally {
    await tracker.stopTracker();
    if (oldHome === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = oldHome;
    await rm(home, { recursive: true, force: true });
  }
});
