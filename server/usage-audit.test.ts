import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { TurnRecord } from '../shared/ledger.ts';

const start = '2026-01-01T01:00:00Z', end = '2026-01-01T01:00:30Z';
const since = '2026-01-01T00:00:00Z', until = '2026-01-02T00:00:00Z';
const lines = (objects: unknown[]) => objects.map(row => JSON.stringify(row)).join('\n') + '\n';
async function previewAudit(args: string[]) {
  const { audit } = await import('../scripts/usage-audit.ts');
  const result = await audit(args);
  assert.ok('proposed' in result);
  return result;
}
function record(id: string): TurnRecord {
  return { v: 1, id, agentId: 'agent-' + id, sessionId: randomUUID(), turnId: 'reused',
    provider: 'codex', model: 'acme', startedAt: start, endedAt: end, status: 'completed',
    durationMs: 30_000, quality: 'partial', source: 'summed_observations', input: 100, cached: 40, output: 10,
    costUsd: null, sessionCostUsd: null, modelCalls: 1, requests: [{ input: 100, cached: 40, output: 10 }] };
}
const counts = (n = 1) => ({ input_tokens: 100 * n, cached_input_tokens: 40 * n,
  output_tokens: 10 * n, cache_write_input_tokens: 20 * n, total_tokens: 110 * n });
const message = (type: string, time: string, payload = {}) =>
  ({ type: 'event_msg', timestamp: time, payload: { type, turn_id: 'native', ...payload } });
function codexLog(row: TurnRecord, cancel = false) {
  const observed = message('token_count', start, { info: { last_token_usage: counts(), total_token_usage: counts() } });
  return [{ type: 'session_meta', payload: { id: row.sessionId, model_provider: 'openai' } },
    message('task_started', start), { type: 'turn_context', payload: { turn_id: 'native', model: row.model } },
    observed, observed, ...(cancel ? [message('token_count', '2026-01-01T01:00:30.040Z',
      { info: { last_token_usage: counts(), total_token_usage: counts(2) } })] : []),
    message(cancel ? 'turn_aborted' : 'task_complete', '2026-01-01T01:00:30.050Z')];
}
function ompLog(row: TurnRecord) {
  return [{ type: 'session', id: row.sessionId },
    { type: 'message', id: 'prompt', parentId: null, timestamp: start, message: { role: 'user' } },
    { type: 'message', id: 'answer', parentId: 'prompt', timestamp: end, message: {
      role: 'assistant', model: 'acme', provider: 'openrouter', stopReason: 'stop',
      usage: { input: 100, cacheRead: 40, cacheWrite: 0, output: 10, cost: { total: 0.31 } },
    } }];
}
async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'tl-audit-'));
  const dir = join(home, 'plugins/token-ledger'), logs = join(home, 'logs');
  await mkdir(dir, { recursive: true });
  await mkdir(logs);
  const cache = record('cache'), cancel = { ...record('cancel'), status: 'canceled' as const };
  const omp: TurnRecord = { ...record('omp'), provider: 'omp', model: 'openrouter/acme',
    tokenScope: 'session', requests: undefined, modelCalls: null, sessionCostUsd: 0.31 };
  const source = join(dir, 'ledger.jsonl');
  const history = join(dir, 'history-v1');
  const log = (r: TurnRecord) => join(logs, 'demo-' + r.sessionId + '.jsonl');
  await writeFile(source, lines([cache, cancel, omp]));
  await writeFile(log(cache), lines(codexLog(cache)));
  await writeFile(log(cancel), lines(codexLog(cancel, true)));
  await writeFile(log(omp), lines(ompLog(omp)));
  await writeFile(join(dir, 'openrouter-pricing.json'), JSON.stringify({ fetchedAt: new Date().toISOString(),
    prices: [{ id: 'openai/acme', prompt: 2, completion: 5, cacheRead: 1, cacheWrite: 3 }] }));
  const common = ['--data', dir, '--since', since, '--until', until, '--codex', logs, '--omp', logs];
  const run = async (code: string) => (await promisify(execFile)(process.execPath,
    ['--input-type=module', '-e', code], { env: { ...process.env, PASEO_HOME: home } })).stdout;
  return { home, logs, dir, cache, cancel, omp, source, history, log, common, run };
}

