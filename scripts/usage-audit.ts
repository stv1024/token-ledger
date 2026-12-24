// Operator-only tool. No RPC accepts paths or opens native session logs.
import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { BatchSchema, fingerprint, loadCorrections, type Correction } from '../server/corrections.ts';
import { scan } from '../server/history-file.ts';
import { PriceFileSchema } from '../server/pricing.ts';
import type { TurnRecord } from '../shared/ledger.ts';
import { canonicalModel } from '../shared/pricing.ts';
import { providerSemantics, tokenScope } from '../shared/semantics.ts';
import { codex } from './usage-audit/codex.ts';
import { omp } from './usage-audit/omp.ts';
import { locate, type Target } from './usage-audit/logs.ts';

const text = { type: 'string' } as const;
const many = { ...text, multiple: true } as const;
const options = {
  data: text, since: text, until: text, codex: many, omp: many, agent: text, only: text,
  apply: text, rollback: text, 'show-references': { type: 'boolean' },
} as const;
const id = z.string().regex(/^[a-f0-9]{64}$/);
const read = async (path: string) => JSON.parse(await readFile(path, 'utf8'));
async function exists(path: string) {
  try { await lstat(path); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}

async function references(data: string, candidates: Map<string, { provider: string; model: string; openRouterId: string }>) {
  const catalog = join(data, 'openrouter-pricing.json');
  if (!await exists(catalog)) return [];
  const prices = z.array(z.object({ id: z.string() })).parse((await read(catalog)).prices);
  const config = join(data, 'pricing.json');
  const current = await exists(config) ? PriceFileSchema.parse(await read(config)) : null;
  return [...candidates.values()].filter(({ provider, model, openRouterId }) => {
    const exact = (s: string) => canonicalModel(s) === canonicalModel(model);
    return !current?.referenceModels?.some(r => r.provider === provider && r.model === model) &&
      !current?.prices.some(p => [p.model, ...(p.aliases ?? [])].some(exact) &&
        (!p.providers?.length || p.providers.some(s => provider.toLowerCase().includes(s.toLowerCase())))) &&
      !prices.some(p => exact(p.id)) && prices.filter(p => p.id === openRouterId).length === 1;
  });
}

export async function audit(args: string[]) {
  const { values: v } = parseArgs({ args, options, strict: true });
  if (!v.data) throw new Error('Specify --data');
  const data = resolve(v.data);
  const history = join(data, 'history-v1');
  const dir = join(history, 'corrections');
  const modern = await exists(history);
  if (await exists(dir) && !(await lstat(dir)).isDirectory()) throw new Error('Unsafe directory');
  if (v.rollback != null) {
    const batch = id.parse(v.rollback);
    if (!modern || v.apply != null || Object.keys(v).length !== 2) throw new Error('Invalid rollback');
    const file = join(dir, batch + '.json');
    if (!await exists(file)) {
      if (await exists(file + '.disabled')) return { disabled: batch };
      throw new Error('Unknown batch');
    }
    if (!(await lstat(file)).isFile()) throw new Error('Invalid file');
    await rename(file, file + '.disabled');
    return { disabled: batch };
  }
  if (v.apply != null && !modern) throw new Error('Legacy is read-only');
  const since = Date.parse(z.iso.datetime().parse(v.since));
  const until = Date.parse(z.iso.datetime().parse(v.until));
  if (!(since < until) || !((v.codex?.length ?? 0) + (v.omp?.length ?? 0))) throw new Error('Invalid scope');
  if (v.only != null) z.enum(['cache', 'cancel', 'omp']).parse(v.only);
  const generation = modern ? z.uuid().parse((await read(join(history, 'manifest.json'))).generation) : null;
  const ledger = modern ? join(history, 'turns.jsonl') : join(data, 'ledger.jsonl');
  const before = await stat(ledger, { bigint: true });
  const groups = new Map<string, Target[]>();
  const prior = new Map<string, TurnRecord>();
  const awaitingRetry = new Map<string, Target>();
  const owners = new Map<string, string>();
  const ambiguous = new Set<string>();
  const reasons: Record<string, number> = {};
  const count = (reason: string, n = 1) => { reasons[reason] = (reasons[reason] ?? 0) + n; };
  const active = generation ? await loadCorrections(dir, generation) : null;
  const offsets = new Map<number, string>();
  let checked = 0;
  await scan(ledger, 0, Number(before.size), (record, offset) => {
    if (!record) { count('invalidLine'); return; }
    if (active?.changes.has(offset)) offsets.set(offset, fingerprint(record));
    const session = record.sessionId;
    const owner = record.agentId;
    // Check the next settled turn even when it falls outside the selected
    // dates or lost its session metadata during a retry.
    const canceled = awaitingRetry.get(owner);
    if (canceled) {
      canceled.next = record;
      awaitingRetry.delete(owner);
    }
    if (session) {
      if (owners.has(session) && owners.get(session) !== owner) ambiguous.add(session);
      owners.set(session, owner);
    }
    const previous = session ? prior.get(session) : undefined;
    if (session) prior.set(session, record);
    const end = Date.parse(record.endedAt);
    if (!(end >= since && end < until) || (v.agent != null && owner !== v.agent)) return;
    const mode = providerSemantics(record.harness ?? record.provider).tokens;
    if (!(mode === 'request' && v.codex || mode === 'session' && v.omp)) return;
    checked++;
    if (!session) { count('missingSession'); return; }
    if (tokenScope(record) !== (mode === 'session' ? 'session' : 'turn')) { count('unknownScope'); return; }
    const targets = groups.get(session) ?? [];
    const target = { record, offset, key: fingerprint(record), previous };
    targets.push(target);
    if (mode === 'request' && record.status === 'canceled') awaitingRetry.set(owner, target);
    groups.set(session, targets);
  });
  for (const [offset, change] of active?.changes ?? []) {
    if (offsets.get(offset) !== change.key) throw new Error('Stale batch');
  }
  const sessions = new Set(groups.keys());
  const paths = {
    request: await locate((v.codex ?? []).map(p => resolve(p)), sessions),
    session: await locate((v.omp ?? []).map(p => resolve(p)), sessions),
  };
  const candidates = new Map<string, { provider: string; model: string; openRouterId: string }>();
  const changes: Correction[] = [];
  for (const [session, targets] of groups) {
    const mode = (r: TurnRecord) => providerSemantics(r.harness ?? r.provider).tokens;
    const type = mode(targets[0].record);
    if ((type !== 'request' && type !== 'session') || ambiguous.has(session) || targets.some(r => mode(r.record) !== type)) {
      count('ambiguousSession', targets.length); continue;
    }
    const files = paths[type].get(session);
    if (files?.size !== 1) { count(files ? 'duplicateLog' : 'missingLog', targets.length); continue; }
    let results;
    try { results = await (type === 'request' ? codex : omp)([...files][0], session, targets); }
    catch { count('unverifiedLog', targets.length); continue; }
    results.forEach(({ change, reason, reference }, index) => {
      const { record, offset } = targets[index];
      if (reference && record.provider && record.model && record.costUsd == null) {
        const pair = { provider: record.provider, model: record.model, openRouterId: reference };
        candidates.set(JSON.stringify(pair), pair);
      }
      if (active?.changes.has(offset)) { count('alreadyReviewed'); return; }
      count(reason);
      if (change && (!v.only || v.only === change.kind)) changes.push(change);
    });
  }
  changes.sort((a, b) => a.offset - b.offset);
  const proposals = await references(data, candidates);
  const batch = generation && changes.length ? BatchSchema.parse({ v: 1, generation, changes }) : null;
  const preview = batch && fingerprint(batch);
  if (v.apply != null) {
    const requested = id.parse(v.apply);
    if (await exists(join(dir, requested + '.json'))) return { enabled: requested, unchanged: true };
    if (!batch || requested !== preview) throw new Error('Preview changed');
    await mkdir(dir, { recursive: true });
    const lockPath = join(dir, '.writer');
    const lock = await open(lockPath, 'wx', 0o600);
    const temp = join(dir, randomUUID() + '.tmp');
    try {
      const now = await stat(ledger, { bigint: true });
      if (now.ino !== before.ino || now.size !== before.size || now.mtimeNs !== before.mtimeNs ||
          (await read(join(history, 'manifest.json'))).generation !== generation ||
          (await loadCorrections(dir, batch.generation)).revision !== active?.revision) throw new Error('History changed');
      const handle = await open(temp, 'wx', 0o600);
      try { await handle.writeFile(JSON.stringify(batch)); await handle.sync(); }
      finally { await handle.close(); }
      await link(temp, join(dir, requested + '.json'));
    } finally {
      await lock.close();
      await unlink(lockPath);
      await unlink(temp).catch(() => undefined);
    }
    return { enabled: requested, rows: changes.length };
  }
  return { format: modern ? 'history-v1' : 'legacy-read-only', checked, reasons, proposed: changes.length,
    preview, referencePairs: proposals.length, ...(v['show-references'] ? { referenceModels: proposals } : {}) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  audit(process.argv.slice(2)).then(report => console.log(JSON.stringify(report, null, 2))).catch(() => {
    console.error('Audit failed. Check paths, UTC bounds, log integrity and the preview ID. See docs/usage-audit.md.');
    process.exitCode = 1;
  });
}
