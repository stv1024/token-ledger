import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { PaseoApi } from '@getpaseo/client';
import { ledgerOverview, type TurnRecord } from '../shared/ledger.ts';
import { hitRate, summaryHitRate, usefulHitRate } from '../shared/pricing.ts';
import { ownedSnapshot } from '../shared/subscription-test-helpers.ts';
import { createState, noteUsage, streamTurn } from './turns.ts';

// Store and pricing capture the home directory at import time.
const previousHome = process.env.PASEO_HOME;
const home = await mkdtemp(join(tmpdir(), 'token-ledger-baseline-'));
process.env.PASEO_HOME = home;
after(async () => {
  if (previousHome === undefined) delete process.env.PASEO_HOME;
  else process.env.PASEO_HOME = previousHome;
  await rm(home, { recursive: true, force: true });
});
const dir = join(home, 'plugins', 'token-ledger');
await mkdir(dir, { recursive: true });
await writeFile(join(dir, 'pricing.json'), JSON.stringify({
  version: 1, currency: 'USD', prices: [
    { model: 'acme/metered', tiers: [{ input: 2, cacheRead: 1, cacheWrite: 3, output: 4 }] },
  ],
}));
await writeFile(join(dir, 'openrouter-pricing.json'), JSON.stringify({
  fetchedAt: new Date().toISOString(), prices: [],
}));
const { ensurePricing, enrichTurn } = await import('./pricing.ts');
const { summaryFromRows } = await import('./read-model.ts');
await ensurePricing();

const start = '2026-01-01T15:59:59.000Z';
const midnight = '2026-01-01T16:00:00.000Z';
function history(id: string, fields: Partial<TurnRecord> = {}): TurnRecord {
  return {
    v: 1, id, agentId: 'a', turnId: id, provider: 'claude', model: 'acme/unlisted',
    startedAt: start, endedAt: midnight, durationMs: null, status: 'completed',
    input: 60, cached: 30, cacheWrite: 10, output: 5, costUsd: null, sessionCostUsd: null,
    modelCalls: 1, quality: 'exact', source: 'turn_usage', ...fields,
  };
}

test('measured zeros survive aggregation while unavailable usage stays unknown', () => {
  const zero = enrichTurn(history('zero', {
    input: 0, cached: 0, cacheWrite: 0, output: 0, costUsd: 0,
  }), 1);
  const missing = enrichTurn(history('missing', {
    input: null, cached: null, cacheWrite: undefined, output: null,
    quality: 'unavailable', source: 'none', modelCalls: null,
  }), 2);
  const unknown = summaryFromRows([missing]);
  const mixed = summaryFromRows([missing, zero]);
  for (const key of ['input', 'cached', 'output', 'costUsd', 'effectiveCostUsd'] as const) {
    assert.equal(unknown[key], null, key);
    assert.equal(mixed[key], 0, key);
  }
  assert.equal(unknown.cacheWrite ?? null, null);
  assert.equal(mixed.cacheWrite, 0);
  assert.equal(zero.costSource, 'reported');
  assert.equal(mixed.incompleteTurns, 1);
  assert.equal(mixed.unpricedTurns, 1);
  assert.equal(summaryHitRate(mixed), null);
});

test('unpriced usage counts tokens, estimates fill missing costs and reports take precedence', () => {
  const unpriced = enrichTurn(history('unpriced'), 1);
  const priced = { model: 'acme/metered', input: 1_000_000, cached: 0, cacheWrite: 0, output: 0 };
  const estimate = enrichTurn(history('estimate', priced), 2);
  const report = enrichTurn(history('report', { ...priced, costUsd: 0.25 }), 3);
  assert.equal(unpriced.effectiveCostUsd, null);
  assert.equal(unpriced.costSource, null);
  assert.equal(estimate.costSource, 'override');
  assert.equal(estimate.costUsd, null);
  assert.equal(estimate.effectiveCostUsd, 2);
  assert.equal(report.costSource, 'reported');
  assert.equal(report.effectiveCostUsd, 0.25);
  const totals = summaryFromRows([unpriced, estimate, report]);
  assert.equal(totals.input, 2_000_060);
  assert.equal(totals.costUsd, 0.25);
  assert.equal(totals.effectiveCostUsd, 2.25);
  assert.equal(totals.estimatedTurns, 1);
  assert.equal(totals.unpricedTurns, 1);
  assert.equal(totals.partialCostTurns, 0);
});

test('legacy session and unknown snapshots remain visible but contribute no tokens or cost', () => {
  const turn = enrichTurn(history('turn', { costUsd: 0.5 }), 1);
  const snapshots = ['omp', 'acme-web'].map((provider, i) => enrichTurn(history(provider, {
    provider, model: 'acme/metered', input: 9000, costUsd: 9,
  }), i + 2));
  assert.deepEqual(snapshots.map(row => row.tokenScope), ['session', 'unknown']);
  for (const row of snapshots) {
    assert.equal(row.input, 9000);
    assert.equal(row.modelCalls, null);
    assert.equal(row.effectiveCostUsd, null);
  }
  const totals = summaryFromRows([turn, ...snapshots]);
  assert.equal(totals.turns, 3);
  assert.equal(totals.unmeasuredTurns, 2);
  assert.equal(totals.unpricedTurns, 2);
  assert.equal(totals.unknownPromptTurns, 2);
  for (const key of ['input', 'cached', 'cacheWrite', 'output', 'costUsd', 'effectiveCostUsd'] as const) {
    assert.equal(totals[key], turn[key], key);
  }
  assert.deepEqual(summaryHitRate(totals), { ratio: 0.3, upperBound: false });
});