test('offline audit, activation, frozen reads, restart, repricing and rollback leave the raw ledger alone', async () => {
  const f = await fixture();
  try {
    const { audit } = await import('../scripts/usage-audit.ts');
    const preview = await previewAudit(f.common);
    assert.equal(preview.proposed, 3);
    assert.equal(preview.preview, null);
    assert.equal(preview.referencePairs, 1);
    assert.ok(!JSON.stringify(preview).includes(f.cache.sessionId!));
    assert.deepEqual((await previewAudit([...f.common, '--show-references'])).referenceModels,
      [{ provider: 'codex', model: 'acme', openRouterId: 'openai/acme' }]);
    await assert.rejects(audit([...f.common, '--apply', '0'.repeat(64)]));
    assert.ok(!(await readdir(f.dir)).includes('history-v1'));
    const prefix = `
      import assert from 'node:assert/strict';
      import { historyPage, historySummary } from './server/history.ts';
      import { liveRows, readModel } from './server/read-model.ts';
      import { historyIndex, lastRecordForAgent } from './server/store.ts';
      import { ensurePricing } from './server/pricing.ts';
      const q = {agentId:'agent-cancel'};
      await ensurePricing();
    `;
    const original = (await f.run(prefix + `
      const p=await historyPage(q);
      assert.equal(p.rows[0].row.input,60);
      console.log(p.snapshot);
    `)).trim();
    const initial = await readFile(f.source);
    const report = await previewAudit(f.common);
    const batch = report.preview!;
    assert.ok(batch);
    assert.equal((await previewAudit([...f.common, '--only', 'cancel'])).proposed, 1);
    await assert.rejects(audit([...f.common, '--apply', '0'.repeat(64)]));
    const apply = [...f.common, '--apply', batch];
    assert.equal((await audit(apply)).rows, 3);
    assert.equal((await audit(apply)).unchanged, true);
    assert.equal((await previewAudit(f.common)).proposed, 0);
    const corrected = (await f.run(prefix + `
      await assert.rejects(historySummary({...q,snapshot:${JSON.stringify(original)}}),/stale_cursor/);
      const first=await historyPage(q);
      const row=first.rows[0].row;
      assert.equal(row.source,'reviewed_cancel');
      assert.equal(row.input,80);
      assert.equal(row.cacheWrite,40);
      assert.equal(row.modelCalls,2);
      assert.equal(lastRecordForAgent(q.agentId).input,100);
      assert.deepEqual((await liveRows(q.agentId,10))[0],row);
      assert.equal((await historySummary(q)).maxTurnTokens,220);
      assert.equal((await historySummary({})).matchedRows,3);
      const omp=(await historyPage({agentId:'agent-omp'})).rows[0].row;
      assert.equal(omp.costUsd,0.31);
      assert.equal(omp.tokenScope,'turn');
      assert.equal(omp.cacheWrite,0);
      assert.equal((await historySummary({})).summary.unmeasuredTurns,0);
      assert.equal(readModel().groups.get('agent-cache').summary.cacheWrite,20);
      const {setProviderBases}=await import('./shared/semantics.ts');
      setProviderBases({'acme-web':'claude'});
      assert.equal((await historySummary(q)).maxTurnTokens,220);
      assert.equal(historyIndex().correctionError,false);
      console.log(first.snapshot);
    `)).trim();
    const rollback = ['--data', f.dir, '--rollback', batch];
    await audit(rollback);
    await audit(rollback);
    await f.run(prefix + `
      await assert.rejects(historySummary({...q,snapshot:${JSON.stringify(corrected)}}),/stale_cursor/);
      assert.equal((await historySummary(q)).maxTurnTokens,110);
      assert.equal((await historySummary({})).summary.unmeasuredTurns,1);
    `);
    assert.deepEqual(await readFile(f.source), initial);
    assert.deepEqual(await readFile(join(f.history,'turns.jsonl')), initial);
    await audit(apply);
    const path = join(f.history,'corrections',batch+'.json');
    const { fingerprint } = await import('./corrections.ts');
    const saved = JSON.parse(await readFile(path, 'utf8'));
    const duplicate = { ...saved, changes: saved.changes.slice(0, 1) };
    const conflict = join(f.history, 'corrections', fingerprint(duplicate) + '.json');
    await writeFile(conflict, JSON.stringify(duplicate));
    await f.run(prefix + `
      assert.equal((await historySummary(q)).maxTurnTokens,110);
      assert.equal(historyIndex().correctionError,true);
    `);
    await assert.rejects(audit(f.common), /Overlapping/);
    await rename(conflict, conflict + '.disabled');
    // An edited target must invalidate even a well-formed, otherwise valid batch.
    const ledger = join(f.history, 'turns.jsonl');
    await writeFile(ledger, initial.toString().replace('reused', 'edited'));
    await f.run(prefix + `
      assert.equal((await historySummary(q)).maxTurnTokens,110);
      assert.equal(historyIndex().correctionError,true);
    `);
    await assert.rejects(audit(f.common), /Stale batch/);
    await writeFile(ledger, initial);
    await writeFile(path, '{}');
    await f.run(prefix + `
      assert.equal((await historySummary(q)).maxTurnTokens,110);
      assert.equal(historyIndex().correctionError,true);
    `);
    await audit(rollback);
  } finally { await rm(f.home, {recursive:true,force:true}); }
});

