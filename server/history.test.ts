import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { appendFile, mkdir, mkdtemp, readFile, rename, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ledgerHistoryPage, ledgerHistorySummary, type TurnRecord } from '../shared/ledger.ts';

const row = (i: number, fields: Partial<TurnRecord> = {}): TurnRecord => ({
  v: 1, id: 'row-' + i, agentId: 'demo', turnId: 't' + i % 3, provider: 'codex', model: 'acme-测试',
  startedAt: null, endedAt: new Date(Date.UTC(2026, 0, 1) + (i % 7) * 1000).toISOString(),
  durationMs: null, status: 'completed', input: 100, cached: 10, output: i,
  costUsd: 0.0000012, sessionCostUsd: null, modelCalls: 1, quality: 'exact', source: 'turn_usage', ...fields,
});
const line = (r: TurnRecord) => JSON.stringify(r);
async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'tl-history-'));
  const dir = join(home, 'plugins', 'token-ledger');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'openrouter-pricing.json'), JSON.stringify({ fetchedAt: new Date().toISOString(), prices: [] }));
  return { home, dir, legacy: join(dir, 'ledger.jsonl'), data: join(dir, 'history-v1', 'turns.jsonl'),
    cleanup: () => rm(home, { recursive: true, force: true }) };
}

async function restart(home: string, code: string) {
  return promisify(execFile)(process.execPath, ['--input-type=module', '-e', [
    "import assert from 'node:assert/strict';",
    "import * as store from './server/store.ts';",
    "import { historyPage, historySummary } from './server/history.ts';",
    "import { ensurePricing } from './server/pricing.ts';",
    "await ensurePricing();",
    code,
  ].join('\n')], { cwd: join(import.meta.dirname, '..'), env: { ...process.env, PASEO_HOME: home } });
}

