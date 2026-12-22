import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { record } from './fixture.mjs';

// Module imports below capture paths. Never use the caller's home.
const home = await mkdtemp(join(import.meta.dirname, '.study-'));
const previous = process.env.PASEO_HOME;
process.env.PASEO_HOME = home;
test.after(async () => {
  if (previous === undefined) delete process.env.PASEO_HOME;
  else process.env.PASEO_HOME = previous;
  await rm(home, { recursive: true, force: true });
});
const { build } = await import('./history.mjs');
const { loadJournal, saveJournal } = await import('../../server/journal.ts');
const { enrichTurn } = await import('../../server/pricing.ts');
const { summaryFromRows } = await import('../../server/read-model.ts');
const store = await import('../../server/store.ts');

test('baseline: exactly 2200 stays, 2201 trims globally to 2000, IDs remain in memory', async () => {
  assert.equal(store.dataFilePath(), join(home, 'plugins', 'token-ledger', 'ledger.jsonl'));
  const first = { ...record(1), agentId: 'quiet' };
  await store.appendRecord(first);
  for (let i = 2; i <= 2200; i++) await store.appendRecord(record(i));
  assert.equal(store.allRecords().length, 2200);
  assert.equal(store.recordsForAgent('quiet', 50).length, 1);
  await store.appendRecord(record(2201));
  assert.equal(store.recordsForAgent('quiet', 50).length, 0);
  assert.equal(store.hasRecord(first.id), true);
  const disk = (await readFile(store.dataFilePath(), 'utf8')).trim().split('\n').map(s => JSON.parse(s));
  assert.deepEqual(disk, store.allRecords());
  assert.deepEqual(disk.map(r => r.output), Array.from({ length: 2000 }, (_, i) => i + 202));
});

const agent = 'legacy';
const sample = i => ({ ...record(i), agentId: agent });
const line = r => JSON.stringify(r);
const file = join(home, 'fixture.jsonl');
async function withIndex(mode, fn) {
  const db = await build(file, mode, 'one');
  try { await fn(db); }
  finally { await db.close(); }
}

for (const mode of ['memory', 'offset']) {
  test(mode + ': preserve physical v1 rows with duplicate IDs, bad neighbours and a valid unterminated tail', async () => {
    const old = sample(1);
    for (const field of ['sessionId', 'cacheWrite', 'tokenScope']) delete old[field];
    const other = { ...sample(2), id: old.id, turnId: old.turnId, endedAt: old.endedAt };
    const session = { ...sample(3), tokenScope: 'session', usageGap: true, endedAt: 'invalid' };
    const large = { ...sample(4), model: '长'.repeat(30000), tokenScope: 'unknown' };
    const prefix = [line(old), '{', '', line(other), '{"v":1}', line(old), line(session), line(large)].join('\r\n');
    await writeFile(file, prefix);
    const collision = { ...sample(5), id: old.id };
    await withIndex(mode, async db => {
      assert.deepEqual(db.stats, { valid: 5, repeatedIds: 2, gaps: 1, invalid: 2, undated: 1,
        minEndedAtMs: Date.parse(old.endedAt), maxEndedAtMs: Date.parse(large.endedAt) });
      assert.deepEqual(db.summary(agent), summaryFromRows(
        [old, other, old, session, large].map((r, i) => enrichTurn(r, i + 1))));
      assert.equal(db.summary(agent).unmeasuredTurns, 2);
      assert.deepEqual(await Promise.all([db.append(other), db.append(collision), db.append(collision)]),
        [false, true, false]);
    });
    const text = await readFile(file, 'utf8');
    assert.ok(text.startsWith(prefix + '\n'));
    assert.deepEqual(JSON.parse(text.slice(prefix.length + 1)), collision);
    await withIndex(mode, async db => {
      const rows = [];
      let cursor;
      do {
        const page = await db.page(agent, 2, cursor);
        rows.push(...page.rows);
        cursor = page.next;
      } while (cursor);
      assert.deepEqual(rows.map(r => [r.seq, r.output]), [[6,5],[5,4],[4,3],[3,1],[2,2],[1,1]]);
      assert.equal(rows.at(-1).tokenScope, 'turn');
      assert.equal(rows.at(-1).cacheWrite, undefined);
      assert.equal(await db.append(old), false);
    });
  });

  test(mode + ': pending replay before append, inside UTF-8, before LF and after LF', async () => {
    const prior = sample(1), pending = sample(2), later = sample(3);
    const bytes = Buffer.from(line(pending) + '\n');
    const split = bytes.indexOf('测') + 1;
    assert.ok(split > 1);
    for (const cut of [0, split, bytes.length - 1, bytes.length]) {
      await saveJournal(new Map(), new Map([[pending.id, pending]]));
      const prefix = Buffer.concat([Buffer.from(line(prior) + '\n'), bytes.subarray(0, cut)]);
      await writeFile(file, prefix);
      await withIndex(mode, async db => {
        assert.equal(db.stats.invalid, Number(cut === split));
        const [r] = (await loadJournal()).pending;
        assert.equal(await db.append(r), cut < bytes.length - 1);
      });
      // Second crash before the journal is cleared. Repeat the same replay.
      await withIndex(mode, async db => {
        const [r] = (await loadJournal()).pending;
        assert.equal(await db.append(r), false);
        await saveJournal(new Map(), new Map());
        assert.equal(await db.append(later), true);
      });
      await withIndex(mode, async db => {
        assert.deepEqual((await db.page(agent)).rows.map(r => r.output), [3, 2, 1]);
        assert.equal(db.stats.invalid, Number(cut === split));
        assert.deepEqual((await loadJournal()).pending, []);
      });
      assert.deepEqual((await readFile(file)).subarray(0, prefix.length), prefix);
    }
  });

  test(mode + ': cursor scope, generation, limit, empty and orphaned torn tail', async () => {
    await writeFile(file, [line(sample(1)), line(sample(2)), '{"unfinished"'].join('\n'));
    await withIndex(mode, async db => {
      assert.deepEqual((await db.page('absent')).rows, []);
      assert.equal(db.summary('absent').input, null);
      const { next } = await db.page(agent, 1);
      await assert.rejects(db.page('wrong', 1, next), /stale/);
      await assert.rejects(db.page(agent, 1, { ...next, generation: 'zero' }), /stale/);
      await assert.rejects(db.page(agent, 1, { ...next, high: next.high + 1 }), /stale/);
      for (const n of [0, 1.5, 201]) await assert.rejects(db.page(agent, n), /limit/);
      await db.append(sample(3));
      assert.deepEqual((await db.page(agent, 1, next)).rows.map(r => r.output), [1]);
    });
    await withIndex(mode, async db => {
      assert.equal(db.stats.invalid, 1);
      assert.deepEqual((await db.page(agent)).rows.map(r => r.output), [3, 2, 1]);
    });
  });
}

test('offset: unexpected EOF is an error, never a successful partial page', async () => {
  await writeFile(file, line(sample(1)));
  await withIndex('offset', async db => {
    await truncate(file, 0);
    await assert.rejects(db.page(agent), /short read/);
  });
});