test('a multi-step OMP correction uses per-step costs, an existing baseline and a single user boundary', async () => {
  const f = await fixture();
  try {
    const { omp } = await import('../scripts/usage-audit/omp.ts');
    const { fingerprint, project } = await import('./corrections.ts');
    const log = ompLog(f.omp);
    const extra = { ...log[2], id: 'step', parentId: 'prompt',
      message: { ...log[2].message, stopReason: 'toolUse' } };
    const second = { ...log[2], id: 'finish', parentId: 'step' };
    const nextPrompt = { ...log[1], id: 'next', parentId: 'answer', timestamp: '2026-01-01T01:01:00Z' };
    await writeFile(f.log(f.omp), lines([...log, nextPrompt, { ...extra, parentId: 'next', timestamp: nextPrompt.timestamp },
      { ...second, timestamp: nextPrompt.timestamp }]));
    const record = { ...f.omp, startedAt: nextPrompt.timestamp, endedAt: '2026-01-01T01:01:30Z',
      sessionCostUsd: 0.93, input: 300, cached: 120, output: 30 };
    const target = { record, key: fingerprint(record), offset: 0 };
    const compare = (previous?: TurnRecord) => omp(f.log(f.omp), record.sessionId!, [{ ...target, previous }]);
    assert.equal((await compare())[0].reason, 'missingBaseline');
    const result = (await compare(f.omp))[0];
    assert.ok(result.change);
    const view = project(record, result.change);
    assert.equal(view.requests?.length, 2);
    assert.equal(view.input, 200);
    assert.equal(view.costUsd, 0.62);
    assert.equal(view.sessionCostUsd, 0.93);
    assert.equal(view.cacheWrite, 0);
  } finally { await rm(f.home, { recursive: true, force: true }); }
});

test('unsafe native evidence is not attributed', async () => {
  const f = await fixture();
  try {
    const auditOnly = (record: TurnRecord) => previewAudit([...f.common,'--agent',record.agentId]);
    const codex = codexLog(f.cancel,true);
    for (const logs of [
      [{type:'session_meta',payload:{id:f.cancel.sessionId,forked_from_id:'fork'}}, ...codex.slice(1)],
      [...codex.slice(0,-1),message('turn_aborted',end,{turn_id:'mismatch'})],
      [...codex.slice(0,-2),message('token_count',end,{info:{last_token_usage:counts(),total_token_usage:counts(3)}}),codex.at(-1)],
      [...codex.slice(0,2),{type:'turn_context',payload:{turn_id:'native',model:'other'}},...codex.slice(3)],
    ]) {
      await writeFile(f.log(f.cancel),lines(logs));
      assert.equal((await auditOnly(f.cancel)).proposed,0);
    }
    const omp=ompLog(f.omp);
    for (const logs of [
      [...omp.slice(0,2),{...omp[2],parentId:'missing'}],
      [...omp.slice(0,2),{...omp[2],message:{role:'assistant'}}],
      [omp[0],omp[1],{...omp[1],id:'extra',parentId:'prompt'},{...omp[2],parentId:'extra'}],
      [omp[0],omp[1],{...omp[2],type:'model_usage'}],
    ]) {
      await writeFile(f.log(f.omp),lines(logs));
      assert.equal((await auditOnly(f.omp)).proposed,0);
    }
    await rename(f.log(f.cache),join(f.logs,'missing.jsonl'));
    assert.equal((await auditOnly(f.cache)).proposed,0);
  } finally { await rm(f.home, {recursive:true,force:true}); }
});

test('a cancellation tail that also appears on a retry outside the audit range is withheld', async () => {
  const f = await fixture();
  try {
    const retry = { ...f.cancel, id: 'retry', startedAt: end, endedAt: until, status: 'completed' };
    await writeFile(f.source, lines([f.cancel, retry]));
    const args = [...f.common, '--only', 'cancel'];
    const result = await previewAudit(args);
    assert.equal(result.checked, 1);
    assert.equal(result.proposed, 0);
    assert.equal(result.reasons.possibleReplay, 1);
    // Changing the later row must allow a genuinely different final request.
    const different = { ...retry, input: 120, requests: [{ input: 120, cached: 40, output: 10 }] };
    await writeFile(f.source, lines([f.cancel, different]));
    assert.equal((await previewAudit(args)).proposed, 1);
  } finally { await rm(f.home, { recursive: true, force: true }); }
});
