import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ledgerHistorySummary, type TurnRecord } from '../shared/ledger.ts';

test('the history peak uses normalized committed counts within the snapshot, agent and date bounds', async () => {
  const home = await mkdtemp(join(tmpdir(), 'tl-peak-'));
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  try {
    const dir = join(home, 'plugins', 'token-ledger');
    await mkdir(dir, { recursive: true });
    const since = '2026-01-02T00:00:00Z', until = '2026-01-03T00:00:00Z';
    let id = 0;
    const row = (agentId: string, fields: Partial<TurnRecord> = {}): TurnRecord => ({
      v: 1, id: 'entry-' + ++id, agentId, turnId: 'turn', provider: 'codex', model: 'acme',
      startedAt: null, endedAt: since, durationMs: null, status: 'completed',
      input: 8_000, cached: 4_000, cacheWrite: 500, output: 2_000, costUsd: null,
      sessionCostUsd: null, modelCalls: 1, quality: 'exact', source: 'turn_usage', ...fields,
    });
    const unknown = { input: null, cached: null, cacheWrite: null, output: null };
    const seed = [
      ...Array.from({ length: 247 }, () => row('equal')),
      row('mixed', { endedAt: '2026-01-01T23:59:59Z', output: 300_000 }),
      row('mixed', { endedAt: until, output: 400_000 }),
      row('mixed', { tokenScope: 'unknown', output: 900_000 }),
      row('mixed', { tokenScope: 'session', output: 800_000 }),
      row('mixed', { provider: 'claude', input: 20_000, output: null }),
      ...Array.from({ length: 1_000 }, () => row('mixed')),
      row('other', { output: 500_000 }),
      row('missing', unknown), row('zero', { ...unknown, cached: 0 }),
      row('snapshots', { tokenScope: 'session', input: 9_000_000 }),
    ];
    await writeFile(join(dir, 'ledger.jsonl'), seed.map(record => JSON.stringify(record)).join('\n') + '\n');
    await writeFile(join(dir, 'openrouter-pricing.json'), JSON.stringify({ fetchedAt: new Date().toISOString(), prices: [] }));
    const { ensurePricing } = await import('./pricing.ts');
    const { historyPage, historySummary } = await import('./history.ts');
    const { dataFilePath, appendRecord, loadStore } = await import('./store.ts');
    await ensurePricing();
    await loadStore();

    const equal = await historyPage({ agentId: 'equal', limit: 10 });
    const uniform = ledgerHistorySummary.output.parse(await historySummary({ agentId: 'equal', snapshot: equal.snapshot }));
    assert.equal(uniform.matchedRows, 247);
    assert.equal(uniform.maxTurnTokens, 10_000);
    assert.equal(equal.rows[0].row.input, 3_500);
    const { maxTurnTokens, ...legacy } = uniform;
    assert.equal(ledgerHistorySummary.output.parse(legacy).maxTurnTokens, undefined);
    for (const agentId of ['missing', 'snapshots', 'absent']) {
      assert.equal((await historySummary({ agentId })).maxTurnTokens, null);
    }
    assert.equal((await historySummary({ agentId: 'zero' })).maxTurnTokens, 0);
    const q = { agentId: 'mixed', since, until };
    const first = await historyPage({ ...q, limit: 10 });
    assert.ok(first.rows.every(r => r.row.output === 2_000));
    const pinned = { ...q, snapshot: first.snapshot };
    assert.equal((await historySummary(pinned)).maxTurnTokens, 24_500);
    assert.equal((await historySummary({ agentId: 'mixed' })).maxTurnTokens, 408_000);
    assert.equal((await historySummary({ since, until })).maxTurnTokens, 508_000);

    // Capture a second, uncached snapshot. Reconstruct its prefix after a
    // larger append, with the file offline to catch any detail reads.
    const otherRange = { ...q, until: '2026-01-02T23:00:00Z' };
    const cold = await historyPage({ ...otherRange, limit: 10 });
    await appendRecord(row('mixed', { output: 2_000_000 }));
    const second = await historyPage({ ...q, cursor: first.nextCursor! });
    assert.equal(second.snapshot, first.snapshot);
    const path = dataFilePath();
    await rename(path, path + '.offline');
    assert.equal((await historySummary({ ...otherRange, snapshot: cold.snapshot })).maxTurnTokens, 24_500);
    assert.equal((await historySummary(pinned)).maxTurnTokens, 24_500);
    assert.equal((await historySummary(q)).maxTurnTokens, 2_008_000);
    assert.equal((await historySummary({ agentId: 'mixed', since: until })).maxTurnTokens, 408_000);
  } finally {
    if (previous === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = previous;
    await rm(home, { recursive: true, force: true });
  }
});
