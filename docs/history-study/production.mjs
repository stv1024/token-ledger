import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { count, record } from './fixture.mjs';

// The parent creates both the home and the child process environment.
const home = await mkdtemp(join(tmpdir(), 'tl-production-'));
try {
  const dir = join(home, 'plugins', 'token-ledger');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'openrouter-pricing.json'), JSON.stringify({ fetchedAt: new Date().toISOString(), prices: [] }));
  for (let i = 1; i <= count; i += 1000) {
    const lines = Array.from({ length: 1000 }, (_, j) => JSON.stringify(record(i + j)));
    await appendFile(join(dir, 'ledger.jsonl'), lines.join('\n') + '\n');
  }
  for (const phase of ['migration', 'restart']) {
    const proc = spawnSync(process.execPath, ['--expose-gc', '--input-type=module', '-e',
      '(' + worker.toString() + ')(' + JSON.stringify(phase) + ').catch(e=>{console.error(e);process.exitCode=1})',
    ], { env: { ...process.env, PASEO_HOME: home }, cwd: import.meta.dirname, encoding: 'utf8' });
    assert.equal(proc.status, 0, proc.stderr || proc.error?.message);
    console.log(proc.stdout.trim());
  }
} finally { await rm(home, { recursive: true, force: true }); }

async function worker(phase) {
  const { default: assert } = await import('node:assert/strict');
  const { writeFile, readFile } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { count, extra, record, target, turns } = await import('./fixture.mjs');
  const { ownedSnapshot } = await import('../../shared/subscription-test-helpers.ts');
  const { ledgerHistoryPage, ledgerSync, ledgerOverview } = await import('../../shared/ledger.ts');
  const { historyPage, historySummary } = await import('../../server/history.ts');
  const { appendRecord } = await import('../../server/store.ts');
  const { ensureTracker, handleSync, handleOverview, stopTracker, serveSync, serveOverview } = await import('../../server/tracker.ts');
  const { notifyLedgerFeed } = await import('../../server/feed.ts');
  const { setProviderBases } = await import('../../shared/semantics.ts');
  const list = async () => ownedSnapshot({ entries: [], pageInfo: { nextCursor: null } }).page;
  const context = { paseo: { agents: { list }, workspaces: { list } } };
  const q = { agentId: target };
  const today = { since: '2026-01-18T16:00:00.000Z' };
  const snapshotFile = join(process.env.PASEO_HOME, 'snapshot');
  const now = () => performance.now();
  const ms = n => +n.toFixed(3);
  const stats = { phase };
  async function sample(fn) {
    const times = [];
    for (let i = 0; i < 105; i++) {
      const start = now();
      await fn();
      if (i >= 5) times.push(now() - start);
    }
    times.sort((a, b) => a - b);
    return { p50: ms(times[49]), p95: ms(times[94]) };
  }
  global.gc();
  const baseline = process.memoryUsage();
  let start = now();
  const tracking = ensureTracker(context.paseo);
  const loading = await handleSync(q, context);
  stats.initialLiveMs = ms(now() - start);
  stats.initialStatus = loading.history.status;
  await tracking;
  stats.buildMs = ms(now() - start);
  const first = ledgerHistoryPage.output.parse(await historyPage(q));
  stats.firstPageFromStartMs = ms(now() - start);
  global.gc();
  const mem = process.memoryUsage();
  for (const k of ['heapUsed', 'rss']) stats[k + 'MiB'] = ms((mem[k] - baseline[k]) / 2 ** 20);
  const total = await historySummary({});
  assert.equal(total.matchedRows, count + (phase === 'restart' ? extra : 0));
  assert.equal(total.coverage.minEndedAt, '2025-12-31T20:06:00.000Z');
  assert.equal(total.coverage.maxEndedAt, phase === 'restart' ? '2026-01-24T03:44:00.000Z' : '2026-01-24T03:33:00.000Z');
  if (phase === 'migration') await writeFile(snapshotFile, JSON.stringify(first));
  const saved = JSON.parse(await readFile(snapshotFile, 'utf8'));
  const page = () => historyPage({ ...q, cursor: saved.nextCursor });
  stats.first50Ms = await sample(async () => ledgerHistoryPage.output.parse(await historyPage(q)));
  const live = await handleSync(q, context);
  const unchanged = () => handleSync({ ...q, knownRecordsRevision: live.recordsRevision }, context);
  stats.syncUnchangedMs = await sample(async () => assert.equal(ledgerSync.output.parse(await unchanged()).records.length, 0));
  start = now();
  const overview = await handleOverview(today, context);
  stats.firstRangeMs = ms(now() - start);
  stats.rangeMs = await sample(async () => ledgerOverview.output.parse(await handleOverview(today, context)));
  const abort = new AbortController();
  let syncEvents = 0, overviewEvents = 0;
  const timing = { debounceMs: 1, safetyMs: 1000 };
  const serving = [
    serveSync(q, { ...context, signal: abort.signal, push: async event => {
      ledgerSync.output.parse(event);
      syncEvents++;
    } }, timing),
    serveOverview(today, { ...context, signal: abort.signal, push: async event => {
      ledgerOverview.output.parse(event);
      overviewEvents++;
    } }, timing),
  ];
  const second = page();
  if (phase === 'migration') {
    start = now();
    await Promise.all(Array.from({ length: extra }, (_, i) => appendRecord(record(count + i + 1)).then(notifyLedgerFeed)));
    stats.append32WithFeedsMs = ms(now() - start);
  }
  let part = await second;
  const walk = [...saved.rows];
  for (;;) {
    assert.equal(part.snapshot, saved.snapshot);
    walk.push(...part.rows);
    if (!part.nextCursor) break;
    part = await historyPage({ ...q, cursor: part.nextCursor });
  }
  assert.deepEqual(walk.map(r => r.row.output), Array.from({ length: turns }, (_, i) => (turns - i) * 400));
  assert.equal((await historySummary({ ...q, snapshot: saved.snapshot })).matchedRows, turns);
  assert.equal((await historySummary(q)).matchedRows, turns + extra);
  const updated = await handleOverview(today, context);
  assert.equal(updated.totals.turns, overview.totals.turns + (phase === 'migration' ? extra : 0));
  assert.deepEqual((await historySummary(today)).summary, updated.totals);
  abort.abort();
  await Promise.all(serving);
  assert.ok(syncEvents && overviewEvents);
  Object.assign(stats, { syncEvents, overviewEvents });
  setProviderBases({ 'acme-web': 'codex' });
  start = now();
  const reprice = historySummary({});
  const during = await handleSync(q, context);
  stats.repriceLiveMs = ms(now() - start);
  stats.repriceLiveStatus = during.history.status;
  assert.equal((await reprice).matchedRows, count + extra);
  stats.repriceMs = ms(now() - start);
  await stopTracker();
  console.log(JSON.stringify(stats));
}