test('missing writes bound the weighted hit rate and only bounds are hidden at 99.5%', () => {
  const exact = enrichTurn(history('exact'), 1);
  const floor = enrichTurn(history('floor', { input: 1, cached: 199, cacheWrite: undefined }), 2);
  assert.equal(floor.promptTokens, null);
  assert.equal(floor.minPromptTokens, 200);
  const bound = hitRate(floor.cached, floor.promptTokens, floor.minPromptTokens);
  assert.deepEqual(bound, { ratio: 0.995, upperBound: true });
  assert.equal(usefulHitRate(bound), null);
  assert.equal(usefulHitRate(summaryHitRate(summaryFromRows([floor]))), null);
  assert.deepEqual(usefulHitRate(hitRate(199, 200)), { ratio: 0.995, upperBound: false });
  const mixed = summaryFromRows([exact, floor]);
  assert.equal(mixed.promptTokens, 100);
  assert.equal(mixed.promptFloorTokens, 200);
  assert.deepEqual(usefulHitRate(summaryHitRate(mixed)), { ratio: 229 / 300, upperBound: true });
});

test('a canceled request counts once when its late snapshot is replayed on retry', () => {
  const state = createState();
  const base = { agentId: 'a', timestamp: start };
  const begin = (turnId: string) => streamTurn(state, {
    ...base, event: { type: 'turn_started', provider: 'codex', turnId },
  });
  const observe = (turnId: string, inputTokens: number) => noteUsage(state, {
    id: 'a', activeTurn: { turnId, startedAt: start },
    lastUsage: { inputTokens, cachedInputTokens: 10, outputTokens: 2 },
  });
  begin('first');
  observe('first', 100);
  const canceled = streamTurn(state, {
    ...base, event: { type: 'turn_canceled', provider: 'codex', turnId: 'first', reason: 'cancel' },
  });
  assert.ok(canceled);
  assert.equal(canceled.status, 'canceled');
  assert.equal(canceled.quality, 'partial');
  begin('retry');
  observe('first', 150);
  observe('retry', 150);
  const retry = streamTurn(state, {
    agentId: 'a', timestamp: midnight, event: {
      type: 'turn_completed', provider: 'codex', turnId: 'retry',
      usage: { inputTokens: 50, cachedInputTokens: 5, outputTokens: 3 },
    },
  });
  assert.ok(retry);
  assert.equal(retry.modelCalls, 1);
  const totals = summaryFromRows([enrichTurn(canceled, 1), enrichTurn(retry, 2)]);
  assert.equal(totals.turns, 2);
  assert.equal(totals.input, 135);
  assert.equal(totals.cached, 15);
  assert.equal(totals.output, 5);
});

test('overview filters v1 history by inclusive local midnight even for reused turn IDs', async () => {
  const records = [
    history('old', { agentId: 'old-only', endedAt: start, costUsd: 1 }),
    history('before', { turnId: 't1', endedAt: '2026-01-01T15:59:59.999Z', costUsd: 2 }),
    history('crossing', { turnId: 't1', costUsd: 4 }),
    history('later', { agentId: 'b', startedAt: midnight, endedAt: '2026-01-01T16:00:01.000Z', costUsd: 8 }),
  ];
  await writeFile(join(dir, 'ledger.jsonl'), records.map(row => JSON.stringify(row)).join('\n') + '\n');
  const list = async () => ownedSnapshot({ entries: [], pageInfo: { nextCursor: null } }, () => {}).page;
  const paseo = { agents: { list }, workspaces: { list } } as unknown as PaseoApi;
  const { ensureTracker, handleOverview, stopTracker } = await import('./tracker.ts');
  const overview = async (since?: string) => ledgerOverview.output.parse(await handleOverview({ since }, { paseo }));
  try {
    // A cold read may legitimately return the loading view after 150 ms.
    await ensureTracker(paseo);
    const all = await overview();
    assert.equal(all.totals.turns, 4);
    assert.equal(all.totals.effectiveCostUsd, 15);
    const today = await overview('2026-01-02T00:00:00+08:00');
    assert.equal(today.totals.turns, 2);
    assert.equal(today.totals.input, 120);
    assert.equal(today.totals.effectiveCostUsd, 12);
    assert.deepEqual(today.groups.flatMap(group => group.agents.map(a => a.agentId)).sort(), ['a', 'b']);
    assert.equal((await overview('2026-01-01T16:00:00.001Z')).totals.effectiveCostUsd, 8);
    assert.deepEqual((await overview()).totals, all.totals);
  } finally {
    await stopTracker();
  }
});
