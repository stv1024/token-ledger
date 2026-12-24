import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { TurnRecord } from '../shared/ledger.ts';
import { providerSemantics, tokenScope } from '../shared/semantics.ts';

const count = z.number().int().nonnegative();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const tokens = z.object({ input: count, cached: count, cacheWrite: count, output: count }).strict();
const target = z.object({ offset: count, key: digest });
const correction = z.union([
  target.extend({ kind: z.literal('cache'), writes: z.array(count) }).strict(),
  target.extend({ kind: z.literal('cancel'), writes: z.array(count), tail: tokens }).strict(),
  target.extend({ kind: z.literal('omp'), steps: z.array(tokens).min(1), cost: z.number().nonnegative() }).strict(),
]);
export const BatchSchema = z.object({
  v: z.literal(1), generation: z.uuid(), changes: z.array(correction).min(1),
}).strict();
export type Correction = z.infer<typeof correction>;
export const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const fields = ['input', 'cached', 'cacheWrite', 'output'] as const;
export type Counts = z.infer<typeof tokens>;

export function sumCounts(rows: Counts[]): Counts {
  const total = { input: 0, cached: 0, cacheWrite: 0, output: 0 };
  for (const row of rows) for (const key of fields) total[key] += row[key];
  return tokens.parse(total);
}

/** Produce a view only. Keys, provider/session identity and journal baselines stay raw. */
export function project(record: TurnRecord, change: Correction): TurnRecord {
  const invalid = () => { throw new Error('Correction does not match its original row'); };
  if (!record.sessionId || record.usageGap || record.status === 'unknown' || fingerprint(record) !== change.key) return invalid();
  const scope = tokenScope(record);
  const semantics = providerSemantics(record.harness ?? record.provider).tokens;
  if (change.kind === 'omp') {
    const usage = sumCounts(change.steps);
    if (semantics !== 'session' || scope !== 'session' || record.status !== 'completed' ||
        record.sessionCostUsd == null || change.cost > record.sessionCostUsd + 1e-6 ||
        fields.some(k => record[k] != null && usage[k] > record[k]!)) return invalid();
    // Preserve step boundaries for tiered pricing. The raw snapshot still
    // owns the session baseline, including its cumulative reported cost.
    return { ...record, ...usage, tokenScope: 'turn', costUsd: change.cost,
      requests: change.steps, modelCalls: change.steps.length, source: 'reviewed_omp', quality: 'exact' };
  }
  if (scope !== 'turn' || semantics !== 'request' || record.status === 'failed' ||
      (change.kind === 'cancel' && record.status !== 'canceled')) return invalid();
  const original = record.requests ?? [];
  if (original.length !== change.writes.length) return invalid();
  const requests = original.map((row, i) => {
    if (row.cacheWrite != null && row.cacheWrite !== change.writes[i]) return invalid();
    return tokens.parse({ ...row, cacheWrite: change.writes[i] });
  });
  if (requests.length) {
    const prior = sumCounts(requests);
    if (fields.some(k => (k !== 'cacheWrite' || record[k] != null) && record[k] !== prior[k])) return invalid();
  } else if (fields.some(k => record[k] != null)) return invalid();
  if (change.kind === 'cancel') requests.push(change.tail);
  if (!requests.length || requests.some(r => r.cached + r.cacheWrite > r.input)) return invalid();
  return { ...record, ...sumCounts(requests), requests, modelCalls: requests.length,
    source: change.kind === 'cancel' ? 'reviewed_cancel' : 'reviewed_cache', quality: 'partial' };
}

/** Immutable until the next plugin load. No provider files or client paths are read here. */
export async function loadCorrections(directory: string, generation: string) {
  const changes = new Map<number, Correction>();
  let names: string[];
  try { names = await readdir(directory); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    names = [];
  }
  const files = names.filter(name => /^[a-f0-9]{64}\.json$/.test(name)).sort();
  for (const name of files) {
    const batch = BatchSchema.parse(JSON.parse(await readFile(join(directory, name), 'utf8')));
    if (batch.generation !== generation || fingerprint(batch) + '.json' !== name) throw new Error('Invalid correction batch');
    for (const item of batch.changes) {
      if (changes.has(item.offset)) throw new Error('Overlapping correction batches');
      changes.set(item.offset, item);
    }
  }
  return { changes, revision: files.length ? ':' + fingerprint(files) : '' };
}
