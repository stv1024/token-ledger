import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PaseoApi } from './paseo-types.ts';
import type { TurnRecord } from '../shared/ledger.ts';
import { ownedSnapshot } from '../shared/subscription-test-helpers.ts';

test('a stalled or torn append leaves live rows visible and history frozen, then prices refresh coherently', async t => {
  const previous = process.env.PASEO_HOME;
  const home = await mkdtemp(join(tmpdir(), 'tl-history-live-'));
  process.env.PASEO_HOME = home;
  const dir = join(home, 'plugins', 'token-ledger');
  const list = async () => ownedSnapshot({ entries: [], pageInfo: { nextCursor: null } }).page;
  const paseo = { agents: { list }, workspaces: { list } } as unknown as PaseoApi;
  await mkdir(dir, { recursive: true });
  const price = (input: number) => writeFile(join(dir, 'pricing.json'), JSON.stringify({
    version: 1, currency: 'USD', prices: [{ model: 'acme', tiers: [{ input, output: 1, cacheRead: 0 }] }],
  }));
  await price(1);
  await writeFile(join(dir, 'openrouter-pricing.json'), JSON.stringify({ fetchedAt: new Date().toISOString(), prices: [] }));
  const agentId = 'demo';
  const q = { agentId };
  const seed: TurnRecord = {
    v: 1, id: 'old', agentId, turnId: 't', provider: 'codex', model: 'acme',
    startedAt: null, endedAt: '2026-01-01T15:59:59.999Z', durationMs: null, status: 'completed',
    input: 1_000_000, cached: 0, output: 0, costUsd: null, sessionCostUsd: null, modelCalls: 1,
    quality: 'exact', source: 'turn_usage',
  };
  const since = '2026-01-01T16:00:00.000Z';
  const pending = { ...seed, endedAt: since, input: 2_000_000 };
  await writeFile(join(dir, 'ledger.jsonl'), JSON.stringify(seed));
  const journal = join(dir, 'tracker-state.json');
  await writeFile(journal, JSON.stringify({ v: 1, states: [], pending: [pending] }));
  const store = await import('./store.ts');
  const { ensurePricing } = await import('./pricing.ts');
  const tracker = await import('./tracker.ts');
  const { historyPage, historySummary } = await import('./history.ts');
  function gate() {
    let resolve!: () => void;
    const promise = new Promise<void>(done => { resolve = done; });
    return { promise, resolve };
  }
  const wait = gate();
  const writing = gate();
  try {
    await ensurePricing();
    await store.loadStore();
    const probe = await open(store.dataFilePath(), 'r');
    const prototype = Object.getPrototypeOf(probe);
    await probe.close();
    const original = prototype.write;
    const injected = t.mock.method(prototype, 'write', async function (this: typeof probe, ...args: unknown[]) {
      if (Buffer.isBuffer(args[0]) && args[0].toString().includes('"input":2000000')) {
        writing.resolve();
        await wait.promise;
        await original.call(this, args[0], 0, 22, args[3]);
        throw new Error('synthetic partial append');
      }
      return original.apply(this, args);
    });
    const errors: unknown[] = [];
    const capture = t.mock.method(console, 'error', (...args: unknown[]) => { errors.push(args[1]); });
    const starting = tracker.ensureTracker(paseo);
    await writing.promise;
    await starting;
    const live = await tracker.handleSync(q, { paseo });
    assert.equal(live.history?.pendingRows, 1);
    assert.equal(live.summary.effectiveCostUsd, 3);
    assert.equal(live.records.length, 2);
    const page = await historyPage(q);
    assert.equal(page.rows.length, 1);
    assert.equal((await tracker.handleOverview({ since }, { paseo })).totals.effectiveCostUsd, 2);
    assert.equal((await historySummary({ since })).matchedRows, 0);
    assert.equal(JSON.parse(await readFile(journal, 'utf8')).pending.length, 1);
    wait.resolve();
    await tracker.whenPersisted();
    injected.mock.restore();
    capture.mock.restore();
    assert.match(String(errors[0]), /synthetic partial append/);
    const failed = await tracker.handleSync(q, { paseo });
    assert.equal(failed.history?.status, 'write_failed');
    assert.equal(failed.history?.pendingRows, 1);
    assert.equal(failed.summary.turns, 2);
    await store.appendRecord(pending);
    assert.equal((await historySummary({ ...q, snapshot: page.snapshot })).coverage.invalidLinesGlobal, 0);
    const committed = await historySummary(q);
    assert.equal(committed.coverage.invalidLinesGlobal, 1);
    assert.equal(committed.coverage.repeatedIdsGlobal, 1);
    assert.equal(committed.summary.turns, 2);
    assert.equal(committed.summary.effectiveCostUsd, 3);
    assert.equal((await historySummary({ since })).matchedRows, 1);

    await price(4);
    const now = Date.now();
    t.mock.method(Date, 'now', () => now + 31_000);
    await ensurePricing();
    const repriced = historySummary(q);
    await store.appendRecord({ ...seed, id: 'late', endedAt: since });
    await repriced;
    await assert.rejects(historySummary({ ...q, snapshot: committed.snapshot }), /stale_cursor/);
    const fresh = await historySummary(q);
    assert.equal(fresh.summary.effectiveCostUsd, 16);
    assert.equal((await historySummary({ since })).summary.effectiveCostUsd, 12);
    assert.equal((await tracker.handleOverview({ since }, { paseo })).totals.effectiveCostUsd, 12);
    assert.equal((await tracker.handleSync(q, { paseo })).summary.effectiveCostUsd, 16);
    assert.deepEqual((await historyPage(q)).rows.map(r => r.row.effectiveCostUsd), [4, 8, 4]);
    await tracker.stopTracker();
    assert.equal(JSON.parse(await readFile(journal, 'utf8')).pending.length, 0);
    assert.equal((await historySummary(q)).matchedRows, 3);
  } finally {
    wait.resolve();
    t.mock.restoreAll();
    await tracker.stopTracker();
    if (previous === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = previous;
    await rm(home, { recursive: true, force: true });
  }
});
