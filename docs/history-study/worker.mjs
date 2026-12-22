import assert from 'node:assert/strict';
import { basename, dirname } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { count, turns, extra, record, target } from './fixture.mjs';

assert.equal(dirname(process.cwd()), import.meta.dirname);
assert.match(basename(process.cwd()), /^\.study-/);
assert.equal(process.env.PASEO_HOME, process.cwd());
const { build } = await import('./history.mjs');
const { enrichTurn } = await import('../../server/pricing.ts');
const { summaryFromRows } = await import('../../server/read-model.ts');
const [mode, phase] = process.argv.slice(2);
const ms = start => +(performance.now() - start).toFixed(3);
const mib = n => +(n / 2 ** 20).toFixed(2);

global.gc();
const base = process.memoryUsage();
const start = performance.now();
const db = await build('sample', mode, 'fixture-v1');
const buildMs = ms(start);
global.gc();
const mem = process.memoryUsage();
const report = {
  buildMs, heapDeltaMiB: mib(mem.heapUsed - base.heapUsed), rssDeltaMiB: mib(mem.rss - base.rss),
  stats: { ...db.stats },
};

async function walk(cursor) {
  const output = [];
  do {
    const page = await db.page(target, 50, cursor);
    output.push(...page.rows.map(row => row.output));
    cursor = page.next;
  } while (cursor);
  return output;
}

async function latency(action) {
  const samples = [];
  for (let i = 0; i < 105; i++) {
    const start = performance.now();
    await action();
    if (i >= 5) samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  return [samples[49], samples[94]].map(n => +n.toFixed(4));
}

const expected = Array.from({ length: turns }, (_, i) => (turns - i) * 400);
const added = Array.from({ length: extra }, (_, i) => count + extra - i);
try {
  if (phase === 'load') {
    const times = Array.from({ length: count }, (_, i) => Date.parse(record(i + 1).endedAt));
    assert.deepEqual(db.stats, { valid: count, invalid: 0, repeatedIds: 0, undated: 0, gaps: 0,
      minEndedAtMs: times.reduce((a,b) => Math.min(a,b)), maxEndedAtMs: times.reduce((a,b) => Math.max(a,b)) });
    const first = await db.page(target);
    const fourth = await db.page(target, 150, first.next);
    assert.ok(fourth.next);
    report.headMs = await latency(() => db.page(target));
    report.lastMs = await latency(() => db.page(target, 50, fourth.next));
    report.summaryMs = await latency(() => db.summary(target));
    assert.deepEqual(db.summary(target), summaryFromRows(
      expected.toReversed().map((n, i) => enrichTurn(record(n), i + 1))));
    await writeFile('cursor', JSON.stringify(first.next));

    // Race the second page and 32 queued appends, then finish under the original fence.
    const second = db.page(target, 50, first.next);
    const t = performance.now();
    const results = await Promise.all(added.toReversed().map(n => db.append(record(n))));
    report.appendBatchMs = ms(t);
    assert.ok(results.every(Boolean));
    const page = await second;
    const seen = [...first.rows, ...page.rows].map(r => r.output).concat(await walk(page.next));
    assert.deepEqual(seen, expected);
    report.frozenCount = seen.length;
    assert.equal(db.summary(target).turns, turns + extra);
    const fresh = await walk();
    assert.deepEqual(fresh, [...added, ...expected]);
    report.freshCount = fresh.length;
  } else {
    assert.equal(db.stats.valid, count + extra);
    const saved = JSON.parse(await readFile('cursor', 'utf8'));
    const continued = await walk(saved);
    assert.deepEqual(continued, expected.slice(50));
    report.continuedCount = continued.length;
    assert.deepEqual(await walk(), [...added, ...expected]);

    // Independent oracle: check every indexed position and the complete row payload.
    const groups = new Map();
    for (let i = 1; i <= count + extra; i++) {
      const key = record(i).agentId;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(i);
    }
    let checked = 0;
    for (const [key, numbers] of groups) {
      assert.deepEqual(db.summary(key), summaryFromRows(numbers.map((n, i) => enrichTurn(record(n), i + 1))));
      let cursor;
      do {
        const page = await db.page(key, 200, cursor);
        for (const row of page.rows) {
          const seq = numbers.length;
          assert.deepEqual(row, enrichTurn(record(numbers.pop()), seq));
          checked++;
        }
        cursor = page.next;
      } while (cursor);
      assert.equal(numbers.length, 0);
    }
    assert.equal(checked, count + extra);
    report.checked = checked;
  }
  console.log(JSON.stringify(report));
} finally {
  await db.close();
}