test('247 interleaved rows page by position through appends, restart and repricing', async () => {
  const { home, dir, legacy, data, cleanup } = await fixture();
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  try {
    const original = Array.from({ length: 247 }, (_, i) => row(i + 1));
    const seed = original.flatMap((r, i) => [line(row(i, { agentId: 'other', id: 'other-' + i })), line(r)]).join('\r\n');
    await writeFile(legacy, seed);
    await mkdir(join(dir, '.history-stage-unfinished'));
    const { historyPage, historySummary } = await import('./history.ts');
    const { appendRecord, loadStore } = await import('./store.ts');
    const { ensurePricing } = await import('./pricing.ts');
    const { summaryFromRows } = await import('./summary.ts');
    await ensurePricing();
    await loadStore();
    const query = { agentId: 'demo' };
    const first = ledgerHistoryPage.output.parse(await historyPage(query));
    assert.equal(first.coverage.priorHistory, 'unknown');
    assert.equal(first.coverage.validRows, 247);
    assert.equal(first.rows.length, 50);
    assert.ok(first.nextCursor);
    const second = historyPage({ ...query, cursor: first.nextCursor });
    const appends = Array.from({ length: 32 }, (_, i) => row(i + 248, { usageGap: true }));
    await Promise.all(appends.map(appendRecord));
    const rows = [...first.rows];
    let page = await second;
    for (;;) {
      assert.equal(page.snapshot, first.snapshot);
      assert.deepEqual(page.coverage, first.coverage);
      rows.push(...page.rows);
      if (!page.nextCursor) break;
      page = await historyPage({ ...query, cursor: page.nextCursor });
    }
    assert.equal(page.rows.length, 47);
    assert.deepEqual(rows.map(r => r.row.output), original.map(r => r.output).reverse());
    assert.equal(new Set(rows.map(r => r.rowKey)).size, 247);
    const pinned = ledgerHistorySummary.output.parse(await historySummary({ ...query, snapshot: first.snapshot }));
    assert.deepEqual(pinned.summary, summaryFromRows(rows.map(r => r.row).reverse()));
    assert.equal(pinned.matchedRows, 247);
    assert.equal((await historySummary(query)).matchedRows, 279);
    assert.equal((await historySummary(query)).coverage.usageGapRows, 32);
    assert.equal(await readFile(legacy, 'utf8'), seed);
    assert.ok((await readFile(data, 'utf8')).startsWith(seed + '\n'));
    const since = '2026-01-01T00:00:02.000Z', until = '2026-01-01T00:00:04.000Z';
    const filtered = { ...query, since, until };
    const range = await historyPage({ ...filtered, limit: 200 });
    const matches = [...original, ...appends].filter(r => r.endedAt >= since && r.endedAt < until);
    assert.deepEqual(range.rows.map(r => r.row.id), matches.reverse().map(r => r.id));
    assert.equal(range.nextCursor, null);
    assert.equal(range.coverage.validRows, 279);
    assert.equal((await historySummary({ ...filtered, snapshot: range.snapshot })).matchedRows, matches.length);
    for (const input of [{ agentId: 'other' }, { ...query, since }, { ...query, until }])
      await assert.rejects(historyPage({ ...input, cursor: first.nextCursor }), /stale_cursor/);
    for (const cursor of [first.snapshot, first.nextCursor + 'x', 'bad'])
      await assert.rejects(historyPage({ ...query, cursor }), /stale_cursor/);
    await assert.rejects(historySummary({ snapshot: first.snapshot }), /stale_cursor/);
    for (const limit of [0, 201, 1.5]) await assert.rejects(historyPage({ ...query, limit }));
    await assert.rejects(historyPage({ ...query, since: until, until: since }), /invalid_history_range/);
    await restart(home, [
      "const q = {agentId:'demo'};",
      "const p = await historyPage({...q, limit:200, cursor:" + JSON.stringify(first.nextCursor) + "});",
      'assert.deepEqual(p.rows.map(r=>r.row.output),Array.from({length:197},(_,i)=>197-i));',
      'assert.equal(p.nextCursor,null);',
      'assert.equal((await historySummary(q)).matchedRows,279);',
    ].join('\n'));
    await writeFile(join(dir, 'pricing.json'), JSON.stringify({
      version: 1, currency: 'USD', prices: [{ model: 'acme-测试', tiers: [{ input: 1, output: 2 }] }],
    }));
    await restart(home, "await assert.rejects(historyPage({agentId:'demo',cursor:" +
      JSON.stringify(first.nextCursor) + '}), /stale_cursor/);');
    const { setProviderBases } = await import('../shared/semantics.ts');
    setProviderBases({ 'acme-web': 'claude' });
    await assert.rejects(historySummary({ ...query, snapshot: first.snapshot }), /stale_cursor/);
    await appendFile(legacy, '\n' + line(row(999)));
    await restart(home, "await assert.rejects(store.loadStore(), /Legacy ledger changed/);");
    assert.equal((await readFile(data, 'utf8')).trim().split('\n').length, 526);
    await writeFile(legacy, seed);
    await truncate(data, 2);
    await assert.rejects(historyPage(query), /Short indexed history read/);
    await restart(home, "await assert.rejects(store.loadStore(), /Truncated history generation/);");
    await rename(data, data + '.backup');
    await restart(home, "await assert.rejects(store.loadStore(), {code:'ENOENT'});");
    await writeFile(join(dir, 'history-v1', 'manifest.json'), '{}');
    await restart(home, 'await assert.rejects(store.loadStore());');
  } finally {
    if (previous === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = previous;
    await cleanup();
  }
});

test('malformed UTF-8, large lines, undated v1 duplicates, gaps and same-ID pending replay survive recovery', async () => {
  const { home, dir, legacy, data, cleanup } = await fixture();
  try {
    const first = row(1, { endedAt: 'invalid', usageGap: true });
    const second = row(2, { id: first.id, model: '大'.repeat(50000), provider: 'omp' });
    const third = row(3, { id: first.id, tokenScope: 'unknown' });
    const next = row(4, { id: first.id });
    const seed = [line(first), ' ', '{', '{"v":1}', line(second), line(first)].join('\r\n');
    await writeFile(legacy, Buffer.concat([Buffer.from(seed + '\n'), Buffer.of(255), Buffer.from('\n')]));
    await writeFile(join(dir, 'tracker-state.json'), JSON.stringify({
      v: 1, states: [], pending: [first, third, next, third],
    }));
    const run = [
      "import { ensureTracker, whenPersisted, stopTracker, handleSync } from './server/tracker.ts';",
      "import { ownedSnapshot } from './shared/subscription-test-helpers.ts';",
      'const list = async () => ownedSnapshot({entries:[],pageInfo:{nextCursor:null}}).page;',
      'const paseo = {agents:{list}};',
      'await ensureTracker(paseo);',
      "const q = {agentId:'demo'};",
      'const live = await handleSync(q,{paseo});',
      'assert.equal(live.summary.turns,5);',
      'await whenPersisted();',
      'const p = await historyPage(q);',
      'assert.deepEqual(p.rows.map(r=>r.row.output),[4,3,1,2,1]);',
      'assert.equal(p.coverage.invalidLinesGlobal,3);',
      'assert.equal(p.coverage.repeatedIdsGlobal,4);',
      'assert.equal(p.coverage.undatedRows,2);',
      'assert.equal(p.coverage.usageGapRows,2);',
      "assert.equal(p.coverage.minEndedAt,'2026-01-01T00:00:02.000Z');",
      "assert.equal(p.coverage.maxEndedAt,'2026-01-01T00:00:04.000Z');",
      'assert.equal((await historySummary(q)).summary.unmeasuredTurns,2);',
      "assert.equal((await historySummary({since:'2025-01-01T00:00:00Z'})).matchedRows,3);",
      "assert.equal((await historyPage({agentId:'missing'})).coverage.minEndedAt,null);",
      'await stopTracker();',
    ].join('\n');
    await restart(home, run);
    await restart(home, run);
    assert.ok((await readFile(data, 'utf8')).startsWith(seed));
    assert.deepEqual(JSON.parse(await readFile(join(dir, 'tracker-state.json'), 'utf8')).pending, []);
  } finally { await cleanup(); }
});

test('restart at byte cuts isolates a torn tail and replays complete pending payloads once', async () => {
  const { home, data, cleanup } = await fixture();
  try {
    const pending = Buffer.from(line(row(2)) + '\n');
    const run = 'await store.appendRecord(' + line(row(2)) + '); await store.appendRecord(' + line(row(3)) + ');';
    await restart(home, 'await store.appendRecord(' + line(row(1)) + ');');
    const original = await readFile(data);
    for (const cut of [0, pending.indexOf('测') + 1, pending.length - 1, pending.length]) {
      await writeFile(data, Buffer.concat([original, pending.subarray(0, cut)]));
      await restart(home, run + run + [
        "const p = await historyPage({agentId:'demo'});",
        'assert.deepEqual(p.rows.map(r=>r.row.output),[3,2,1]);',
        "assert.equal(p.coverage.priorHistory,'new');",
        'assert.equal(p.coverage.invalidLinesGlobal,' + Number(cut > 0 && cut < pending.length - 1) + ');',
      ].join('\n'));
    }
  } finally { await cleanup(); }
});
