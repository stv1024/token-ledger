import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFile, copyFile, mkdtemp, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { count, record } from './fixture.mjs';

const dir = await mkdtemp(join(import.meta.dirname, '.study-'));
try {
  const seed = join(dir, 'seed');
  for (let i = 1; i <= count; i += 1000) {
    const lines = Array.from({ length: 1000 }, (_, j) => JSON.stringify(record(i + j)));
    await appendFile(seed, lines.join('\n') + '\n');
  }
  const results = { node: process.version, platform: process.platform, bytes: (await stat(seed)).size, runs: [] };
  for (let round = 1; round <= 3; round++) {
    for (const mode of round % 2 ? ['memory', 'offset'] : ['offset', 'memory']) {
      await copyFile(seed, join(dir, 'sample'));
      const result = { round, mode };
      for (const phase of ['load', 'restart']) {
        const run = spawnSync(process.execPath, ['--expose-gc', join(import.meta.dirname, 'worker.mjs'), mode, phase], {
          cwd: dir, env: { ...process.env, PASEO_HOME: dir }, encoding: 'utf8',
        });
        assert.equal(run.status, 0, run.stderr || run.error?.message);
        const { stats, ...metrics } = JSON.parse(run.stdout);
        const key = phase + 'Stats';
        results[key] ??= stats;
        assert.deepEqual(stats, results[key]);
        result[phase] = metrics;
      }
      results.runs.push(result);
    }
  }
  console.log(JSON.stringify(results, null, 2));
} finally {
  await rm(dir, { recursive: true, force: true });
}
